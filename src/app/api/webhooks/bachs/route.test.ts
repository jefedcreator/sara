import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/db", () => ({
  db: {
    paymentEvent: {
      create: vi.fn(),
    },
  },
}));

import { db } from "@/server/db";
import { POST } from "./route";

const CONTEXT = { params: Promise.resolve({}) };
const SECRET = "whsec_test_sandbox_secret_123";
const mockedDb = db as unknown as {
  paymentEvent: {
    create: ReturnType<typeof vi.fn>;
  };
};

function signBody(
  raw: string | Buffer,
  secret = SECRET,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  const buf = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
  const mac = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(buf)
    .digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

function buildRequest(
  rawBody: string | Buffer,
  headers: Record<string, string> = {},
): Request {
  const bodyBytes =
    typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
  return new Request("http://localhost:3000/api/webhooks/bachs", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: new Uint8Array(bodyBytes),
  });
}

describe("POST /api/webhooks/bachs", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACHS_ENV = "sandbox";
    process.env.BACHS_CHECKOUT_MODE = "off";
    process.env.BACHS_WEBHOOK_SECRET = SECRET;
    mockedDb.paymentEvent.create.mockResolvedValue({ id: "pe_1" });
  });

  afterEach(() => {
    for (const key of [
      "BACHS_ENV",
      "BACHS_CHECKOUT_MODE",
      "BACHS_WEBHOOK_SECRET",
    ]) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  it("rejects invalid or missing V2 signatures with 401 before parsing JSON", async () => {
    // Deliberately invalid JSON — must fail signature check (401), not JSON parsing (400).
    const invalidJson = "{not valid json";

    const missingRes = await POST(buildRequest(invalidJson), CONTEXT);
    expect(missingRes.status).toBe(401);

    // Legacy V1 header must NOT be accepted for the V2 endpoint.
    const legacyRes = await POST(
      buildRequest(invalidJson, {
        "x-bachs-signature": signBody(invalidJson),
      }),
      CONTEXT,
    );
    expect(legacyRes.status).toBe(401);

    // Wrong secret on V2 header.
    const badSigRes = await POST(
      buildRequest(invalidJson, {
        "x-bachs-signature-v2": signBody(invalidJson, "whsec_wrong"),
      }),
      CONTEXT,
    );
    expect(badSigRes.status).toBe(401);
    expect(mockedDb.paymentEvent.create).not.toHaveBeenCalled();
  });

  it("refuses validly signed invalid JSON with 400", async () => {
    const invalidJson = "{not valid json";
    const res = await POST(
      buildRequest(invalidJson, {
        "x-bachs-signature-v2": signBody(invalidJson),
      }),
      CONTEXT,
    );

    expect(res.status).toBe(400);
    expect(mockedDb.paymentEvent.create).not.toHaveBeenCalled();
  });

  it("accepts validly signed JSON with arbitrary whitespace and strips unallowlisted fields", async () => {
    const prettyBody = [
      "{",
      '  "id": "evt_col_1",',
      '  "type": "collection.succeeded",',
      '  "account": "acct_unknown_999",',
      '  "data": {',
      '    "charge_id": "chg_123",',
      '    "checkout_id": "chk_123",',
      '    "reference": "att_123",',
      '    "status": "SUCCEEDED",',
      '    "currency": "NGN",',
      '    "amount": "15000.00",',
      '    "sender_account_number": "0123456789",',
      '    "sender_bank_code": "044",',
      '    "sender_name": "Secret Payer",',
      '    "raw_bank_payload": { "iban": "NG99SECRET" }',
      "  }",
      "}",
    ].join("\n");

    const res = await POST(
      buildRequest(prettyBody, {
        "x-bachs-signature-v2": signBody(prettyBody),
      }),
      CONTEXT,
    );

    expect(res.status).toBe(200);
    expect(mockedDb.paymentEvent.create).toHaveBeenCalledTimes(1);

    const callArg = mockedDb.paymentEvent.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(callArg.data).toMatchObject({
      environment: "sandbox",
      eventId: "evt_col_1",
      accountId: "acct_unknown_999",
      eventType: "collection.succeeded",
      state: "PENDING",
      reason: null,
      facts: {
        kind: "collection.succeeded",
        chargeId: "chg_123",
        checkoutId: "chk_123",
        reference: "att_123",
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "15000.00",
      },
    });

    const serialized = JSON.stringify(callArg.data);
    expect(serialized).not.toContain("0123456789");
    expect(serialized).not.toContain("sender_account_number");
    expect(serialized).not.toContain("Secret Payer");
    expect(serialized).not.toContain("NG99SECRET");
  });

  it("accepts collection.succeeded with null charge_id", async () => {
    const raw = JSON.stringify({
      id: "evt_null_charge",
      type: "collection.succeeded",
      account: "acct_1",
      data: {
        charge_id: null,
        checkout_id: "chk_456",
        reference: "att_456",
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "2500",
      },
    });

    const res = await POST(
      buildRequest(raw, { "x-bachs-signature-v2": signBody(raw) }),
      CONTEXT,
    );

    expect(res.status).toBe(200);
    expect(mockedDb.paymentEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventId: "evt_null_charge",
        accountId: "acct_1",
        eventType: "collection.succeeded",
        state: "PENDING",
        facts: expect.objectContaining({
          kind: "collection.succeeded",
          chargeId: null,
          checkoutId: "chk_456",
          reference: "att_456",
          amount: "2500",
        }),
      }),
    });
  });

  it("acknowledges signed duplicate deliveries (P2002) with 200", async () => {
    mockedDb.paymentEvent.create.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    const raw = JSON.stringify({
      id: "evt_dup_1",
      type: "checkout.completed",
      account: "acct_1",
      data: {
        checkout_id: "chk_1",
        charge_id: "chg_1",
        reference: "att_1",
        status: "COMPLETED",
        currency: "NGN",
        amount: "100.00",
      },
    });

    const res = await POST(
      buildRequest(raw, { "x-bachs-signature-v2": signBody(raw) }),
      CONTEXT,
    );

    expect(res.status).toBe(200);
  });

  it("returns 503 on transient persistence failures", async () => {
    mockedDb.paymentEvent.create.mockRejectedValueOnce(
      new Error("Connection terminated unexpectedly"),
    );
    const raw = JSON.stringify({
      id: "evt_db_down",
      type: "payout.paid",
      account: "acct_1",
      data: {
        payout_id: "po_1",
        reference: "ref_1",
        status: "PAID",
        currency: "NGN",
        amount: "5000.00",
      },
    });

    const res = await POST(
      buildRequest(raw, { "x-bachs-signature-v2": signBody(raw) }),
      CONTEXT,
    );

    expect(res.status).toBe(503);
  });

  it("stores an allowlisted REVIEW record for malformed amounts without leaking sensitive fields", async () => {
    const raw = JSON.stringify({
      id: "evt_bad_amount",
      type: "collection.succeeded",
      account: "acct_1",
      data: {
        charge_id: "chg_1",
        checkout_id: "chk_1",
        reference: "att_1",
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "15000.999",
        sender_account_number: "9988776655",
      },
    });

    const res = await POST(
      buildRequest(raw, { "x-bachs-signature-v2": signBody(raw) }),
      CONTEXT,
    );

    expect(res.status).toBe(200);
    const callArg = mockedDb.paymentEvent.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(callArg.data).toMatchObject({
      environment: "sandbox",
      eventId: "evt_bad_amount",
      accountId: "acct_1",
      eventType: "collection.succeeded",
      state: "REVIEW",
      reason: "invalid_event_payload",
      facts: {
        kind: "review",
        reason: "invalid_event_payload",
        eventId: "evt_bad_amount",
        eventType: "collection.succeeded",
        accountId: "acct_1",
      },
    });

    const serialized = JSON.stringify(callArg.data);
    expect(serialized).not.toContain("9988776655");
    expect(serialized).not.toContain("15000.999");
  });

  it("stores an allowlisted REVIEW record for unknown event types and missing identifiers", async () => {
    const unknownEvent = JSON.stringify({
      id: "evt_unknown_shape",
      type: "mystery.event",
      account: "acct_1",
      data: { secret_account: "5544332211" },
    });

    const res1 = await POST(
      buildRequest(unknownEvent, {
        "x-bachs-signature-v2": signBody(unknownEvent),
      }),
      CONTEXT,
    );
    expect(res1.status).toBe(200);
    const firstCall = mockedDb.paymentEvent.create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(firstCall.data).toMatchObject({
      eventId: "evt_unknown_shape",
      accountId: "acct_1",
      eventType: "mystery.event",
      state: "REVIEW",
      reason: "unknown_event_type",
    });
    expect(JSON.stringify(firstCall.data)).not.toContain("5544332211");

    const missingAccount = JSON.stringify({
      id: "evt_no_account",
      type: "account.updated",
      data: { status: "ACTIVE", sender_account_number: "1122334455" },
    });
    const res2 = await POST(
      buildRequest(missingAccount, {
        "x-bachs-signature-v2": signBody(missingAccount),
      }),
      CONTEXT,
    );
    expect(res2.status).toBe(200);
    const secondCall = mockedDb.paymentEvent.create.mock.calls[1]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(secondCall.data).toMatchObject({
      eventId: "evt_no_account",
      accountId: null,
      eventType: "account.updated",
      state: "REVIEW",
      reason: "missing_account_id",
    });
    expect(JSON.stringify(secondCall.data)).not.toContain("1122334455");
  });

  it("isolates persisted environment and signing secret per BACHS_ENV", async () => {
    process.env.BACHS_ENV = "live";
    process.env.BACHS_WEBHOOK_SECRET = "whsec_live_only";

    const raw = JSON.stringify({
      id: "evt_live_1",
      type: "capability.updated",
      account: "acct_live_1",
      data: { capability: "card_payments", status: "ACTIVE" },
    });

    // Signed with sandbox secret -> rejected when running in live env.
    const rejected = await POST(
      buildRequest(raw, { "x-bachs-signature-v2": signBody(raw, SECRET) }),
      CONTEXT,
    );
    expect(rejected.status).toBe(401);

    // Signed with live secret -> accepted and stored under "live".
    const accepted = await POST(
      buildRequest(raw, {
        "x-bachs-signature-v2": signBody(raw, "whsec_live_only"),
      }),
      CONTEXT,
    );
    expect(accepted.status).toBe(200);
    expect(mockedDb.paymentEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        environment: "live",
        eventId: "evt_live_1",
        accountId: "acct_live_1",
        eventType: "capability.updated",
        state: "PENDING",
      }),
    });
  });

  it("never logs raw payloads, sender account numbers, or webhook secrets", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const raw = JSON.stringify({
        id: "evt_redact_1",
        type: "collection.succeeded",
        account: "acct_1",
        data: {
          charge_id: "chg_1",
          checkout_id: "chk_1",
          reference: "att_1",
          status: "SUCCEEDED",
          currency: "NGN",
          amount: "500.00",
          sender_account_number: "9876543210",
        },
      });

      const res = await POST(
        buildRequest(raw, { "x-bachs-signature-v2": signBody(raw) }),
        CONTEXT,
      );
      expect(res.status).toBe(200);

      const allLogs = [
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
      ]
        .flat()
        .map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
        .join("\n");

      expect(allLogs).not.toContain("9876543210");
      expect(allLogs).not.toContain(SECRET);
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("persists sanitized facts across collection issues, checkout expiry, payouts, refunds, and disputes", async () => {
    const events = [
      {
        id: "evt_underpaid",
        type: "collection.underpaid",
        account: "acct_1",
        data: {
          charge_id: "chg_u1",
          checkout_id: "chk_u1",
          reference: "att_u1",
          status: "UNDERPAID",
          currency: "NGN",
          amount: "1000.00",
          expected_amount: "2000.00",
          sender_account_number: "0001112223",
        },
      },
      {
        id: "evt_expired",
        type: "checkout.expired",
        account: "acct_1",
        data: {
          checkout_id: "chk_e1",
          reference: "att_e1",
          status: "EXPIRED",
        },
      },
      {
        id: "evt_refund",
        type: "refund.paid",
        account: "acct_1",
        data: {
          refund_id: "ref_1",
          charge_id: "chg_1",
          reference: "att_1",
          status: "PAID",
          currency: "NGN",
          amount: "500.00",
        },
      },
      {
        id: "evt_dispute",
        type: "dispute.created",
        account: "acct_1",
        data: {
          dispute_id: "dsp_1",
          charge_id: "chg_1",
          reference: "att_1",
          status: "OPEN",
          currency: "NGN",
          amount: "500.00",
          due_at: "2026-12-31T00:00:00Z",
        },
      },
    ];

    for (const ev of events) {
      const raw = JSON.stringify(ev);
      const res = await POST(
        buildRequest(raw, { "x-bachs-signature-v2": signBody(raw) }),
        CONTEXT,
      );
      expect(res.status).toBe(200);
    }

    expect(mockedDb.paymentEvent.create).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(mockedDb.paymentEvent.create.mock.calls)).not.toContain(
      "0001112223",
    );
  });

  it("assigns a deterministic synthetic eventId when a validly signed payload omits id", async () => {
    const raw = JSON.stringify({
      type: "collection.succeeded",
      account: "acct_1",
      data: {
        charge_id: "chg_1",
        checkout_id: "chk_1",
        reference: "att_1",
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "100.00",
      },
    });

    const res = await POST(
      buildRequest(raw, { "x-bachs-signature-v2": signBody(raw) }),
      CONTEXT,
    );
    expect(res.status).toBe(200);

    const callArg = mockedDb.paymentEvent.create.mock.calls[0]?.[0] as {
      data: { eventId: string; state: string; reason: string };
    };
    expect(callArg.data.state).toBe("REVIEW");
    expect(callArg.data.reason).toBe("missing_event_id");
    expect(callArg.data.eventId).toMatch(/^missing-id:[a-f0-9]{64}$/);
  });
});
