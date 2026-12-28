import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type CheckoutAttempt, type MerchantAccount } from "@prisma/client";
import { ConflictException, BadRequestException } from "@/utils/exceptions";
import {
  ATTEMPT_STATES,
  attemptStateSchema,
  buildOpenKey,
  computeAttemptDigest,
  reserveAttempt,
  type AttemptInput,
} from "./attempts";

function makeMerchant(overrides: Partial<MerchantAccount> = {}): MerchantAccount {
  const now = new Date();
  return {
    id: overrides.id ?? "merch_1",
    businessId: overrides.businessId ?? "biz_1",
    environment: overrides.environment ?? "sandbox",
    accountId: overrides.accountId !== undefined ? overrides.accountId : "acct_123",
    setupDigest: overrides.setupDigest ?? "digest_setup",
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

function makePrismaUniqueError(target: string[]): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "5.0.0",
    meta: { target },
  });
}

function createFakeTx(initial: CheckoutAttempt[] = []) {
  const rows = new Map<string, CheckoutAttempt>();
  let seq = initial.length;
  for (const row of initial) {
    rows.set(row.id, row);
  }

  let beforeInsertHook: (() => void) | null = null;
  let txAborted = false;

  const assertNotAborted = () => {
    if (txAborted) {
      throw new Error("25P02: current transaction is aborted");
    }
  };

  const hasConflict = (data: Prisma.CheckoutAttemptUncheckedCreateInput) => {
    for (const row of rows.values()) {
      if (
        row.merchantId === data.merchantId &&
        row.requestKey === data.requestKey
      ) {
        return ["merchantId", "requestKey"];
      }
      if (data.openKey && row.openKey === data.openKey) {
        return ["openKey"];
      }
    }
    return null;
  };

  const insertRow = (data: Prisma.CheckoutAttemptUncheckedCreateInput) => {
    seq += 1;
    const now = new Date();
    const created: CheckoutAttempt = {
      id: (data.id as string | undefined) ?? `attempt_${seq}`,
      merchantId: data.merchantId,
      accountId: data.accountId,
      environment: data.environment,
      kind: data.kind,
      targetId: data.targetId,
      publicId: data.publicId,
      requestKey: data.requestKey,
      digest: data.digest,
      gross: new Prisma.Decimal(data.gross.toString()),
      fee: new Prisma.Decimal(data.fee.toString()),
      currency: data.currency,
      state: data.state,
      checkoutId: data.checkoutId ?? null,
      holdUntil: data.holdUntil ? new Date(data.holdUntil) : null,
      expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      openKey: data.openKey ?? null,
      createdAt: now,
      updatedAt: now,
    };
    rows.set(created.id, created);
    return created;
  };

  const tx = {
    checkoutAttempt: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: {
            id?: string;
            merchantId_requestKey?: { merchantId: string; requestKey: string };
            openKey?: string;
          };
        }) => {
          assertNotAborted();
          if (where.id) return rows.get(where.id) ?? null;
          if (where.merchantId_requestKey) {
            for (const row of rows.values()) {
              if (
                row.merchantId === where.merchantId_requestKey.merchantId &&
                row.requestKey === where.merchantId_requestKey.requestKey
              ) {
                return row;
              }
            }
          }
          if (where.openKey) {
            for (const row of rows.values()) {
              if (row.openKey === where.openKey) {
                return row;
              }
            }
          }
          return null;
        },
      ),
      create: vi.fn(
        async ({ data }: { data: Prisma.CheckoutAttemptUncheckedCreateInput }) => {
          assertNotAborted();
          beforeInsertHook?.();
          const conflict = hasConflict(data);
          if (conflict) {
            // Simulate PostgreSQL marking the transaction aborted on P2002.
            txAborted = true;
            throw makePrismaUniqueError(conflict);
          }
          return insertRow(data);
        },
      ),
      createMany: vi.fn(
        async ({
          data,
          skipDuplicates,
        }: {
          data:
            | Prisma.CheckoutAttemptUncheckedCreateInput
            | Prisma.CheckoutAttemptUncheckedCreateInput[];
          skipDuplicates?: boolean;
        }) => {
          assertNotAborted();
          beforeInsertHook?.();
          const items = Array.isArray(data) ? data : [data];
          let count = 0;
          for (const item of items) {
            const conflict = hasConflict(item);
            if (conflict) {
              if (skipDuplicates) {
                continue;
              }
              txAborted = true;
              throw makePrismaUniqueError(conflict);
            }
            insertRow(item);
            count += 1;
          }
          return { count };
        },
      ),
    },
  };

  return {
    tx: tx as unknown as Prisma.TransactionClient,
    rows,
    setBeforeInsertHook(fn: (() => void) | null) {
      beforeInsertHook = fn;
    },
  };
}

