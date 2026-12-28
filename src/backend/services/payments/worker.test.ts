import { beforeEach, describe, expect, it, vi } from "vitest";
import { BachsRequestError } from "@/backend/services/bachs/client";

const {
  mockedDb,
  mockedCollect,
  mockedReconcile,
  mockedRefreshAccount,
  mockedFinalizeReceipt,
  mockedEmailService,
  mockedOwnerNotifier,
  mockedGoogleCalendarService,
} = vi.hoisted(() => ({
  mockedDb: {
    paymentEvent: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    paymentEffect: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      createMany: vi.fn(),
    },
    checkoutAttempt: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    merchantAccount: {
      findUnique: vi.fn(),
    },
    receipt: {
      findUnique: vi.fn(),
    },
    booking: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    payment: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  mockedCollect: vi.fn(),
  mockedReconcile: vi.fn(),
  mockedRefreshAccount: vi.fn(),
  mockedFinalizeReceipt: vi.fn(),
  mockedEmailService: {
    sendBookingConfirmationEmail: vi.fn(),
    sendNewBookingEmail: vi.fn(),
    sendBookingCancellationEmail: vi.fn(),
    sendOrderEmail: vi.fn(),
    sendReceiptEmail: vi.fn(),
  },
  mockedOwnerNotifier: {
    notify: vi.fn(),
    notifyStrict: vi.fn(),
  },
  mockedGoogleCalendarService: {
    createEvent: vi.fn(),
    createEventStrict: vi.fn(),
  },
}));

vi.mock("@/server/db", () => ({ db: mockedDb }));
vi.mock("@/backend/services/payments/collect", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/backend/services/payments/collect")>();
  return {
    ...actual,
    collect: mockedCollect,
  };
});
vi.mock("@/backend/services/payments/reconcile", () => ({
  reconcile: mockedReconcile,
}));
vi.mock("@/backend/services/bachs/accounts", () => ({
  refreshAccount: mockedRefreshAccount,
}));
vi.mock("@/backend/services/receipt/finalize", () => ({
  finalizeReceipt: mockedFinalizeReceipt,
}));
vi.mock("@/backend/services/email", () => ({
  emailService: mockedEmailService,
}));
vi.mock("@/backend/services/messaging/notify", () => ({
  ownerNotifier: mockedOwnerNotifier,
}));
vi.mock("@/backend/services/googleCalendar", () => ({
  googleCalendarService: mockedGoogleCalendarService,
}));

import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  PaymentEventRetryableError,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import { retryDelay, runPaymentBatch } from "./worker";

const NOW = new Date("2026-12-28T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockedDb.paymentEvent.findMany.mockResolvedValue([]);
  mockedDb.paymentEvent.findUnique.mockResolvedValue(null);
  mockedDb.paymentEvent.findFirst.mockResolvedValue(null);
  mockedDb.paymentEvent.updateMany.mockResolvedValue({ count: 1 });
  mockedDb.paymentEffect.findMany.mockResolvedValue([]);
  mockedDb.paymentEffect.updateMany.mockResolvedValue({ count: 1 });
  mockedDb.paymentEffect.createMany.mockResolvedValue({ count: 1 });
  mockedDb.checkoutAttempt.findUnique.mockResolvedValue(null);
  mockedDb.checkoutAttempt.updateMany.mockResolvedValue({ count: 1 });
  mockedDb.merchantAccount.findUnique.mockResolvedValue(null);
  mockedDb.receipt.findUnique.mockResolvedValue(null);
  mockedDb.booking.findUnique.mockResolvedValue(null);
  mockedDb.booking.update.mockResolvedValue({});
  mockedDb.payment.findUnique.mockResolvedValue(null);
  mockedDb.$transaction.mockImplementation(
    async (fn: (tx: typeof mockedDb) => Promise<unknown>) => fn(mockedDb),
  );
  mockedCollect.mockResolvedValue(undefined);
  mockedReconcile.mockResolvedValue(0);
  mockedRefreshAccount.mockResolvedValue({});
  mockedFinalizeReceipt.mockResolvedValue(undefined);
  mockedEmailService.sendBookingConfirmationEmail.mockResolvedValue({
    success: true,
  });
  mockedEmailService.sendNewBookingEmail.mockResolvedValue({ success: true });
  mockedEmailService.sendBookingCancellationEmail.mockResolvedValue({
    success: true,
  });
  mockedEmailService.sendOrderEmail.mockResolvedValue({ success: true });
  mockedEmailService.sendReceiptEmail.mockResolvedValue({ success: true });
  mockedOwnerNotifier.notifyStrict.mockResolvedValue({
    attempted: 1,
    delivered: 1,
    failed: 0,
    uncertain: false,
  });
  mockedGoogleCalendarService.createEventStrict.mockResolvedValue({
    status: "created",
    googleEventId: "gcal_1",
  });
});

