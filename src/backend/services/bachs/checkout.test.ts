import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Prisma,
  type Booking,
  type CheckoutAttempt,
  type MerchantAccount,
  type Order,
} from "@prisma/client";
import { ConflictException, BadRequestException } from "@/utils/exceptions";
import { publicLink } from "@/server/share";
import { BachsRequestError } from "./client";

const attemptsStore = new Map<string, CheckoutAttempt>();
const bookingsStore = new Map<string, Pick<Booking, "id" | "status" | "holdExpiresAt">>();
const ordersStore = new Map<string, Pick<Order, "id" | "status" | "holdExpiresAt">>();

let beforeAttemptUpdateHook: (() => void) | null = null;
let failAttemptUpdateError: Error | null = null;

const refreshAccountMock = vi.fn<
  (merchantId: string) => Promise<MerchantAccount>
>();

vi.mock("./accounts", () => ({
  refreshAccount: (merchantId: string) => refreshAccountMock(merchantId),
}));

vi.mock("@/server/db", () => ({
  db: {
    checkoutAttempt: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        return attemptsStore.get(where.id) ?? null;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; state?: string | { in: string[] } };
          data: Partial<CheckoutAttempt>;
        }) => {
          beforeAttemptUpdateHook?.();
          if (failAttemptUpdateError) {
            const err = failAttemptUpdateError;
            failAttemptUpdateError = null;
            throw err;
          }
          const existing = attemptsStore.get(where.id);
          if (!existing) return { count: 0 };
          if (typeof where.state === "string" && existing.state !== where.state) {
            return { count: 0 };
          }
          if (
            where.state &&
            typeof where.state === "object" &&
            "in" in where.state &&
            !where.state.in.includes(existing.state)
          ) {
            return { count: 0 };
          }
          attemptsStore.set(where.id, {
            ...existing,
            ...data,
            updatedAt: new Date(),
          });
          return { count: 1 };
        },
      ),
    },
    booking: {
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            id: string;
            status?: string;
            holdExpiresAt?: { gt: Date };
          };
          data: { holdExpiresAt?: Date };
        }) => {
          const booking = bookingsStore.get(where.id);
          if (!booking) return { count: 0 };
          if (where.status && booking.status !== where.status) {
            return { count: 0 };
          }
          if (
            where.holdExpiresAt?.gt &&
            (!booking.holdExpiresAt ||
              booking.holdExpiresAt.getTime() <= where.holdExpiresAt.gt.getTime())
          ) {
            return { count: 0 };
          }
          bookingsStore.set(where.id, {
            ...booking,
            holdExpiresAt: data.holdExpiresAt ?? booking.holdExpiresAt,
          });
          return { count: 1 };
        },
      ),
    },
    order: {
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            id: string;
            status?: string;
            holdExpiresAt?: { gt: Date };
          };
          data: { holdExpiresAt?: Date };
        }) => {
          const order = ordersStore.get(where.id);
          if (!order) return { count: 0 };
          if (where.status && order.status !== where.status) {
            return { count: 0 };
          }
          if (
            where.holdExpiresAt?.gt &&
            (!order.holdExpiresAt ||
              order.holdExpiresAt.getTime() <= where.holdExpiresAt.gt.getTime())
          ) {
            return { count: 0 };
          }
          ordersStore.set(where.id, {
            ...order,
            holdExpiresAt: data.holdExpiresAt ?? order.holdExpiresAt,
          });
          return { count: 1 };
        },
      ),
    },
  },
}));

import { checkoutBody, openCheckout, type Price } from "./checkout";

function makeMerchant(overrides: Partial<MerchantAccount> = {}): MerchantAccount {
  const now = new Date();
  return {
    id: overrides.id ?? "merch_1",
    businessId: overrides.businessId ?? "biz_1",
    environment: overrides.environment ?? "sandbox",
    accountId: overrides.accountId !== undefined ? overrides.accountId : "acct_123",
    setupDigest: overrides.setupDigest ?? "setup_digest",
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    enrolled: overrides.enrolled ?? true,
    card: overrides.card ?? true,
    transfer: overrides.transfer ?? true,
    payouts: overrides.payouts ?? true,
    bankReady: overrides.bankReady ?? true,
    state: overrides.state ?? "ACTIVE",
    checkedAt: overrides.checkedAt ?? now,
    revision: overrides.revision ?? 1,
  };
}