function makeInput(overrides: Partial<AttemptInput> = {}): AttemptInput {
  const merchant = overrides.merchant ?? makeMerchant();
  const kind = (overrides.kind ?? "invoice") as "booking" | "order" | "invoice";
  const targetId = overrides.targetId ?? "inv_1";
  const publicId = overrides.publicId ?? "pub_1";
  const gross = overrides.gross ?? new Prisma.Decimal("15000.00");
  const fee = overrides.fee ?? new Prisma.Decimal("225.00");
  const currency = overrides.currency ?? "NGN";
  const digest =
    overrides.digest ??
    computeAttemptDigest({
      merchantId: merchant.id,
      accountId: merchant.accountId ?? "",
      environment: merchant.environment,
      kind,
      targetId,
      publicId,
      gross,
      fee,
      currency,
    });

  return {
    merchant,
    kind,
    targetId,
    publicId,
    gross,
    fee,
    currency,
    requestKey: overrides.requestKey !== undefined ? overrides.requestKey : "req_key_opaque_1",
    digest,
    holdUntil: overrides.holdUntil,
    expectedGross: overrides.expectedGross,
    now: overrides.now,
  };
}

describe("checkout attempts", () => {
  const envKeys = [
    "BACHS_ENV",
    "BACHS_CHECKOUT_MODE",
    "BACHS_API_KEY",
    "BACHS_WEBHOOK_SECRET",
    "BACHS_PLATFORM_FEE_BPS",
  ] as const;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of envKeys) savedEnv[k] = process.env[k];
    process.env.BACHS_ENV = "sandbox";
    process.env.BACHS_CHECKOUT_MODE = "pilot";
    process.env.BACHS_API_KEY = "sk_sandbox_test_key";
    process.env.BACHS_WEBHOOK_SECRET = "whsec_test";
    process.env.BACHS_PLATFORM_FEE_BPS = "150";
  });

  afterEach(() => {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    vi.restoreAllMocks();
  });

  it("defines the exact attempt state vocabulary", () => {
    expect(ATTEMPT_STATES).toEqual([
      "CREATING",
      "OPEN",
      "UNKNOWN",
      "FAILED",
      "EXPIRED",
      "PAID",
      "REVIEW",
    ]);
    for (const s of ATTEMPT_STATES) {
      expect(attemptStateSchema.parse(s)).toBe(s);
    }
    expect(attemptStateSchema.safeParse("CANCELLED").success).toBe(false);
  });

  it("reserves a CREATING attempt with openKey for invoice, booking, and order", async () => {
    for (const kind of ["invoice", "booking", "order"] as const) {
      const { tx } = createFakeTx();
      const input = makeInput({
        kind,
        targetId: `${kind}_1`,
        requestKey: `key_${kind}_1`,
        holdUntil: new Date(Date.now() + 30 * 60_000),
      });
      const attempt = await reserveAttempt(tx, input);

      expect(attempt.state).toBe("CREATING");
      expect(attempt.kind).toBe(kind);
      expect(attempt.currency).toBe("NGN");
      expect(attempt.openKey).toBe(buildOpenKey("merch_1", kind, `${kind}_1`));
      expect(attempt.accountId).toBe("acct_123");
      expect(attempt.requestKey).toBe(`key_${kind}_1`);
    }
  });

  it("rejects receipt and unknown kinds", async () => {
    const { tx } = createFakeTx();
    await expect(
      reserveAttempt(tx, { ...makeInput(), kind: "receipt" }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      reserveAttempt(tx, { ...makeInput(), kind: "other" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects non-NGN currency without conversion", async () => {
    const { tx } = createFakeTx();
    await expect(
      reserveAttempt(tx, makeInput({ currency: "USD" })),
    ).rejects.toThrow(BadRequestException);
    await expect(
      reserveAttempt(tx, makeInput({ currency: "GHS" })),
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects expired holds, revoked accounts, and changed prices", async () => {
    const now = new Date("2026-12-28T12:00:00.000Z");
    const { tx } = createFakeTx();

    // Expired hold
    await expect(
      reserveAttempt(
        tx,
        makeInput({
          holdUntil: new Date("2026-12-28T11:59:59.000Z"),
          now,
        }),
      ),
    ).rejects.toThrow(ConflictException);

    // Revoked / unready account
    await expect(
      reserveAttempt(
        tx,
        makeInput({
          merchant: makeMerchant({ state: "RESTRICTED" }),
          now,
        }),
      ),
    ).rejects.toThrow(ConflictException);

    // Missing accountId
    await expect(
      reserveAttempt(
        tx,
        makeInput({
          merchant: makeMerchant({ accountId: null }),
          now,
        }),
      ),
    ).rejects.toThrow(ConflictException);

    // Changed price
    await expect(
      reserveAttempt(
        tx,
        makeInput({
          gross: new Prisma.Decimal("15000.00"),
          expectedGross: new Prisma.Decimal("16000.00"),
          now,
        }),
      ),
    ).rejects.toThrow(ConflictException);
  });

  it("reuses an identical attempt on retry with the same requestKey and rejects changed inputs with 409", async () => {
    const { tx, rows } = createFakeTx();
    const firstInput = makeInput({ requestKey: "client_req_1" });
    const first = await reserveAttempt(tx, firstInput);

    // Identical retry reuses the same attempt
    const retry = await reserveAttempt(tx, firstInput);
    expect(retry.id).toBe(first.id);
    expect(rows.size).toBe(1);

    // Changed digest / price with same requestKey throws 409 ConflictException
    const changedInput = makeInput({
      requestKey: "client_req_1",
      gross: new Prisma.Decimal("20000.00"),
    });
    await expect(reserveAttempt(tx, changedInput)).rejects.toThrow(
      ConflictException,
    );
  });

  it("prevents racing independent requests on the same target without sharing sessions across payers", async () => {
    const { tx } = createFakeTx();
    const payerA = makeInput({ requestKey: "payer_a_key" });
    const payerB = makeInput({ requestKey: "payer_b_key" });

    const attemptA = await reserveAttempt(tx, payerA);
    expect(attemptA.requestKey).toBe("payer_a_key");

    // Payer B's independent request for the same invoice must fail with 409
    // and must NEVER receive Payer A's attempt
    await expect(reserveAttempt(tx, payerB)).rejects.toThrow(ConflictException);
  });

  it("handles racing retries with the same requestKey without aborting the PostgreSQL transaction", async () => {
    const { tx, rows, setBeforeInsertHook } = createFakeTx();
    const input = makeInput({ requestKey: "raced_same_key" });

    // Simulate another concurrent transaction inserting the same [merchantId, requestKey]
    // right between findUnique and createMany({ skipDuplicates: true }).
    setBeforeInsertHook(() => {
      const winner: CheckoutAttempt = {
        id: "attempt_winner",
        merchantId: input.merchant.id,
        accountId: input.merchant.accountId!,
        environment: input.merchant.environment,
        kind: input.kind,
        targetId: input.targetId,
        publicId: input.publicId,
        requestKey: "raced_same_key",
        digest: input.digest,
        gross: input.gross,
        fee: input.fee,
        currency: "NGN",
        state: "CREATING",
        checkoutId: null,
        holdUntil: null,
        expiresAt: null,
        openKey: buildOpenKey(input.merchant.id, "invoice", input.targetId),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.set(winner.id, winner);
    });

    const result = await reserveAttempt(tx, input);
    expect(result.id).toBe("attempt_winner");
  });

  it("issues a server key for legacy clients omitting requestKey and blocks parallel starts via openKey", async () => {
    const { tx } = createFakeTx();
    const legacy1 = await reserveAttempt(
      tx,
      makeInput({ requestKey: undefined }),
    );
    expect(legacy1.requestKey).toBeTruthy();
    expect(legacy1.openKey).toBe(buildOpenKey("merch_1", "invoice", "inv_1"));

    // A second legacy request cannot deduplicate by server key and is blocked by openKey
    await expect(
      reserveAttempt(tx, makeInput({ requestKey: null })),
    ).rejects.toThrow(ConflictException);
  });

  it("allows a new attempt after a prior attempt cleared openKey", async () => {
    const failedPrior: CheckoutAttempt = {
      id: "attempt_old",
      merchantId: "merch_1",
      accountId: "acct_123",
      environment: "sandbox",
      kind: "invoice",
      targetId: "inv_1",
      publicId: "pub_1",
      requestKey: "old_key",
      digest: "old_digest",
      gross: new Prisma.Decimal("15000.00"),
      fee: new Prisma.Decimal("225.00"),
      currency: "NGN",
      state: "FAILED",
      checkoutId: null,
      holdUntil: null,
      expiresAt: null,
      openKey: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const { tx } = createFakeTx([failedPrior]);

    const next = await reserveAttempt(tx, makeInput({ requestKey: "new_key" }));
    expect(next.id).not.toBe("attempt_old");
    expect(next.state).toBe("CREATING");
    expect(next.openKey).toBe(buildOpenKey("merch_1", "invoice", "inv_1"));
  });
});