describe("retryDelay", () => {
  it("backs off a failed delivery", () => {
    expect([0, 1, 20].map(retryDelay)).toEqual([30, 60, 3600]);
  });
});

describe("runPaymentBatch — leasing & concurrency", () => {
  it("only lets one of two simultaneous workers claim and process the same event", async () => {
    const event = {
      id: "evt_race",
      environment: "sandbox",
      eventId: "bachs_evt_1",
      accountId: "acct_1",
      eventType: "checkout.completed",
      facts: {
        kind: "checkout.completed",
        checkoutId: "chk_1",
        chargeId: null,
        reference: "att_1",
        status: "COMPLETED",
        paymentStatus: "PAID",
        currency: "NGN",
        amount: "25000.00",
        occurredAt: "2026-12-28T11:59:00Z",
      },
      state: "PENDING",
      retries: 0,
      nextAt: new Date("2026-12-28T11:59:00.000Z"),
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([event]);

    let claimed = false;
    mockedDb.paymentEvent.updateMany.mockImplementation(async (args: any) => {
      if (args.data?.state === "RUNNING") {
        if (claimed) return { count: 0 };
        claimed = true;
        return { count: 1 };
      }
      return { count: 1 };
    });

    const [a, b] = await Promise.all([
      runPaymentBatch(NOW),
      runPaymentBatch(NOW),
    ]);

    expect(a.processed + b.processed).toBe(1);
    expect(a.review + b.review).toBe(0);
  });

  it("aborts completion when a lease is lost before completion", async () => {
    const event = {
      id: "evt_lost",
      environment: "sandbox",
      eventId: "bachs_evt_lost",
      accountId: "acct_1",
      eventType: "checkout.expired",
      facts: {
        kind: "checkout.expired",
        checkoutId: "chk_expired",
        chargeId: null,
        reference: "att_1",
        status: "EXPIRED",
        paymentStatus: "UNPAID",
        currency: "NGN",
        amount: "10000.00",
        occurredAt: "2026-12-28T11:59:00Z",
      },
      state: "PENDING",
      retries: 0,
      nextAt: new Date("2026-12-28T11:59:00.000Z"),
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([event]);
    // Claim succeeds, but ownership check inside transaction finds no row (lost lease).
    mockedDb.paymentEvent.updateMany.mockResolvedValueOnce({ count: 1 });
    mockedDb.paymentEvent.findFirst.mockResolvedValueOnce(null);

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 0, review: 0 });
    expect(mockedDb.checkoutAttempt.updateMany).not.toHaveBeenCalled();
  });

  it("reclaims abandoned RUNNING items whose leaseUntil has expired", async () => {
    const abandoned = {
      id: "evt_abandoned",
      environment: "sandbox",
      eventId: "bachs_evt_abandoned",
      accountId: "acct_1",
      eventType: "checkout.completed",
      facts: {
        kind: "checkout.completed",
        checkoutId: "chk_1",
        chargeId: null,
        reference: "att_1",
        status: "COMPLETED",
        paymentStatus: "PAID",
        currency: "NGN",
        amount: "5000.00",
        occurredAt: null,
      },
      state: "RUNNING",
      retries: 1,
      nextAt: new Date("2026-12-28T11:50:00.000Z"),
      leaseToken: "old_token",
      leaseUntil: new Date("2026-12-28T11:55:00.000Z"),
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([abandoned]);

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 1, review: 0 });
    expect(mockedDb.paymentEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 25,
        where: {
          OR: [
            { state: "PENDING", nextAt: { lte: NOW } },
            { state: "RUNNING", leaseUntil: { lte: NOW } },
          ],
        },
      }),
    );
  });

  it("marks REVIEW with a safe reason and alerts ops after 8 failed attempts", async () => {
    const failingEvent = {
      id: "evt_exhaust",
      environment: "sandbox",
      eventId: "bachs_evt_exhaust",
      accountId: "acct_1",
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: "chg_1",
        checkoutId: "chk_1",
        reference: "att_1",
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "15000.00",
        occurredAt: null,
      },
      state: "PENDING",
      retries: 7,
      nextAt: new Date("2026-12-28T11:59:00.000Z"),
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([failingEvent]);
    mockedCollect.mockRejectedValueOnce(
      new PaymentEventRetryableError("Checkout session ID not persisted yet"),
    );

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await runPaymentBatch(NOW);
    errorSpy.mockRestore();

    expect(result).toEqual({ processed: 0, review: 1 });
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "evt_exhaust",
          state: "RUNNING",
        }),
        data: expect.objectContaining({
          state: "REVIEW",
          retries: 8,
          reason: "retry_exhausted",
          leaseToken: null,
          leaseUntil: null,
        }),
      }),
    );
    expect(mockedDb.paymentEffect.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            key: paymentEffectKey(
              "evt_exhaust",
              PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
              PAYMENT_EFFECT_ROLE.OPS,
            ),
            kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
            resourceId: "evt_exhaust",
          }),
        ],
        skipDuplicates: true,
      }),
    );
  });
});

