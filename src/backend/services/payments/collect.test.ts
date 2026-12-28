/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { Prisma, type CheckoutAttempt, type PaymentEvent } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/db", () => {
  const db: any = {
    paymentEvent: {
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    checkoutAttempt: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    payment: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    paymentEffect: {
      createMany: vi.fn(),
    },
    merchantAccount: {
      findUnique: vi.fn(),
    },
    booking: {
      findUnique: vi.fn(),
    },
    order: {
      findUnique: vi.fn(),
    },
    invoice: {
      findUnique: vi.fn(),
    },
  };
  db.$transaction = vi.fn(async (cb: (tx: typeof db) => unknown) => cb(db));
  return { db };
});

vi.mock("@/backend/services/booking/payment", () => ({
  applyBooking: vi.fn(),
}));

vi.mock("@/backend/services/order/payment", () => ({
  applyOrder: vi.fn(),
}));

vi.mock("@/backend/services/invoice/payment", () => ({
  applyInvoice: vi.fn(),
}));

import { applyBooking } from "@/backend/services/booking/payment";
import { applyInvoice } from "@/backend/services/invoice/payment";
import { applyOrder } from "@/backend/services/order/payment";
import { db } from "@/server/db";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  PaymentEventRetryableError,
  bachsPaymentReference,
  collect,
  matchesGross,
  paymentEffectKey,
} from "./collect";

const mockedDb = db as any;
const mockedApplyBooking = vi.mocked(applyBooking);
const mockedApplyOrder = vi.mocked(applyOrder);
const mockedApplyInvoice = vi.mocked(applyInvoice);

const savedCheckoutMode = process.env.BACHS_CHECKOUT_MODE;

const MERCHANT = {
  id: "merch_1",
  businessId: "biz_1",
  accountId: "acct_bachs_1",
  environment: "sandbox",
};

function buildAttempt(
  patch: Partial<CheckoutAttempt> = {},
): CheckoutAttempt & { merchant: typeof MERCHANT } {
  return {
    id: "att_1",
    merchantId: "merch_1",
    accountId: "acct_bachs_1",
    environment: "sandbox",
    kind: "booking",
    targetId: "bkg_1",
    publicId: "bkg_pub_1",
    requestKey: "req_1",
    digest: "digest_1",
    gross: new Prisma.Decimal("25000.00"),
    fee: new Prisma.Decimal("375.00"),
    currency: "NGN",
    state: "OPEN",
    checkoutId: "chk_1",
    holdUntil: new Date(Date.now() + 10 * 60 * 1000),
    expiresAt: new Date(Date.now() + 20 * 60 * 1000),
    openKey: "merch_1:booking:bkg_1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...patch,
    merchant: MERCHANT,
  };
}

function buildEvent(
  patch: Partial<PaymentEvent> = {},
  factsPatch: Record<string, unknown> = {},
): PaymentEvent {
  return {
    id: "pevt_1",
    environment: "sandbox",
    eventId: "evt_bachs_1",
    accountId: "acct_bachs_1",
    eventType: "collection.succeeded",
    facts: {
      kind: "collection.succeeded",
      chargeId: "chg_1",
      checkoutId: "chk_1",
      reference: "att_1",
      status: "SUCCEEDED",
      currency: "NGN",
      amount: "25000.00",
      occurredAt: "2026-01-01T00:05:00.000Z",
      ...factsPatch,
    },
    state: "RUNNING",
    reason: null,
    leaseUntil: new Date(Date.now() + 60_000),
    leaseToken: "lease_1",
    retries: 0,
    nextAt: new Date("2026-01-01T00:00:00.000Z"),
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...patch,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedDb.$transaction.mockImplementation(async (cb: (tx: any) => unknown) =>
    cb(mockedDb),
  );
  mockedDb.paymentEvent.findFirst.mockResolvedValue(buildEvent());
  mockedDb.paymentEvent.update.mockResolvedValue({});
  mockedDb.paymentEvent.updateMany.mockResolvedValue({ count: 1 });
  mockedDb.checkoutAttempt.findUnique.mockImplementation(async ({ where }: any) => {
    if (where?.environment_checkoutId?.checkoutId === "chk_1") {
      return buildAttempt();
    }
    return null;
  });
  mockedDb.checkoutAttempt.update.mockResolvedValue({});
  mockedDb.payment.findUnique.mockResolvedValue(null);
  mockedDb.payment.create.mockImplementation(async ({ data }: any) => ({
    id: "pay_new",
    ...data,
  }));
  mockedDb.paymentEffect.createMany.mockResolvedValue({ count: 1 });
  mockedDb.booking.findUnique.mockResolvedValue({
    id: "bkg_1",
    businessId: "biz_1",
    customerId: "cus_1",
    clientName: "Jane Doe",
    clientEmail: "jane@example.com",
    clientPhone: "08035550142",
  });
  mockedApplyBooking.mockResolvedValue("PAID");
  mockedApplyOrder.mockResolvedValue("PAID");
  mockedApplyInvoice.mockResolvedValue("PAID");
});

