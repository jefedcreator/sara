import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const {
  mockedEmailService,
  mockedEmailReceipt,
  mockedOwnerNotifier,
  mockedGoogleCalendarService,
  mockedFinalizeReceipt,
} = vi.hoisted(() => ({
  mockedEmailService: {
    sendBookingConfirmationEmail: vi.fn(),
    sendNewBookingEmail: vi.fn(),
    sendBookingCancellationEmail: vi.fn(),
    sendOrderEmail: vi.fn(),
    sendReceiptEmail: vi.fn(),
  },
  mockedEmailReceipt: vi.fn(),
  mockedOwnerNotifier: {
    notify: vi.fn(),
    notifyStrict: vi.fn(),
  },
  mockedGoogleCalendarService: {
    createEvent: vi.fn(),
    createEventStrict: vi.fn(),
  },
  mockedFinalizeReceipt: vi.fn(),
}));

vi.mock("@/backend/services/email", () => ({
  emailService: mockedEmailService,
}));
vi.mock("@/backend/services/email/documents", () => ({
  emailReceipt: mockedEmailReceipt,
}));
vi.mock("@/backend/services/messaging/notify", () => ({
  ownerNotifier: mockedOwnerNotifier,
}));
vi.mock("@/backend/services/googleCalendar", () => ({
  googleCalendarService: mockedGoogleCalendarService,
}));
vi.mock("@/backend/services/receipt/finalize", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/backend/services/receipt/finalize")>();
  return {
    ...actual,
    finalizeReceipt: mockedFinalizeReceipt,
  };
});

import {
  paymentEventFactsSchema,
  type PaymentEventFacts,
} from "@/backend/services/bachs/events";
import { invoicePayments } from "@/backend/services/invoice/payment";
import {
  buildOpenKey,
  computeAttemptDigest,
} from "@/backend/services/payments/attempts";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import { reconcile } from "@/backend/services/payments/reconcile";
import { runPaymentBatch } from "@/backend/services/payments/worker";
import { receiptService } from "@/backend/services/receipt";
import { db } from "@/server/db";

interface FixtureTracker {
  ownerIds: string[];
  businessIds: string[];
  merchantIds: string[];
  accountIds: string[];
  eventIds: string[];
  attemptIds: string[];
}

const tracker: FixtureTracker = {
  ownerIds: [],
  businessIds: [],
  merchantIds: [],
  accountIds: [],
  eventIds: [],
  attemptIds: [],
};

async function createMerchantFixture(label: string) {
  const token = randomUUID();
  const accountId = `acct_test_${token}`;
  const owner = await db.user.create({
    data: {
      name: `Payments Owner ${label}`,
      email: `owner-${token}@payments.test`,
    },
  });
  tracker.ownerIds.push(owner.id);

  const business = await db.business.create({
    data: {
      ownerId: owner.id,
      name: `Payments Biz ${label} ${token.slice(0, 8)}`,
      slug: `pay-biz-${token}`,
      email: `biz-${token}@payments.test`,
      currency: "NGN",
      sells: "BOTH",
      offersPickup: true,
      googleCalendarId: "primary",
      googleCalendarRefreshToken: "stub-refresh-token",
    },
  });
  tracker.businessIds.push(business.id);

  const merchant = await db.merchantAccount.create({
    data: {
      businessId: business.id,
      environment: "sandbox",
      accountId,
      enrolled: true,
      card: true,
      transfer: true,
      payouts: true,
      bankReady: true,
      state: "ACTIVE",
    },
  });
  tracker.merchantIds.push(merchant.id);
  tracker.accountIds.push(accountId);

  return { token, owner, business, merchant, accountId };
}

async function createOpenAttempt(params: {
  merchant: { id: string; accountId: string | null; environment: string };
  kind: "order" | "booking" | "invoice";
  targetId: string;
  publicId: string;
  gross: string;
  fee?: string;
  checkoutId?: string;
  state?: string;
  expiresAt?: Date | null;
  updatedAt?: Date;
}) {
  const accountId = params.merchant.accountId!;
  const gross = new Prisma.Decimal(params.gross);
  const fee = new Prisma.Decimal(params.fee ?? "0.00");
  const checkoutId = params.checkoutId ?? `chk_${randomUUID()}`;
  const digest = computeAttemptDigest({
    merchantId: params.merchant.id,
    accountId,
    environment: params.merchant.environment,
    kind: params.kind,
    targetId: params.targetId,
    publicId: params.publicId,
    gross,
    fee,
    currency: "NGN",
  });

  const attempt = await db.checkoutAttempt.create({
    data: {
      merchantId: params.merchant.id,
      accountId,
      environment: params.merchant.environment,
      kind: params.kind,
      targetId: params.targetId,
      publicId: params.publicId,
      requestKey: `req_${randomUUID()}`,
      digest,
      gross,
      fee,
      currency: "NGN",
      state: params.state ?? "OPEN",
      checkoutId: params.state === "CREATING" ? null : checkoutId,
      expiresAt:
        params.expiresAt === undefined
          ? new Date(Date.now() + 60 * 60 * 1000)
          : params.expiresAt,
      openKey: buildOpenKey(params.merchant.id, params.kind, params.targetId),
      ...(params.updatedAt ? { updatedAt: params.updatedAt } : {}),
    },
  });

  tracker.attemptIds.push(attempt.id);
  return attempt;
}