describe("runPaymentBatch — event routing", () => {
  it("routes collection.succeeded to collect with the claimed leaseToken", async () => {
    const event = {
      id: "evt_col",
      environment: "sandbox",
      eventId: "bachs_col_1",
      accountId: "acct_1",
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: "chg_1",
        checkoutId: "chk_1",
        reference: "att_1",
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "15000.00",
        occurredAt: null,
      },
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([event]);
    mockedDb.paymentEvent.findUnique.mockResolvedValue({
      state: "DONE",
      leaseToken: null,
    });

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 1, review: 0 });
    expect(mockedCollect).toHaveBeenCalledWith("evt_col", expect.any(String));
  });

  it("clears openKey on verified terminal checkout.expired but never downgrades PAID", async () => {
    const event = {
      id: "evt_exp",
      environment: "sandbox",
      eventId: "bachs_exp_1",
      accountId: "acct_1",
      eventType: "checkout.expired",
      facts: {
        kind: "checkout.expired",
        checkoutId: "chk_exp_1",
        chargeId: null,
        reference: "att_exp_1",
        status: "EXPIRED",
        paymentStatus: "UNPAID",
        currency: "NGN",
        amount: "10000.00",
        occurredAt: null,
      },
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([event]);
    mockedDb.paymentEvent.findFirst.mockResolvedValue({ id: "evt_exp" });
    mockedDb.checkoutAttempt.findUnique.mockResolvedValue({
      id: "att_exp_1",
      accountId: "acct_1",
      state: "OPEN",
    });

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 1, review: 0 });
    expect(mockedDb.checkoutAttempt.updateMany).toHaveBeenCalledWith({
      where: {
        id: "att_exp_1",
        state: { notIn: ["PAID", "REVIEW"] },
      },
      data: {
        state: "EXPIRED",
        openKey: null,
      },
    });
  });

  it("refreshes merchant account on account.updated and retries on provider downtime", async () => {
    const event = {
      id: "evt_acct",
      environment: "sandbox",
      eventId: "bachs_acct_1",
      accountId: "acct_1",
      eventType: "account.updated",
      facts: {
        kind: "account.updated",
        accountId: "acct_1",
        status: "active",
        payoutsEnabled: true,
        chargesEnabled: true,
        occurredAt: null,
      },
      state: "PENDING",
      retries: 1,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([event]);
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      id: "merch_1",
      environment: "sandbox",
      accountId: "acct_1",
    });
    mockedRefreshAccount.mockRejectedValueOnce(
      new BachsRequestError({
        message: "Bachs API request failed with status 503",
        code: "HTTP_ERROR",
        retryable: true,
        outcome: "unknown",
        status: 503,
        method: "GET",
      }),
    );

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 0, review: 0 });
    expect(mockedRefreshAccount).toHaveBeenCalledWith("merch_1");
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "evt_acct", state: "RUNNING" }),
        data: expect.objectContaining({
          state: "PENDING",
          retries: 2,
          nextAt: new Date(NOW.getTime() + retryDelay(1) * 1000),
          leaseToken: null,
          leaseUntil: null,
        }),
      }),
    );
  });

  it("tracks payout.failed, refunds, and disputes for review without calling collect", async () => {
    const payoutFailed = {
      id: "evt_pf",
      environment: "sandbox",
      eventId: "bachs_pf_1",
      accountId: "acct_1",
      eventType: "payout.failed",
      facts: {
        kind: "payout.failed",
        payoutId: "po_1",
        reference: null,
        status: "FAILED",
        currency: "NGN",
        amount: "50000.00",
        occurredAt: null,
      },
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([payoutFailed]);
    mockedDb.paymentEvent.findFirst.mockResolvedValue({ id: "evt_pf" });

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 0, review: 1 });
    expect(mockedCollect).not.toHaveBeenCalled();
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          state: "REVIEW",
          reason: "payout_failed",
        }),
      }),
    );
  });
});