afterEach(() => {
  if (savedCheckoutMode === undefined) {
    delete process.env.BACHS_CHECKOUT_MODE;
  } else {
    process.env.BACHS_CHECKOUT_MODE = savedCheckoutMode;
  }
});

describe("matchesGross", () => {
  it("compares gross decimal units without floating point", () => {
    expect(matchesGross(new Prisma.Decimal("25000"), "25000.00", "NGN")).toBe(
      true,
    );
    expect(matchesGross(new Prisma.Decimal("25000"), "2500000", "NGN")).toBe(
      false,
    );
    expect(matchesGross(new Prisma.Decimal("25000"), "25000", "USD")).toBe(
      false,
    );
  });

  it("rejects non-positive gross or invalid decimal strings", () => {
    expect(matchesGross(new Prisma.Decimal("0"), "0.00", "NGN")).toBe(false);
    expect(matchesGross(new Prisma.Decimal("-100"), "-100", "NGN")).toBe(false);
    expect(matchesGross(new Prisma.Decimal("25000"), "25000.001", "NGN")).toBe(
      false,
    );
    expect(matchesGross(new Prisma.Decimal("25000"), "25,000", "NGN")).toBe(
      false,
    );
  });
});

describe("collect", () => {
  it("applies a valid booking collection, clears openKey, and marks attempt PAID and event DONE", async () => {
    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).toHaveBeenCalledWith(
      mockedDb,
      expect.objectContaining({ id: "att_1", targetId: "bkg_1" }),
      bachsPaymentReference("sandbox", "chg_1"),
    );
    expect(mockedDb.checkoutAttempt.update).toHaveBeenCalledWith({
      where: { id: "att_1" },
      data: { state: "PAID", openKey: null },
    });
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: {
        state: "DONE",
        reason: null,
        leaseToken: null,
        leaseUntil: null,
      },
    });
  });

  it("settles a previously valid payment even when BACHS_CHECKOUT_MODE is off", async () => {
    process.env.BACHS_CHECKOUT_MODE = "off";

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).toHaveBeenCalledTimes(1);
    expect(mockedDb.checkoutAttempt.update).toHaveBeenCalledWith({
      where: { id: "att_1" },
      data: { state: "PAID", openKey: null },
    });
  });

  it("dispatches order and invoice attempts to applyOrder and applyInvoice", async () => {
    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce(
      buildAttempt({ kind: "order", targetId: "ord_1" }),
    );
    await collect("pevt_1", "lease_1");
    expect(mockedApplyOrder).toHaveBeenCalledWith(
      mockedDb,
      expect.objectContaining({ id: "att_1", kind: "order", targetId: "ord_1" }),
      "bachs:sandbox:chg_1",
    );

    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce(
      buildAttempt({ kind: "invoice", targetId: "inv_1" }),
    );
    await collect("pevt_1", "lease_1");
    expect(mockedApplyInvoice).toHaveBeenCalledWith(
      mockedDb,
      expect.objectContaining({
        id: "att_1",
        kind: "invoice",
        targetId: "inv_1",
      }),
      "bachs:sandbox:chg_1",
    );
  });

  it("throws a retryable error when the event arrives before checkoutId is saved on the attempt", async () => {
    mockedDb.checkoutAttempt.findUnique.mockImplementation(async ({ where }: any) => {
      if (where?.environment_checkoutId) return null;
      if (where?.id === "att_1") {
        return buildAttempt({ state: "CREATING", checkoutId: null });
      }
      return null;
    });

    await expect(collect("pevt_1", "lease_1")).rejects.toBeInstanceOf(
      PaymentEventRetryableError,
    );
    expect(mockedDb.paymentEvent.update).not.toHaveBeenCalled();
    expect(mockedApplyBooking).not.toHaveBeenCalled();
  });

  it("quarantines unresolved attempt matches as REVIEW", async () => {
    mockedDb.checkoutAttempt.findUnique.mockResolvedValue(null);

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).not.toHaveBeenCalled();
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: expect.objectContaining({
        state: "REVIEW",
        reason: "attempt_not_found",
        leaseToken: null,
        leaseUntil: null,
      }),
    });
    expect(mockedDb.paymentEffect.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          key: paymentEffectKey(
            "pevt_1",
            PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
            PAYMENT_EFFECT_ROLE.OPS,
          ),
          kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
          resourceId: "pevt_1",
          state: "PENDING",
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("quarantines account, reference, amount, currency, or chargeId mismatches as REVIEW", async () => {
    mockedDb.paymentEvent.findFirst.mockResolvedValueOnce(
      buildEvent({}, { amount: "24000.00" }),
    );

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).not.toHaveBeenCalled();
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: expect.objectContaining({
        state: "REVIEW",
        reason: "amount_mismatch",
      }),
    });
  });

  it("completes idempotently without new writes when the same charge already exists for the same target", async () => {
    mockedDb.payment.findUnique.mockResolvedValueOnce({
      id: "pay_existing",
      businessId: "biz_1",
      bookingId: "bkg_1",
      orderId: null,
      invoiceId: null,
    });

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(mockedDb.paymentEffect.createMany).not.toHaveBeenCalled();
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: {
        state: "DONE",
        reason: null,
        leaseToken: null,
        leaseUntil: null,
      },
    });
  });

  it("marks REVIEW when the same charge reference belongs to a conflicting target", async () => {
    mockedDb.payment.findUnique.mockResolvedValueOnce({
      id: "pay_existing",
      businessId: "biz_1",
      bookingId: "bkg_other",
      orderId: null,
      invoiceId: null,
    });

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).not.toHaveBeenCalled();
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: expect.objectContaining({
        state: "REVIEW",
        reason: "conflicting_payment_target",
      }),
    });
  });

  it("persists a distinct second charge for a PAID attempt separately and enqueues REVIEW without re-fulfilling", async () => {
    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce(
      buildAttempt({ state: "PAID", openKey: null }),
    );
    mockedDb.paymentEvent.findFirst.mockResolvedValueOnce(
      buildEvent({}, { chargeId: "chg_2" }),
    );

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "biz_1",
        bookingId: "bkg_1",
        customerId: "cus_1",
        amount: new Prisma.Decimal("25000.00"),
        method: "BACHS",
        reference: "bachs:sandbox:chg_2",
        clientName: "Jane Doe",
        clientEmail: "jane@example.com",
        clientPhone: "08035550142",
      }),
    });
    expect(mockedDb.checkoutAttempt.update).toHaveBeenCalledWith({
      where: { id: "att_1" },
      data: { state: "REVIEW", openKey: null },
    });
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: expect.objectContaining({
        state: "REVIEW",
        reason: "duplicate_charge_for_attempt",
      }),
    });
    expect(mockedDb.paymentEffect.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_new",
            PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
            PAYMENT_EFFECT_ROLE.OPS,
          ),
          kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
          resourceId: "pay_new",
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("fulfils a reconciled REVIEW attempt whose openKey is still set when collection.succeeded arrives", async () => {
    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce(
      buildAttempt({ state: "REVIEW", openKey: "merch_1:booking:bkg_1" }),
    );

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).toHaveBeenCalledWith(
      mockedDb,
      expect.objectContaining({ id: "att_1", state: "REVIEW" }),
      bachsPaymentReference("sandbox", "chg_1"),
    );
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(mockedDb.checkoutAttempt.update).toHaveBeenCalledWith({
      where: { id: "att_1" },
      data: { state: "PAID", openKey: null },
    });
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: {
        state: "DONE",
        reason: null,
        leaseToken: null,
        leaseUntil: null,
      },
    });
  });

  it("treats a distinct second charge for an already-settled REVIEW attempt (openKey null) as duplicate_charge_for_attempt", async () => {
    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce(
      buildAttempt({ state: "REVIEW", openKey: null }),
    );
    mockedDb.paymentEvent.findFirst.mockResolvedValueOnce(
      buildEvent({}, { chargeId: "chg_2" }),
    );

    await collect("pevt_1", "lease_1");

    expect(mockedApplyBooking).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        reference: "bachs:sandbox:chg_2",
      }),
    });
    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: expect.objectContaining({
        state: "REVIEW",
        reason: "duplicate_charge_for_attempt",
      }),
    });
  });

  it("recovers from a concurrent P2002 on Payment.reference outside the aborted transaction", async () => {
    const p2002 = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
      meta: { target: ["reference"] },
    });

    // First transaction aborts with P2002 on payment creation.
    mockedDb.$transaction
      .mockImplementationOnce(async () => {
        throw p2002;
      })
      // Second transaction (recovery) runs cleanly.
      .mockImplementationOnce(async (cb: (tx: any) => unknown) => cb(mockedDb));

    // Outer recovery re-reads event, attempt, and winning payment.
    mockedDb.payment.findUnique.mockResolvedValueOnce({
      id: "pay_winner",
      businessId: "biz_1",
      bookingId: "bkg_1",
      orderId: null,
      invoiceId: null,
    });

    await collect("pevt_1", "lease_1");

    expect(mockedDb.paymentEvent.update).toHaveBeenCalledWith({
      where: { id: "pevt_1" },
      data: {
        state: "DONE",
        reason: null,
        leaseToken: null,
        leaseUntil: null,
      },
    });
  });

  it("rolls back cleanly and does not mark event DONE if receipt creation fails inside fulfilment", async () => {
    mockedApplyBooking.mockRejectedValueOnce(new Error("receipt failure"));

    await expect(collect("pevt_1", "lease_1")).rejects.toThrow(
      "receipt failure",
    );

    expect(mockedDb.checkoutAttempt.update).not.toHaveBeenCalled();
    expect(mockedDb.paymentEvent.update).not.toHaveBeenCalled();
  });
});