async function createSignedEvent(params: {
  accountId: string;
  eventType: string;
  facts: PaymentEventFacts;
  state?: string;
  nextAt?: Date;
  updatedAt?: Date;
}) {
  // Enforce the exact same PaymentEvent.facts contract used by webhook ingestion.
  const validatedFacts = paymentEventFactsSchema.parse(params.facts);
  const event = await db.paymentEvent.create({
    data: {
      environment: "sandbox",
      eventId: `bachs_evt_${randomUUID()}`,
      accountId: params.accountId,
      eventType: params.eventType,
      facts: validatedFacts,
      state: params.state ?? "PENDING",
      nextAt: params.nextAt ?? new Date(Date.now() - 1000),
      ...(params.updatedAt ? { updatedAt: params.updatedAt } : {}),
    },
  });

  tracker.eventIds.push(event.id);
  return event;
}

async function seedOrderFixture(label: string) {
  const base = await createMerchantFixture(label);
  const customer = await db.customer.create({
    data: {
      businessId: base.business.id,
      name: "Ada Buyer",
      nameKey: "ada buyer",
      email: `ada-${base.token}@customer.test`,
      phone: `+23480${Math.floor(10000000 + Math.random() * 89999999)}`,
    },
  });

  const product = await db.product.create({
    data: {
      businessId: base.business.id,
      name: "Silk Bonnet",
      slug: `bonnet-${base.token}`,
      price: new Prisma.Decimal("5000.00"),
      tracksStock: true,
      options: {
        create: [{ name: "Standard", stock: 3, position: 0 }],
      },
    },
    include: { options: true },
  });
  const option = product.options[0]!;

  const order = await db.order.create({
    data: {
      slug: `ord-${base.token}`,
      businessId: base.business.id,
      customerId: customer.id,
      status: "AWAITING_PAYMENT",
      source: "ONLINE",
      fulfilment: "PICKUP",
      deliveryFee: new Prisma.Decimal("0.00"),
      subtotal: new Prisma.Decimal("10000.00"),
      total: new Prisma.Decimal("10000.00"),
      currency: "NGN",
      clientName: customer.name,
      clientEmail: customer.email,
      clientPhone: customer.phone,
      lines: {
        create: [
          {
            productOptionId: option.id,
            name: "Silk Bonnet",
            quantity: 2,
            unitPrice: new Prisma.Decimal("5000.00"),
            total: new Prisma.Decimal("10000.00"),
          },
        ],
      },
    },
  });

  const attempt = await createOpenAttempt({
    merchant: base.merchant,
    kind: "order",
    targetId: order.id,
    publicId: order.publicId,
    gross: "10000.00",
    fee: "150.00",
  });

  return { ...base, customer, product, option, order, attempt };
}