describe("runPaymentBatch — post-payment effects & replay", () => {
  it("retries finalize_receipt when finalizeReceipt swallows an upload failure and leaves url null", async () => {
    const effect = {
      id: "eff_pdf",
      key: paymentEffectKey(
        "pay_1",
        PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
        PAYMENT_EFFECT_ROLE.SYSTEM,
      ),
      kind: PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
      resourceId: "rcp_1",
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEffect.findMany.mockResolvedValue([effect]);
    mockedDb.receipt.findUnique
      .mockResolvedValueOnce({ id: "rcp_1", url: null })
      .mockResolvedValueOnce({ id: "rcp_1", url: null });
    mockedFinalizeReceipt.mockResolvedValueOnce(undefined);

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 0, review: 0 });
    expect(mockedFinalizeReceipt).toHaveBeenCalledWith("rcp_1");
    expect(mockedDb.paymentEffect.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "eff_pdf", state: "RUNNING" }),
        data: expect.objectContaining({
          state: "PENDING",
          retries: 1,
          nextAt: new Date(NOW.getTime() + 30_000),
        }),
      }),
    );
  });

  it("replays pending post-payment effects after a crash between commit and notification", async () => {
    const effects = [
      {
        id: "eff_1",
        key: paymentEffectKey(
          "pay_1",
          PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
          PAYMENT_EFFECT_ROLE.SYSTEM,
        ),
        kind: PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
        resourceId: "rcp_1",
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
      {
        id: "eff_2",
        key: paymentEffectKey(
          "pay_1",
          PAYMENT_EFFECT_KIND.ORDER_PAID_EMAIL,
          PAYMENT_EFFECT_ROLE.CUSTOMER,
        ),
        kind: PAYMENT_EFFECT_KIND.ORDER_PAID_EMAIL,
        resourceId: "pay_1",
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
      {
        id: "eff_3",
        key: paymentEffectKey(
          "pay_1",
          PAYMENT_EFFECT_KIND.ORDER_PAID_ALERT,
          PAYMENT_EFFECT_ROLE.OWNER,
        ),
        kind: PAYMENT_EFFECT_KIND.ORDER_PAID_ALERT,
        resourceId: "pay_1",
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
    ];

    mockedDb.paymentEffect.findMany.mockResolvedValue(effects);
    mockedDb.receipt.findUnique
      .mockResolvedValueOnce({ id: "rcp_1", url: null })
      .mockResolvedValueOnce({
        id: "rcp_1",
        url: "https://cdn.test/RCP-1001.pdf",
      });
    mockedDb.payment.findUnique.mockResolvedValue({
      id: "pay_1",
      businessId: "biz_1",
      amount: 25000,
      clientEmail: "ada@example.test",
      receipt: {
        id: "rcp_1",
        publicId: "rcp_pub_1",
        url: "https://cdn.test/RCP-1001.pdf",
      },
      order: {
        id: "ord_1",
        publicId: "ord_pub_1",
        orderNumber: "ORD-1001",
        clientName: "Ada",
        clientEmail: "ada@example.test",
        total: 25000,
        currency: "NGN",
        fulfilment: "PICKUP",
        deliveryAddress: null,
        oversold: false,
        lines: [{ name: "Wig", quantity: 1, total: 25000 }],
        business: {
          id: "biz_1",
          name: "Acme",
          email: "owner@acme.test",
          address: "12 Marina",
        },
        receipt: {
          id: "rcp_1",
          publicId: "rcp_pub_1",
          url: "https://cdn.test/RCP-1001.pdf",
        },
      },
    });

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 3, review: 0 });
    expect(mockedFinalizeReceipt).toHaveBeenCalledWith("rcp_1");
    expect(mockedEmailService.sendOrderEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "confirmed",
        to: "ada@example.test",
        orderNumber: "ORD-1001",
      }),
      {
        idempotencyKey: paymentEffectKey(
          "pay_1",
          PAYMENT_EFFECT_KIND.ORDER_PAID_EMAIL,
          PAYMENT_EFFECT_ROLE.CUSTOMER,
        ),
      },
    );
    expect(mockedOwnerNotifier.notifyStrict).toHaveBeenCalledWith(
      "biz_1",
      expect.stringContaining("ORD-1001"),
    );
  });

  it("routes uncertain non-idempotent notification sends to REVIEW", async () => {
    const effect = {
      id: "eff_uncertain",
      key: paymentEffectKey(
        "pay_1",
        PAYMENT_EFFECT_KIND.INVOICE_PAID_ALERT,
        PAYMENT_EFFECT_ROLE.OWNER,
      ),
      kind: PAYMENT_EFFECT_KIND.INVOICE_PAID_ALERT,
      resourceId: "pay_1",
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEffect.findMany.mockResolvedValue([effect]);
    mockedDb.payment.findUnique.mockResolvedValue({
      id: "pay_1",
      businessId: "biz_1",
      amount: 15000,
      invoice: {
        id: "inv_1",
        invoiceNumber: "INV-1001",
        clientName: "Tolu",
        currency: "NGN",
      },
    });
    mockedOwnerNotifier.notifyStrict.mockResolvedValueOnce({
      attempted: 2,
      delivered: 1,
      failed: 1,
      uncertain: true,
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await runPaymentBatch(NOW);
    errorSpy.mockRestore();

    expect(result).toEqual({ processed: 0, review: 1 });
    expect(mockedDb.paymentEffect.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "eff_uncertain",
          state: "RUNNING",
        }),
        data: expect.objectContaining({
          state: "REVIEW",
          leaseToken: null,
          leaseUntil: null,
        }),
      }),
    );
  });

  it("reuses stored googleEventId on booking_calendar replay without creating a duplicate event", async () => {
    const effect = {
      id: "eff_cal",
      key: paymentEffectKey(
        "pay_1",
        PAYMENT_EFFECT_KIND.BOOKING_CALENDAR,
        PAYMENT_EFFECT_ROLE.OWNER,
      ),
      kind: PAYMENT_EFFECT_KIND.BOOKING_CALENDAR,
      resourceId: "bkg_1",
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEffect.findMany.mockResolvedValue([effect]);
    mockedDb.booking.findUnique.mockResolvedValue({
      id: "bkg_1",
      googleEventId: "existing_gcal_id",
      business: { id: "biz_1", googleCalendarRefreshToken: "rt" },
      service: { name: "Haircut", bookingMode: "SLOT" },
    });

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 1, review: 0 });
    expect(mockedGoogleCalendarService.createEventStrict).not.toHaveBeenCalled();
    expect(mockedDb.booking.update).not.toHaveBeenCalled();
  });

  it("finalizes receipt PDF before sending invoice_paid_email and passes idempotencyKey", async () => {
    const effect = {
      id: "eff_inv_email",
      key: paymentEffectKey(
        "pay_inv_1",
        PAYMENT_EFFECT_KIND.INVOICE_PAID_EMAIL,
        PAYMENT_EFFECT_ROLE.CUSTOMER,
      ),
      kind: PAYMENT_EFFECT_KIND.INVOICE_PAID_EMAIL,
      resourceId: "pay_inv_1",
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEffect.findMany.mockResolvedValue([effect]);
    mockedDb.payment.findUnique.mockResolvedValue({
      id: "pay_inv_1",
      businessId: "biz_1",
      amount: 50000,
      receipt: {
        id: "rcp_inv_1",
        publicId: "rcp_pub_inv",
        receiptNumber: "RCP-1010",
        name: "Tolu",
        email: "tolu@example.test",
        amountPaid: 50000,
        currency: "NGN",
        paymentMethod: "BACHS",
        createdAt: NOW,
        url: null,
      },
      invoice: {
        id: "inv_1",
        business: { id: "biz_1", name: "Acme", email: "owner@acme.test" },
      },
    });
    mockedDb.receipt.findUnique
      .mockResolvedValueOnce({ id: "rcp_inv_1", url: null })
      .mockResolvedValueOnce({
        id: "rcp_inv_1",
        url: "https://cdn.test/RCP-1010.pdf",
      });

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 1, review: 0 });
    expect(mockedFinalizeReceipt).toHaveBeenCalledWith("rcp_inv_1");
    expect(mockedEmailService.sendReceiptEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "tolu@example.test",
        number: "RCP-1010",
      }),
      { idempotencyKey: effect.key },
    );
  });

  it("escalates an effect to REVIEW after 8 failed attempts", async () => {
    const effect = {
      id: "eff_exhaust",
      key: paymentEffectKey(
        "pay_1",
        PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
        PAYMENT_EFFECT_ROLE.SYSTEM,
      ),
      kind: PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
      resourceId: "rcp_1",
      state: "PENDING",
      retries: 7,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEffect.findMany.mockResolvedValue([effect]);
    mockedDb.receipt.findUnique
      .mockResolvedValueOnce({ id: "rcp_1", url: null })
      .mockResolvedValueOnce({ id: "rcp_1", url: null });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await runPaymentBatch(NOW);
    errorSpy.mockRestore();

    expect(result).toEqual({ processed: 0, review: 1 });
    expect(mockedDb.paymentEffect.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "eff_exhaust",
          state: "RUNNING",
        }),
        data: expect.objectContaining({
          state: "REVIEW",
          retries: 8,
          leaseToken: null,
          leaseUntil: null,
        }),
      }),
    );
  });

  it("never downgrades a PAID checkout attempt on checkout.expired", async () => {
    const event = {
      id: "evt_exp_paid",
      environment: "sandbox",
      eventId: "bachs_exp_paid",
      accountId: "acct_1",
      eventType: "checkout.expired",
      facts: {
        kind: "checkout.expired",
        checkoutId: "chk_paid",
        chargeId: null,
        reference: "att_paid",
        status: "EXPIRED",
        paymentStatus: "UNPAID",
        currency: "NGN",
        amount: "10000.00",
        occurredAt: null,
      },
      state: "PENDING",
      retries: 0,
      nextAt: NOW,
      leaseToken: null,
      leaseUntil: null,
    };

    mockedDb.paymentEvent.findMany.mockResolvedValue([event]);
    mockedDb.paymentEvent.findFirst.mockResolvedValue({ id: "evt_exp_paid" });
    mockedDb.checkoutAttempt.findUnique.mockResolvedValue({
      id: "att_paid",
      accountId: "acct_1",
      state: "PAID",
    });

    const result = await runPaymentBatch(NOW);

    expect(result).toEqual({ processed: 1, review: 0 });
    expect(mockedDb.checkoutAttempt.updateMany).not.toHaveBeenCalled();
  });

  it("handles capability.updated, collection.underpaid, collection.failed, payout.paid, refund, and dispute events", async () => {
    const events = [
      {
        id: "evt_cap",
        environment: "sandbox",
        eventId: "b_cap",
        accountId: "acct_1",
        eventType: "capability.updated",
        facts: {
          kind: "capability.updated",
          accountId: "acct_1",
          capability: "ngn_card_payments",
          status: "active",
          occurredAt: null,
        },
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
      {
        id: "evt_underpaid",
        environment: "sandbox",
        eventId: "b_under",
        accountId: "acct_1",
        eventType: "collection.underpaid",
        facts: {
          kind: "collection.underpaid",
          chargeId: "chg_u",
          checkoutId: "chk_u",
          reference: "att_u",
          status: "UNDERPAID",
          currency: "NGN",
          amount: "5000.00",
          expectedAmount: "10000.00",
          occurredAt: null,
        },
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
      {
        id: "evt_failed",
        environment: "sandbox",
        eventId: "b_fail",
        accountId: "acct_1",
        eventType: "collection.failed",
        facts: {
          kind: "collection.failed",
          chargeId: "chg_f",
          checkoutId: "chk_f",
          reference: "att_f",
          status: "FAILED",
          currency: "NGN",
          amount: "10000.00",
          expectedAmount: null,
          occurredAt: null,
        },
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
      {
        id: "evt_pp",
        environment: "sandbox",
        eventId: "b_pp",
        accountId: "acct_1",
        eventType: "payout.paid",
        facts: {
          kind: "payout.paid",
          payoutId: "po_paid",
          reference: null,
          status: "PAID",
          currency: "NGN",
          amount: "50000.00",
          occurredAt: null,
        },
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
      {
        id: "evt_ref",
        environment: "sandbox",
        eventId: "b_ref",
        accountId: "acct_1",
        eventType: "refund.created",
        facts: {
          kind: "refund",
          eventType: "refund.created",
          refundId: "rf_1",
          chargeId: "chg_1",
          reference: null,
          status: "PENDING",
          currency: "NGN",
          amount: "10000.00",
          occurredAt: null,
        },
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
      {
        id: "evt_disp",
        environment: "sandbox",
        eventId: "b_disp",
        accountId: "acct_1",
        eventType: "dispute.created",
        facts: {
          kind: "dispute",
          eventType: "dispute.created",
          disputeId: "dp_1",
          chargeId: "chg_1",
          reference: null,
          status: "OPEN",
          currency: "NGN",
          amount: "10000.00",
          dueAt: null,
          occurredAt: null,
        },
        state: "PENDING",
        retries: 0,
        nextAt: NOW,
        leaseToken: null,
        leaseUntil: null,
      },
    ];

    mockedDb.paymentEvent.findMany.mockResolvedValue(events);
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      id: "merch_1",
      environment: "sandbox",
      accountId: "acct_1",
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await runPaymentBatch(NOW);
    errorSpy.mockRestore();

    expect(result).toEqual({ processed: 3, review: 3 });
    expect(mockedCollect).not.toHaveBeenCalled();
    expect(mockedRefreshAccount).toHaveBeenCalledWith("merch_1");
    expect(mockedReconcile).toHaveBeenCalledWith(NOW);
  });

  it("calls reconcile after each batch and adds flagged items to review count", async () => {
    mockedReconcile.mockResolvedValueOnce(2);

    const result = await runPaymentBatch(NOW);

    expect(mockedReconcile).toHaveBeenCalledWith(NOW);
    expect(result).toEqual({ processed: 0, review: 2 });
  });
});