function makeAttempt(overrides: Partial<CheckoutAttempt> = {}): CheckoutAttempt {
  const now = new Date();
  return {
    id: overrides.id ?? "attempt_1",
    merchantId: overrides.merchantId ?? "merch_1",
    accountId: overrides.accountId !== undefined ? overrides.accountId : "acct_123",
    environment: overrides.environment ?? "sandbox",
    kind: overrides.kind ?? "invoice",
    targetId: overrides.targetId ?? "inv_1",
    publicId: overrides.publicId ?? "p1",
    requestKey: overrides.requestKey ?? "req_1",
    digest: overrides.digest ?? "digest_1",
    gross: overrides.gross ?? new Prisma.Decimal("15000.00"),
    fee: overrides.fee ?? new Prisma.Decimal("225.00"),
    currency: overrides.currency ?? "NGN",
    state: overrides.state ?? "CREATING",
    checkoutId: overrides.checkoutId ?? null,
    holdUntil: overrides.holdUntil ?? null,
    expiresAt: overrides.expiresAt ?? null,
    openKey:
      overrides.openKey !== undefined
        ? overrides.openKey
        : "merch_1:invoice:inv_1",
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Bachs direct checkout", () => {
  const envKeys = [
    "BACHS_ENV",
    "BACHS_CHECKOUT_MODE",
    "BACHS_API_KEY",
    "BACHS_WEBHOOK_SECRET",
    "BACHS_PLATFORM_FEE_BPS",
    "NEXT_PUBLIC_APP_URL",
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
    process.env.BACHS_ENV = "sandbox";
    process.env.BACHS_CHECKOUT_MODE = "pilot";
    process.env.BACHS_API_KEY = "sk_sandbox_test_key";
    process.env.BACHS_WEBHOOK_SECRET = "whsec_test";
    process.env.BACHS_PLATFORM_FEE_BPS = "150";
    process.env.NEXT_PUBLIC_APP_URL = "https://app.sara.ng";

    attemptsStore.clear();
    bookingsStore.clear();
    ordersStore.clear();
    beforeAttemptUpdateHook = null;
    failAttemptUpdateError = null;
    refreshAccountMock.mockReset();
    refreshAccountMock.mockResolvedValue(makeMerchant());

    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it("freezes the invoice price in naira and omits a zero fee", () => {
    const a: Price = {
      id: "attempt1",
      kind: "invoice",
      publicId: "p1",
      gross: new Prisma.Decimal("15000"),
      fee: new Prisma.Decimal(0),
    };
    expect(checkoutBody(a).pricing.amount).toBe("15000.00");
    expect(checkoutBody(a)).not.toHaveProperty("platform_fee");
  });

  it("builds a direct checkout body with platform_fee when non-zero and no transfer_data or fake customer email", () => {
    const body = checkoutBody({
      id: "attempt_2",
      kind: "booking",
      publicId: "bk_pub",
      gross: new Prisma.Decimal("25000.5"),
      fee: new Prisma.Decimal("375.01"),
    });

    const expectedUrl = publicLink("booking", "bk_pub");
    expect(body).toEqual({
      pricing: { currency: "NGN", amount: "25000.50" },
      reference: "attempt_2",
      platform_fee: "375.01",
      customer_bears_fee: false,
      metadata: { attemptId: "attempt_2" },
      success_url: expectedUrl,
      cancel_url: expectedUrl,
    });
    expect(body).not.toHaveProperty("transfer_data");
    expect(body).not.toHaveProperty("customer_email");
  });

  it("marks FAILED, clears openKey, and expires unpaid hold if readiness refresh shows revoked merchant", async () => {
    const futureHold = new Date(Date.now() + 20 * 60_000);
    const attempt = makeAttempt({
      id: "attempt_revoked",
      kind: "booking",
      targetId: "bk_revoked",
      holdUntil: futureHold,
      openKey: "merch_1:booking:bk_revoked",
    });
    attemptsStore.set(attempt.id, attempt);
    bookingsStore.set("bk_revoked", {
      id: "bk_revoked",
      status: "PENDING",
      holdExpiresAt: futureHold,
    });

    refreshAccountMock.mockResolvedValueOnce(
      makeMerchant({ state: "RESTRICTED", bankReady: false }),
    );

    await expect(openCheckout(attempt.id)).rejects.toThrow(ConflictException);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(attemptsStore.get(attempt.id)?.state).toBe("FAILED");
    expect(attemptsStore.get(attempt.id)?.openKey).toBeNull();
    expect(
      bookingsStore.get("bk_revoked")!.holdExpiresAt!.getTime(),
    ).toBeLessThanOrEqual(Date.now());
  });

  it("rejects mismatched echoed price, mismatched reference, or non-open status and leaves attempt UNKNOWN", async () => {
    const futureExpiry = new Date(Date.now() + 20 * 60_000).toISOString();

    for (const [id, payload] of [
      [
        "attempt_bad_amount",
        {
          checkout_id: "chk_bad_amt",
          checkout_url: "https://checkout.bachs.io/s/bad_amt",
          status: "open",
          reference: "attempt_bad_amount",
          pricing: { currency: "NGN", amount: "16000.00" },
          expires_at: futureExpiry,
        },
      ],
      [
        "attempt_bad_ref",
        {
          checkout_id: "chk_bad_ref",
          checkout_url: "https://checkout.bachs.io/s/bad_ref",
          status: "open",
          reference: "some_other_ref",
          pricing: { currency: "NGN", amount: "15000.00" },
          expires_at: futureExpiry,
        },
      ],
      [
        "attempt_bad_status",
        {
          checkout_id: "chk_bad_status",
          checkout_url: "https://checkout.bachs.io/s/bad_status",
          status: "expired",
          reference: "attempt_bad_status",
          pricing: { currency: "NGN", amount: "15000.00" },
          expires_at: futureExpiry,
        },
      ],
    ] as const) {
      const attempt = makeAttempt({
        id,
        openKey: `merch_1:invoice:${id}`,
      });
      attemptsStore.set(attempt.id, attempt);
      fetchMock.mockResolvedValueOnce(jsonResponse(payload));

      await expect(openCheckout(attempt.id)).rejects.toThrow(BachsRequestError);
      expect(attemptsStore.get(attempt.id)?.state).toBe("UNKNOWN");
      expect(attemptsStore.get(attempt.id)?.openKey).toBe(
        `merch_1:invoice:${id}`,
      );
    }
  });

  it("opens a direct checkout with X-Account-Id and Idempotency-Key, persists OPEN, and never logs hosted URL", async () => {
    const attempt = makeAttempt();
    attemptsStore.set(attempt.id, attempt);
    const futureExpiry = new Date(Date.now() + 25 * 60_000).toISOString();
    const hostedUrl = "https://checkout.bachs.io/s/secret_session_token_xyz";

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_live_1",
        checkout_url: hostedUrl,
        status: "open",
        reference: attempt.id,
        pricing: { currency: "NGN", amount: "15000.00" },
        platform_fee: "225.00",
        expires_at: futureExpiry,
      }),
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await openCheckout(attempt.id);

    expect(result).toEqual({
      paymentUrl: hostedUrl,
      paymentReference: attempt.id,
    });

    expect(refreshAccountMock).toHaveBeenCalledWith("merch_1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://sandbox-api.bachs.io/v1/checkout-sessions");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("X-Account-Id")).toBe("acct_123");
    expect(headers.get("Idempotency-Key")).toBe(attempt.id);

    const saved = attemptsStore.get(attempt.id)!;
    expect(saved.state).toBe("OPEN");
    expect(saved.checkoutId).toBe("chk_live_1");
    expect(saved.expiresAt?.toISOString()).toBe(futureExpiry);
    expect(saved.openKey).toBe("merch_1:invoice:inv_1");

    const allLogs = [
      ...logSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
    ]
      .flat()
      .map(String)
      .join(" ");
    expect(allLogs).not.toContain(hostedUrl);
  });

  it("handles zero commission by omitting platform_fee and rejecting unexpected non-zero echoed fee", async () => {
    const attempt = makeAttempt({ fee: new Prisma.Decimal("0") });
    attemptsStore.set(attempt.id, attempt);
    const futureExpiry = new Date(Date.now() + 20 * 60_000).toISOString();

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_zero_1",
        checkout_url: "https://checkout.bachs.io/s/zero1",
        status: "open",
        reference: attempt.id,
        pricing: { currency: "NGN", amount: "15000.00" },
        expires_at: futureExpiry,
      }),
    );

    const res = await openCheckout(attempt.id);
    expect(res.paymentReference).toBe(attempt.id);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty("platform_fee");

    // Now test unexpected non-zero platform_fee returned by provider
    const attempt2 = makeAttempt({
      id: "attempt_zero_bad",
      fee: new Prisma.Decimal("0"),
      openKey: "merch_1:invoice:inv_2",
    });
    attemptsStore.set(attempt2.id, attempt2);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_zero_bad",
        checkout_url: "https://checkout.bachs.io/s/zero2",
        status: "open",
        reference: attempt2.id,
        pricing: { currency: "NGN", amount: "15000.00" },
        platform_fee: "100.00",
        expires_at: futureExpiry,
      }),
    );

    await expect(openCheckout(attempt2.id)).rejects.toThrow(BachsRequestError);
    expect(attemptsStore.get(attempt2.id)?.state).toBe("UNKNOWN");
  });

  it("rejects omitted accountId header locally without calling fetch and marks FAILED", async () => {
    const attempt = makeAttempt({ accountId: "" });
    attemptsStore.set(attempt.id, attempt);
    refreshAccountMock.mockResolvedValueOnce(makeMerchant({ accountId: "" }));

    await expect(openCheckout(attempt.id)).rejects.toThrow(ConflictException);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(attemptsStore.get(attempt.id)?.state).toBe("FAILED");
    expect(attemptsStore.get(attempt.id)?.openKey).toBeNull();
  });

  it("rejects non-NGN attempt and rejects provider currency conversion", async () => {
    const usdAttempt = makeAttempt({ id: "attempt_usd", currency: "USD" });
    attemptsStore.set(usdAttempt.id, usdAttempt);
    await expect(openCheckout(usdAttempt.id)).rejects.toThrow(
      BadRequestException,
    );
    expect(fetchMock).not.toHaveBeenCalled();

    // Provider returns USD instead of NGN
    const ngnAttempt = makeAttempt({ id: "attempt_conv" });
    attemptsStore.set(ngnAttempt.id, ngnAttempt);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_usd",
        checkout_url: "https://checkout.bachs.io/s/conv",
        status: "open",
        reference: ngnAttempt.id,
        pricing: { currency: "USD", amount: "10.00" },
        expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
      }),
    );

    await expect(openCheckout(ngnAttempt.id)).rejects.toThrow(BachsRequestError);
    expect(attemptsStore.get(ngnAttempt.id)?.state).toBe("UNKNOWN");
    expect(attemptsStore.get(ngnAttempt.id)?.openKey).toBe(
      "merch_1:invoice:inv_1",
    );
  });

  it("leaves attempt UNKNOWN on network ambiguity and refuses to issue another charge", async () => {
    const holdUntil = new Date(Date.now() + 25 * 60_000);
    const attempt = makeAttempt({
      kind: "booking",
      targetId: "bk_1",
      holdUntil,
      openKey: "merch_1:booking:bk_1",
    });
    attemptsStore.set(attempt.id, attempt);
    bookingsStore.set("bk_1", {
      id: "bk_1",
      status: "PENDING",
      holdExpiresAt: holdUntil,
    });

    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    await expect(openCheckout(attempt.id)).rejects.toThrow(BachsRequestError);

    const afterFailure = attemptsStore.get(attempt.id)!;
    expect(afterFailure.state).toBe("UNKNOWN");
    expect(afterFailure.openKey).toBe("merch_1:booking:bk_1");
    // Hold must NOT be expired on uncertain outcome
    expect(bookingsStore.get("bk_1")?.holdExpiresAt).toEqual(holdUntil);

    // Calling openCheckout again must NOT issue another POST
    await expect(openCheckout(attempt.id)).rejects.toThrow(ConflictException);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("marks FAILED, clears openKey, and expires only the associated unpaid hold on definitive rejection without extending past holds", async () => {
    const futureHold = new Date(Date.now() + 25 * 60_000);
    const bookingAttempt = makeAttempt({
      id: "attempt_bk_fail",
      kind: "booking",
      targetId: "bk_fail",
      holdUntil: futureHold,
      openKey: "merch_1:booking:bk_fail",
    });
    attemptsStore.set(bookingAttempt.id, bookingAttempt);
    bookingsStore.set("bk_fail", {
      id: "bk_fail",
      status: "PENDING",
      holdExpiresAt: futureHold,
    });
    // Another unrelated booking must remain untouched
    bookingsStore.set("bk_other", {
      id: "bk_other",
      status: "PENDING",
      holdExpiresAt: futureHold,
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "bad_request" }, 400));

    const before = Date.now();
    await expect(openCheckout(bookingAttempt.id)).rejects.toThrow(
      BachsRequestError,
    );

    const saved = attemptsStore.get(bookingAttempt.id)!;
    expect(saved.state).toBe("FAILED");
    expect(saved.openKey).toBeNull();

    const expiredHold = bookingsStore.get("bk_fail")?.holdExpiresAt;
    expect(expiredHold).toBeDefined();
    expect(expiredHold!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(expiredHold!.getTime()).toBeGreaterThanOrEqual(before - 10);
    expect(bookingsStore.get("bk_other")?.holdExpiresAt).toEqual(futureHold);

    // Order hold expiry on definitive 422
    const orderAttempt = makeAttempt({
      id: "attempt_ord_fail",
      kind: "order",
      targetId: "ord_fail",
      holdUntil: futureHold,
      openKey: "merch_1:order:ord_fail",
    });
    attemptsStore.set(orderAttempt.id, orderAttempt);
    ordersStore.set("ord_fail", {
      id: "ord_fail",
      status: "AWAITING_PAYMENT",
      holdExpiresAt: futureHold,
    });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "invalid" }, 422));
    await expect(openCheckout(orderAttempt.id)).rejects.toThrow(
      BachsRequestError,
    );
    expect(attemptsStore.get(orderAttempt.id)?.state).toBe("FAILED");
    expect(attemptsStore.get(orderAttempt.id)?.openKey).toBeNull();
    expect(ordersStore.get("ord_fail")!.holdExpiresAt!.getTime()).toBeLessThanOrEqual(
      Date.now(),
    );
  });

  it("handles failed storage after provider success without returning hosted URL", async () => {
    const attempt = makeAttempt();
    attemptsStore.set(attempt.id, attempt);
    const hostedUrl = "https://checkout.bachs.io/s/storage_fail_token";

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_store_fail",
        checkout_url: hostedUrl,
        status: "open",
        reference: attempt.id,
        pricing: { currency: "NGN", amount: "15000.00" },
        platform_fee: "225.00",
        expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
      }),
    );

    failAttemptUpdateError = new Error("database connection lost");

    await expect(openCheckout(attempt.id)).rejects.toThrow(
      "database connection lost",
    );

    // Best-effort fallback marks UNKNOWN while keeping openKey intact
    const saved = attemptsStore.get(attempt.id)!;
    expect(saved.state).toBe("UNKNOWN");
    expect(saved.openKey).toBe("merch_1:invoice:inv_1");
  });

  it("preserves PAID/REVIEW state when a premature webhook completes before OPEN persistence", async () => {
    const attempt = makeAttempt();
    attemptsStore.set(attempt.id, attempt);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_premature",
        checkout_url: "https://checkout.bachs.io/s/premature",
        status: "open",
        reference: attempt.id,
        pricing: { currency: "NGN", amount: "15000.00" },
        platform_fee: "225.00",
        expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
      }),
    );

    beforeAttemptUpdateHook = () => {
      const current = attemptsStore.get(attempt.id)!;
      attemptsStore.set(attempt.id, {
        ...current,
        state: "PAID",
        checkoutId: "chk_premature",
        openKey: null,
      });
    };

    await expect(openCheckout(attempt.id)).rejects.toThrow(ConflictException);
    const saved = attemptsStore.get(attempt.id)!;
    expect(saved.state).toBe("PAID");
    expect(saved.openKey).toBeNull();
  });

  it("rejects untrusted checkout_url origin and leaves attempt UNKNOWN", async () => {
    const attempt = makeAttempt();
    attemptsStore.set(attempt.id, attempt);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_evil",
        checkout_url: "https://evil.checkout.bachs.io/s/phish",
        status: "open",
        reference: attempt.id,
        pricing: { currency: "NGN", amount: "15000.00" },
        platform_fee: "225.00",
        expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
      }),
    );

    await expect(openCheckout(attempt.id)).rejects.toThrow(BachsRequestError);
    expect(attemptsStore.get(attempt.id)?.state).toBe("UNKNOWN");
    expect(attemptsStore.get(attempt.id)?.checkoutId).toBeNull();
  });

  it("replays an already OPEN attempt within expiry using the same Idempotency-Key", async () => {
    const futureExpiry = new Date(Date.now() + 20 * 60_000);
    const attempt = makeAttempt({
      state: "OPEN",
      checkoutId: "chk_existing",
      expiresAt: futureExpiry,
    });
    attemptsStore.set(attempt.id, attempt);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        checkout_id: "chk_existing",
        checkout_url: "https://checkout.bachs.io/s/existing_session",
        status: "open",
        reference: attempt.id,
        pricing: { currency: "NGN", amount: "15000.00" },
        platform_fee: "225.00",
        expires_at: futureExpiry.toISOString(),
      }),
    );

    const res = await openCheckout(attempt.id);
    expect(res).toEqual({
      paymentUrl: "https://checkout.bachs.io/s/existing_session",
      paymentReference: attempt.id,
    });
  });

  it("marks elapsed CREATING attempt EXPIRED and clears openKey, but keeps OPEN attempt and openKey intact when elapsed", async () => {
    const pastTime = new Date(Date.now() - 60_000);

    // CREATING with elapsed holdUntil -> EXPIRED and openKey cleared
    const creatingExpired = makeAttempt({
      id: "attempt_creating_expired",
      state: "CREATING",
      holdUntil: pastTime,
      openKey: "merch_1:booking:bk_exp",
    });
    attemptsStore.set(creatingExpired.id, creatingExpired);

    await expect(openCheckout(creatingExpired.id)).rejects.toThrow(
      ConflictException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(attemptsStore.get(creatingExpired.id)?.state).toBe("EXPIRED");
    expect(attemptsStore.get(creatingExpired.id)?.openKey).toBeNull();

    // OPEN with elapsed expiresAt -> keep OPEN and openKey intact
    const openExpiredSession = makeAttempt({
      id: "attempt_open_expired_session",
      state: "OPEN",
      checkoutId: "chk_open_exp",
      expiresAt: pastTime,
      openKey: "merch_1:invoice:inv_exp",
    });
    attemptsStore.set(openExpiredSession.id, openExpiredSession);

    await expect(openCheckout(openExpiredSession.id)).rejects.toThrow(
      ConflictException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(attemptsStore.get(openExpiredSession.id)?.state).toBe("OPEN");
    expect(attemptsStore.get(openExpiredSession.id)?.openKey).toBe(
      "merch_1:invoice:inv_exp",
    );

    // OPEN with elapsed holdUntil -> keep OPEN and openKey intact
    const openExpiredHold = makeAttempt({
      id: "attempt_open_expired_hold",
      state: "OPEN",
      checkoutId: "chk_open_hold_exp",
      holdUntil: pastTime,
      expiresAt: new Date(Date.now() + 20 * 60_000),
      openKey: "merch_1:booking:bk_open_exp",
    });
    attemptsStore.set(openExpiredHold.id, openExpiredHold);

    await expect(openCheckout(openExpiredHold.id)).rejects.toThrow(
      ConflictException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(attemptsStore.get(openExpiredHold.id)?.state).toBe("OPEN");
    expect(attemptsStore.get(openExpiredHold.id)?.openKey).toBe(
      "merch_1:booking:bk_open_exp",
    );

    // OPEN whose expiresAt elapses during refreshAccount -> re-checked, keeps OPEN and openKey intact
    const openElapsesDuringRefresh = makeAttempt({
      id: "attempt_open_refresh_exp",
      state: "OPEN",
      checkoutId: "chk_open_refresh_exp",
      expiresAt: new Date(Date.now() + 50),
      openKey: "merch_1:invoice:inv_refresh_exp",
    });
    attemptsStore.set(openElapsesDuringRefresh.id, openElapsesDuringRefresh);
    refreshAccountMock.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 75));
      return makeMerchant();
    });

    await expect(openCheckout(openElapsesDuringRefresh.id)).rejects.toThrow(
      ConflictException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(attemptsStore.get(openElapsesDuringRefresh.id)?.state).toBe("OPEN");
    expect(attemptsStore.get(openElapsesDuringRefresh.id)?.openKey).toBe(
      "merch_1:invoice:inv_refresh_exp",
    );
  });
});