async function cleanupFixtures() {
  const businessIds = tracker.businessIds.splice(0);
  const merchantIds = tracker.merchantIds.splice(0);
  const accountIds = tracker.accountIds.splice(0);
  const eventIds = tracker.eventIds.splice(0);
  const attemptIds = tracker.attemptIds.splice(0);
  const ownerIds = tracker.ownerIds.splice(0);

  if (businessIds.length === 0 && ownerIds.length === 0 && eventIds.length === 0) {
    return;
  }

  // Collect fixture resource IDs so we delete ONLY this run's PaymentEffects.
  const [payments, receipts, bookings, orders, invoices] =
    businessIds.length > 0
      ? await Promise.all([
          db.payment.findMany({
            where: { businessId: { in: businessIds } },
            select: { id: true },
          }),
          db.receipt.findMany({
            where: { businessId: { in: businessIds } },
            select: { id: true },
          }),
          db.booking.findMany({
            where: { businessId: { in: businessIds } },
            select: { id: true },
          }),
          db.order.findMany({
            where: { businessId: { in: businessIds } },
            select: { id: true },
          }),
          db.invoice.findMany({
            where: { businessId: { in: businessIds } },
            select: { id: true },
          }),
        ])
      : [[], [], [], [], []];

  const resourceIds = [
    ...eventIds,
    ...attemptIds,
    ...payments.map((p) => p.id),
    ...receipts.map((r) => r.id),
    ...bookings.map((b) => b.id),
    ...orders.map((o) => o.id),
    ...invoices.map((i) => i.id),
  ];

  // Delete in strict foreign-key order (MerchantAccount & CheckoutAttempt use RESTRICT).
  if (resourceIds.length > 0) {
    await db.paymentEffect.deleteMany({
      where: { resourceId: { in: resourceIds } },
    });
  }
  if (eventIds.length > 0 || accountIds.length > 0) {
    await db.paymentEvent.deleteMany({
      where: {
        OR: [
          ...(eventIds.length > 0 ? [{ id: { in: eventIds } }] : []),
          ...(accountIds.length > 0 ? [{ accountId: { in: accountIds } }] : []),
        ],
      },
    });
  }
  if (merchantIds.length > 0) {
    await db.checkoutAttempt.deleteMany({
      where: { merchantId: { in: merchantIds } },
    });
    await db.merchantAccount.deleteMany({
      where: { id: { in: merchantIds } },
    });
  }
  if (businessIds.length > 0) {
    await db.booking.deleteMany({
      where: { businessId: { in: businessIds } },
    });
  }
  if (ownerIds.length > 0) {
    await db.user.deleteMany({
      where: { id: { in: ownerIds } },
    });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedEmailService.sendBookingConfirmationEmail.mockResolvedValue({
    success: true,
  });
  mockedEmailService.sendNewBookingEmail.mockResolvedValue({ success: true });
  mockedEmailService.sendBookingCancellationEmail.mockResolvedValue({
    success: true,
  });
  mockedEmailService.sendOrderEmail.mockResolvedValue({ success: true });
  mockedEmailService.sendReceiptEmail.mockResolvedValue({ success: true });
  mockedEmailReceipt.mockResolvedValue(undefined);
  mockedOwnerNotifier.notify.mockResolvedValue(undefined);
  mockedOwnerNotifier.notifyStrict.mockResolvedValue({
    attempted: 1,
    delivered: 1,
    failed: 0,
    uncertain: false,
  });
  mockedGoogleCalendarService.createEvent.mockResolvedValue("gcal_stub");
  mockedGoogleCalendarService.createEventStrict.mockImplementation(async () => ({
    status: "created",
    googleEventId: `gcal_${randomUUID()}`,
  }));
  mockedFinalizeReceipt.mockImplementation(async (receiptId: string) => {
    await db.receipt.update({
      where: { id: receiptId },
      data: { url: `https://stub.local/receipts/${receiptId}.pdf` },
    });
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupFixtures();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("PostgreSQL payment concurrency and reconciliation guarantees", () => {
  it("keeps the payment suite on its disposable database", () => {
    expect(new URL(process.env.DATABASE_URL ?? "").pathname).toBe(
      "/sara_payments_test",
    );
    expect(process.env.DIRECT_URL).toBe(process.env.DATABASE_URL);
  });

  it("records one payment, one receipt, and one stock decrement when competing workers process two events with the same charge ID", async () => {
    const { accountId, option, order, attempt } =
      await seedOrderFixture("same-charge");
    const sharedChargeId = `chg_same_${randomUUID()}`;

    const [eventA, eventB] = await Promise.all([
      createSignedEvent({
        accountId,
        eventType: "collection.succeeded",
        facts: {
          kind: "collection.succeeded",
          chargeId: sharedChargeId,
          checkoutId: attempt.checkoutId,
          reference: attempt.id,
          status: "SUCCEEDED",
          currency: "NGN",
          amount: "10000.00",
          occurredAt: new Date().toISOString(),
        },
      }),
      createSignedEvent({
        accountId,
        eventType: "collection.succeeded",
        facts: {
          kind: "collection.succeeded",
          chargeId: sharedChargeId,
          checkoutId: attempt.checkoutId,
          reference: attempt.id,
          status: "SUCCEEDED",
          currency: "NGN",
          amount: "10000.00",
          occurredAt: new Date().toISOString(),
        },
      }),
    ]);

    await Promise.all([runPaymentBatch(new Date()), runPaymentBatch(new Date())]);

    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
    expect(
      await db.receipt.count({ where: { businessId: order.businessId } }),
    ).toBe(1);
    expect(
      (await db.productOption.findUniqueOrThrow({ where: { id: option.id } }))
        .stock,
    ).toBe(1);

    const refreshedOrder = await db.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(refreshedOrder.status).toBe("NEW");
    expect(refreshedOrder.receiptId).toBeTruthy();

    const events = await db.paymentEvent.findMany({
      where: { id: { in: [eventA.id, eventB.id] } },
    });
    expect(events.map((e) => e.state)).toEqual(["DONE", "DONE"]);

    // Drain any remaining queued effects and verify notifications are unique.
    await runPaymentBatch(new Date());
    expect(mockedOwnerNotifier.notifyStrict).toHaveBeenCalledTimes(1);
    expect(mockedEmailService.sendOrderEmail).toHaveBeenCalledTimes(1);
  });

  it("records two money records, one stock decrement, and a review alert when competing events carry distinct charge IDs", async () => {
    const { accountId, option, order, attempt } =
      await seedOrderFixture("distinct-charges");

    await Promise.all([
      createSignedEvent({
        accountId,
        eventType: "collection.succeeded",
        facts: {
          kind: "collection.succeeded",
          chargeId: `chg_first_${randomUUID()}`,
          checkoutId: attempt.checkoutId,
          reference: attempt.id,
          status: "SUCCEEDED",
          currency: "NGN",
          amount: "10000.00",
          occurredAt: new Date().toISOString(),
        },
      }),
      createSignedEvent({
        accountId,
        eventType: "collection.succeeded",
        facts: {
          kind: "collection.succeeded",
          chargeId: `chg_second_${randomUUID()}`,
          checkoutId: attempt.checkoutId,
          reference: attempt.id,
          status: "SUCCEEDED",
          currency: "NGN",
          amount: "10000.00",
          occurredAt: new Date().toISOString(),
        },
      }),
    ]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await Promise.all([runPaymentBatch(new Date()), runPaymentBatch(new Date())]);
    // Drain any retried event or queued review alert effect.
    await runPaymentBatch(new Date(Date.now() + 60_000));
    errorSpy.mockRestore();

    const payments = await db.payment.findMany({
      where: { orderId: order.id },
    });
    expect(payments).toHaveLength(2);
    expect(
      (await db.productOption.findUniqueOrThrow({ where: { id: option.id } }))
        .stock,
    ).toBe(1);
    expect(
      await db.receipt.count({ where: { businessId: order.businessId } }),
    ).toBe(1);

    const updatedAttempt = await db.checkoutAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(updatedAttempt.state).toBe("REVIEW");

    const reviewAlerts = await db.paymentEffect.findMany({
      where: {
        kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
        resourceId: { in: payments.map((p) => p.id) },
      },
    });
    expect(reviewAlerts.length).toBeGreaterThanOrEqual(1);
  });

  it("cancels a late booking payment when the last slot was taken, records the payment, and sends unique refund/cancel alerts without calendar sync", async () => {
    const { token, business, merchant, accountId } =
      await createMerchantFixture("booking-late-slot");

    const service = await db.service.create({
      data: {
        businessId: business.id,
        name: "Private Consult",
        slug: `consult-${token}`,
        duration: 60,
        price: new Prisma.Decimal("25000.00"),
        bookingMode: "SLOT",
      },
    });

    const startTime = new Date("2026-12-29T10:00:00.000Z");
    const endTime = new Date("2026-12-29T11:00:00.000Z");

    // Competing customer already confirmed the slot after the first hold expired.
    await db.booking.create({
      data: {
        slug: `bkg-winner-${token}`,
        businessId: business.id,
        serviceId: service.id,
        startTime,
        endTime,
        status: "CONFIRMED",
        clientName: "Winner Client",
        clientEmail: "winner@customer.test",
        amount: new Prisma.Decimal("25000.00"),
      },
    });

    const lateBooking = await db.booking.create({
      data: {
        slug: `bkg-late-${token}`,
        businessId: business.id,
        serviceId: service.id,
        startTime,
        endTime,
        status: "PENDING",
        clientName: "Late Client",
        clientEmail: "late@customer.test",
        amount: new Prisma.Decimal("25000.00"),
        holdExpiresAt: new Date(Date.now() - 5 * 60 * 1000),
      },
    });

    const attempt = await createOpenAttempt({
      merchant,
      kind: "booking",
      targetId: lateBooking.id,
      publicId: lateBooking.publicId,
      gross: "25000.00",
      fee: "375.00",
    });

    await createSignedEvent({
      accountId,
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: `chg_late_${randomUUID()}`,
        checkoutId: attempt.checkoutId,
        reference: attempt.id,
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "25000.00",
        occurredAt: new Date().toISOString(),
      },
    });

    await runPaymentBatch(new Date());
    await runPaymentBatch(new Date());

    const refreshed = await db.booking.findUniqueOrThrow({
      where: { id: lateBooking.id },
    });
    expect(refreshed.status).toBe("CANCELLED");
    expect(
      await db.payment.count({ where: { bookingId: lateBooking.id } }),
    ).toBe(1);
    expect(
      await db.receipt.count({ where: { businessId: business.id } }),
    ).toBe(0);
    expect(mockedGoogleCalendarService.createEventStrict).not.toHaveBeenCalled();
    expect(mockedOwnerNotifier.notifyStrict).toHaveBeenCalledTimes(1);
    expect(
      mockedEmailService.sendBookingCancellationEmail,
    ).toHaveBeenCalledTimes(1);
  });

  it("ensures booking calendar and notification effects execute uniquely even under concurrent batches and replay", async () => {
    const { token, business, merchant, accountId } =
      await createMerchantFixture("booking-unique-effects");

    const service = await db.service.create({
      data: {
        businessId: business.id,
        name: "Bridal Styling",
        slug: `styling-${token}`,
        duration: 90,
        price: new Prisma.Decimal("40000.00"),
        bookingMode: "SLOT",
      },
    });

    const booking = await db.booking.create({
      data: {
        slug: `bkg-ok-${token}`,
        businessId: business.id,
        serviceId: service.id,
        startTime: new Date("2026-12-30T14:00:00.000Z"),
        endTime: new Date("2026-12-30T15:30:00.000Z"),
        status: "PENDING",
        clientName: "Ngozi",
        clientEmail: "ngozi@customer.test",
        amount: new Prisma.Decimal("40000.00"),
        holdExpiresAt: new Date(Date.now() + 30 * 60 * 1000),
      },
    });

    const attempt = await createOpenAttempt({
      merchant,
      kind: "booking",
      targetId: booking.id,
      publicId: booking.publicId,
      gross: "40000.00",
      fee: "600.00",
    });

    await createSignedEvent({
      accountId,
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: `chg_bkg_${randomUUID()}`,
        checkoutId: attempt.checkoutId,
        reference: attempt.id,
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "40000.00",
        occurredAt: new Date().toISOString(),
      },
    });

    await Promise.all([runPaymentBatch(new Date()), runPaymentBatch(new Date())]);
    await Promise.all([runPaymentBatch(new Date()), runPaymentBatch(new Date())]);

    const confirmed = await db.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });
    expect(confirmed.status).toBe("CONFIRMED");
    expect(confirmed.googleEventId).toBeTruthy();
    expect(
      mockedGoogleCalendarService.createEventStrict,
    ).toHaveBeenCalledTimes(1);
    expect(mockedOwnerNotifier.notifyStrict).toHaveBeenCalledTimes(1);
    expect(
      mockedEmailService.sendBookingConfirmationEmail,
    ).toHaveBeenCalledTimes(1);
    expect(mockedEmailService.sendNewBookingEmail).toHaveBeenCalledTimes(1);

    // Simulate replaying the calendar effect after googleEventId is already stored.
    const payment = await db.payment.findFirstOrThrow({
      where: { bookingId: booking.id },
    });
    await db.paymentEffect.update({
      where: {
        key: paymentEffectKey(
          payment.id,
          PAYMENT_EFFECT_KIND.BOOKING_CALENDAR,
          PAYMENT_EFFECT_ROLE.OWNER,
        ),
      },
      data: { state: "PENDING", nextAt: new Date(Date.now() - 1000) },
    });
    await runPaymentBatch(new Date());
    expect(
      mockedGoogleCalendarService.createEventStrict,
    ).toHaveBeenCalledTimes(1);
  });

  it("races a partial invoice payment with a manual settlement without losing money or corrupting balance", async () => {
    const { token, business, merchant, accountId } =
      await createMerchantFixture("invoice-manual-race");

    const invoice = await db.invoice.create({
      data: {
        slug: `inv-race-${token}`,
        businessId: business.id,
        invoiceNumber: `INV-${token.slice(0, 6)}`,
        status: "SENT",
        currency: "NGN",
        clientName: "Tolu Client",
        clientEmail: "tolu@customer.test",
        subtotal: new Prisma.Decimal("50000.00"),
        total: new Prisma.Decimal("50000.00"),
        amountPaid: new Prisma.Decimal("0.00"),
      },
    });

    const attempt = await createOpenAttempt({
      merchant,
      kind: "invoice",
      targetId: invoice.id,
      publicId: invoice.publicId,
      gross: "50000.00",
      fee: "750.00",
    });

    const event = await createSignedEvent({
      accountId,
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: `chg_inv_race_${randomUUID()}`,
        checkoutId: attempt.checkoutId,
        reference: attempt.id,
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "50000.00",
        occurredAt: new Date().toISOString(),
      },
    });

    // Competing manual partial settlement (20,000 NGN cash) racing with Bachs collection (50,000 NGN).
    const manualSettlement = async () => {
      try {
        await db.$transaction(
          async (tx) => {
            const fresh = await tx.invoice.findUniqueOrThrow({
              where: { id: invoice.id },
              select: { status: true, amountPaid: true, total: true },
            });
            if (fresh.status === "PAID") return;

            await tx.payment.create({
              data: {
                businessId: business.id,
                invoiceId: invoice.id,
                amount: new Prisma.Decimal("20000.00"),
                method: "CASH",
                reference: `manual:${randomUUID()}`,
                clientName: invoice.clientName,
              },
            });

            const nextPaid = new Prisma.Decimal(fresh.amountPaid).plus(
              new Prisma.Decimal("20000.00"),
            );
            await tx.invoice.update({
              where: { id: invoice.id },
              data: {
                amountPaid: nextPaid,
                status: nextPaid.gte(fresh.total) ? "PAID" : "PARTIALLY_PAID",
              },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
      } catch (error) {
        // Serializable conflict (40001) is expected if Bachs won the race first.
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code !== "P2034") throw error;
      }
    };

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await Promise.all([runPaymentBatch(new Date()), manualSettlement()]);
    // Ensure any retried event finishes.
    await runPaymentBatch(new Date(Date.now() + 60_000));
    errorSpy.mockRestore();

    const finalInvoice = await db.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
    });
    const finalPayments = await db.payment.findMany({
      where: { invoiceId: invoice.id },
    });
    const finalAttempt = await db.checkoutAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    const finalEvent = await db.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
    });

    // Bachs payment is always recorded; invoice balance is never over-credited.
    expect(finalPayments.some((p) => p.method === "BACHS")).toBe(true);
    expect(new Prisma.Decimal(finalInvoice.amountPaid).lte(finalInvoice.total)).toBe(
      true,
    );

    if (finalPayments.some((p) => p.method === "CASH")) {
      // Manual partial settlement committed first -> Bachs saw changed balance and quarantined for REVIEW.
      expect(finalInvoice.status).toBe("PARTIALLY_PAID");
      expect(finalInvoice.amountPaid.toString()).toBe("20000");
      expect(finalAttempt.state).toBe("REVIEW");
      expect(finalEvent.state).toBe("REVIEW");
    } else {
      // Bachs committed first -> invoice settled cleanly in full.
      expect(finalInvoice.status).toBe("PAID");
      expect(finalInvoice.amountPaid.toString()).toBe("50000");
      expect(finalAttempt.state).toBe("PAID");
      expect(finalEvent.state).toBe("DONE");
    }
  });

  it("rolls back payment and stock cleanly when a receipt write fails and succeeds on retry", async () => {
    const { accountId, option, order, attempt } =
      await seedOrderFixture("rollback-retry");

    const event = await createSignedEvent({
      accountId,
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: `chg_retry_${randomUUID()}`,
        checkoutId: attempt.checkoutId,
        reference: attempt.id,
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "10000.00",
        occurredAt: new Date().toISOString(),
      },
    });

    const originalCreate = receiptService.createInTransaction.bind(
      receiptService,
    );
    const spy = vi
      .spyOn(receiptService, "createInTransaction")
      .mockRejectedValueOnce(new Error("Simulated receipt write failure"))
      .mockImplementation(originalCreate);

    const t0 = new Date();
    await runPaymentBatch(t0);

    // Entire serializable transaction rolled back: no payment, no receipt, stock untouched.
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(0);
    expect(
      await db.receipt.count({ where: { businessId: order.businessId } }),
    ).toBe(0);
    expect(
      (await db.productOption.findUniqueOrThrow({ where: { id: option.id } }))
        .stock,
    ).toBe(3);

    const afterFailureOrder = await db.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(afterFailureOrder.status).toBe("AWAITING_PAYMENT");

    const afterFailureAttempt = await db.checkoutAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(afterFailureAttempt.state).toBe("OPEN");

    const afterFailureEvent = await db.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
    });
    expect(afterFailureEvent.state).toBe("PENDING");
    expect(afterFailureEvent.retries).toBe(1);

    // Retry after backoff window: succeeds cleanly with 1 payment, 1 receipt, and stock 3 -> 1.
    const t1 = new Date(afterFailureEvent.nextAt.getTime() + 1000);
    await runPaymentBatch(t1);
    spy.mockRestore();

    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
    expect(
      await db.receipt.count({ where: { businessId: order.businessId } }),
    ).toBe(1);
    expect(
      (await db.productOption.findUniqueOrThrow({ where: { id: option.id } }))
        .stock,
    ).toBe(1);

    const finalOrder = await db.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(finalOrder.status).toBe("NEW");

    const finalEvent = await db.paymentEvent.findUniqueOrThrow({
      where: { id: event.id },
    });
    expect(finalEvent.state).toBe("DONE");
  });

  it("supports Paystack and Bachs charges against the same historical invoice during transition", async () => {
    const { token, business, merchant, accountId } =
      await createMerchantFixture("paystack-bachs-transition");

    const invoice = await db.invoice.create({
      data: {
        slug: `inv-hist-${token}`,
        businessId: business.id,
        invoiceNumber: `INV-H-${token.slice(0, 6)}`,
        status: "SENT",
        currency: "NGN",
        clientName: "Chidi Historical",
        clientEmail: "chidi@customer.test",
        subtotal: new Prisma.Decimal("100000.00"),
        total: new Prisma.Decimal("100000.00"),
        amountPaid: new Prisma.Decimal("0.00"),
      },
    });

    // 1. Historical partial payment via Paystack (40,000 NGN = 4,000,000 kobo).
    const paystackResult = await invoicePayments.process({
      reference: `psk_hist_${randomUUID()}`,
      amount: 4_000_000,
      metadata: {
        invoiceId: invoice.id,
        businessId: business.id,
      },
    });
    expect(paystackResult?.invoice.publicId).toBe(invoice.publicId);

    const midInvoice = await db.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
    });
    expect(midInvoice.status).toBe("PARTIALLY_PAID");
    expect(midInvoice.amountPaid.toString()).toBe("40000");

    // 2. Remaining 60,000 NGN settled via Bachs Connect.
    const attempt = await createOpenAttempt({
      merchant,
      kind: "invoice",
      targetId: invoice.id,
      publicId: invoice.publicId,
      gross: "60000.00",
      fee: "900.00",
    });
    const bachsChargeId = `chg_hist_${randomUUID()}`;

    await createSignedEvent({
      accountId,
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: bachsChargeId,
        checkoutId: attempt.checkoutId,
        reference: attempt.id,
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "60000.00",
        occurredAt: new Date().toISOString(),
      },
    });

    await runPaymentBatch(new Date());
    await runPaymentBatch(new Date());

    // Paystack handler must ignore Bachs-prefixed references.
    const ignored = await invoicePayments.process({
      reference: `bachs:sandbox:${bachsChargeId}`,
      amount: 6_000_000,
      metadata: {
        invoiceId: invoice.id,
        businessId: business.id,
      },
    });
    expect(ignored).toBeNull();

    const finalInvoice = await db.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
    });
    expect(finalInvoice.status).toBe("PAID");
    expect(finalInvoice.amountPaid.toString()).toBe("100000");

    const payments = await db.payment.findMany({
      where: { invoiceId: invoice.id },
      orderBy: { createdAt: "asc" },
    });
    expect(payments.map((p) => p.method)).toEqual(["PAYSTACK", "BACHS"]);
    expect(
      await db.receipt.count({ where: { businessId: business.id } }),
    ).toBe(2);
  });

  it("reconciles stale CREATING, UNKNOWN, expired OPEN, and unmatched paid checkout.completed without declaring charges successful", async () => {
    const { merchant, accountId, business } =
      await createMerchantFixture("reconcile-stranded");

    const now = new Date();
    const twentyMinutesAgo = new Date(now.getTime() - 20 * 60 * 1000);

    const staleCreating = await createOpenAttempt({
      merchant,
      kind: "order",
      targetId: `ord_c_${randomUUID()}`,
      publicId: `pub_c_${randomUUID()}`,
      gross: "5000.00",
      state: "CREATING",
      updatedAt: twentyMinutesAgo,
    });
    const staleUnknown = await createOpenAttempt({
      merchant,
      kind: "order",
      targetId: `ord_u_${randomUUID()}`,
      publicId: `pub_u_${randomUUID()}`,
      gross: "6000.00",
      state: "UNKNOWN",
      updatedAt: twentyMinutesAgo,
    });
    const expiredOpen = await createOpenAttempt({
      merchant,
      kind: "order",
      targetId: `ord_e_${randomUUID()}`,
      publicId: `pub_e_${randomUUID()}`,
      gross: "7000.00",
      state: "OPEN",
      expiresAt: new Date(now.getTime() - 5 * 60 * 1000),
      updatedAt: twentyMinutesAgo,
    });
    const unmatchedAttempt = await createOpenAttempt({
      merchant,
      kind: "order",
      targetId: `ord_m_${randomUUID()}`,
      publicId: `pub_m_${randomUUID()}`,
      gross: "8000.00",
      state: "OPEN",
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    });

    const unmatchedEvent = await createSignedEvent({
      accountId,
      eventType: "checkout.completed",
      state: "DONE",
      updatedAt: twentyMinutesAgo,
      facts: {
        kind: "checkout.completed",
        checkoutId: unmatchedAttempt.checkoutId,
        chargeId: null,
        reference: unmatchedAttempt.id,
        status: "COMPLETED",
        paymentStatus: "PAID",
        currency: "NGN",
        amount: "8000.00",
        occurredAt: twentyMinutesAgo.toISOString(),
      },
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const flagged = await reconcile(now);
    const secondRunFlagged = await reconcile(now);
    errorSpy.mockRestore();

    expect(flagged).toBe(4);
    expect(secondRunFlagged).toBe(0);

    // No local timer ever creates a Payment or marks an attempt PAID.
    expect(
      await db.payment.count({ where: { businessId: business.id } }),
    ).toBe(0);

    const attempts = await db.checkoutAttempt.findMany({
      where: {
        id: {
          in: [
            staleCreating.id,
            staleUnknown.id,
            expiredOpen.id,
            unmatchedAttempt.id,
          ],
        },
      },
    });
    expect(attempts.every((a) => a.state === "REVIEW")).toBe(true);

    const refreshedEvent = await db.paymentEvent.findUniqueOrThrow({
      where: { id: unmatchedEvent.id },
    });
    expect(refreshedEvent.state).toBe("REVIEW");
    expect(refreshedEvent.reason).toBe("unmatched_checkout_completed");

    const reviewAlerts = await db.paymentEffect.findMany({
      where: {
        kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
        resourceId: {
          in: [
            staleCreating.id,
            staleUnknown.id,
            expiredOpen.id,
            unmatchedAttempt.id,
          ],
        },
      },
    });
    expect(reviewAlerts).toHaveLength(4);
  });

  it("fulfils an attempt escalated to REVIEW by reconcile() when a delayed or replayed collection.succeeded arrives", async () => {
    const { accountId, option, order, attempt } =
      await seedOrderFixture("reconcile-then-collect");

    const now = new Date();
    const twentyMinutesAgo = new Date(now.getTime() - 20 * 60 * 1000);

    // Expire the OPEN attempt so reconcile() escalates it to REVIEW while keeping openKey non-null.
    await db.checkoutAttempt.update({
      where: { id: attempt.id },
      data: {
        expiresAt: new Date(now.getTime() - 5 * 60 * 1000),
        updatedAt: twentyMinutesAgo,
      },
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const flagged = await reconcile(now);
    errorSpy.mockRestore();
    expect(flagged).toBe(1);

    const afterReconcile = await db.checkoutAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(afterReconcile.state).toBe("REVIEW");
    expect(afterReconcile.openKey).not.toBeNull();
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(0);

    // Delayed or operator-replayed collection.succeeded arrives for the reconciled attempt.
    const replayedEvent = await createSignedEvent({
      accountId,
      eventType: "collection.succeeded",
      facts: {
        kind: "collection.succeeded",
        chargeId: `chg_replayed_${randomUUID()}`,
        checkoutId: attempt.checkoutId,
        reference: attempt.id,
        status: "SUCCEEDED",
        currency: "NGN",
        amount: "10000.00",
        occurredAt: now.toISOString(),
      },
    });

    await runPaymentBatch(new Date());
    await runPaymentBatch(new Date());

    const finalAttempt = await db.checkoutAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(finalAttempt.state).toBe("PAID");
    expect(finalAttempt.openKey).toBeNull();

    const finalEvent = await db.paymentEvent.findUniqueOrThrow({
      where: { id: replayedEvent.id },
    });
    expect(finalEvent.state).toBe("DONE");
    expect(finalEvent.reason).toBeNull();

    const finalOrder = await db.order.findUniqueOrThrow({
      where: { id: order.id },
    });
    expect(finalOrder.status).toBe("NEW");
    expect(finalOrder.receiptId).toBeTruthy();

    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
    expect(
      await db.receipt.count({ where: { businessId: order.businessId } }),
    ).toBe(1);
    expect(
      (await db.productOption.findUniqueOrThrow({ where: { id: option.id } }))
        .stock,
    ).toBe(1);
  });
});
