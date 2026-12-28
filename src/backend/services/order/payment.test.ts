import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/db", () => {
  const db: any = {
    payment: { findUnique: vi.fn(), create: vi.fn() },
    order: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    productOption: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  };
  db.$transaction = vi.fn(async (cb: (tx: typeof db) => unknown) => cb(db));
  return { db };
});

vi.mock("@/backend/services/paystack", () => ({
  paystackService: { initializeTransaction: vi.fn() },
}));

vi.mock("@/backend/services/email", () => ({
  emailService: {
    sendOrderEmail: vi.fn().mockResolvedValue({ success: true }),
  },
}));

vi.mock("@/backend/services/receipt", () => ({
  receiptService: { create: vi.fn(), createInTransaction: vi.fn() },
}));

vi.mock("@/backend/services/messaging/notify", () => ({
  ownerNotifier: { notify: vi.fn().mockResolvedValue(undefined) },
}));

import { mockShelf } from "@/backend/test-utils/shelf";
import { emailService } from "@/backend/services/email";
import { ownerNotifier } from "@/backend/services/messaging/notify";
import type { SuccessfulPaymentData } from "@/backend/services/paystack";
import { receiptService } from "@/backend/services/receipt";
import { db } from "@/server/db";

import { Prisma, type CheckoutAttempt } from "@prisma/client";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import { applyOrder, processOrderPayment } from "./payment";

const mockedDb = db as any;
const mockedEmail = emailService as any;
const mockedReceipt = receiptService as any;
const mockedNotifier = ownerNotifier as any;

const ORDER = {
  id: "ord_1",
  publicId: "ord_pub",
  slug: "tobi-hair-abc",
  businessId: "biz_1",
  customerId: "cus_1",
  orderNumber: null,
  status: "AWAITING_PAYMENT",
  source: "ONLINE",
  fulfilment: "DELIVERY" as const,
  deliveryAddress: "12 Admiralty Way",
  deliveryFee: 3000,
  subtotal: 90000,
  total: 93000,
  currency: "NGN",
  holdExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
  oversold: false,
  invoiceId: null,
  receiptId: null,
  clientName: "Tolu Adeyemi",
  clientPhone: "08035550142",
  clientEmail: "tolu@example.com" as string | null,
  notes: null,
  paidAt: null,
  readyAt: null,
  completedAt: null,
  cancelledAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  lines: [
    {
      id: "line_1",
      orderId: "ord_1",
      productOptionId: "opt_1" as string | null,
      name: 'Frontal wig — 20"',
      quantity: 2,
      unitPrice: 45000,
      total: 90000,
    },
  ],
  business: {
    id: "biz_1",
    name: "Tobi Hair",
    email: "hello@tobi.test",
    address: "1 Allen Avenue",
    currency: "NGN",
  },
};

const paymentFor = (
  patch: Partial<SuccessfulPaymentData> = {},
): SuccessfulPaymentData => ({
  reference: "ref_123",
  amount: 9_300_000,
  metadata: { orderId: ORDER.id, businessId: ORDER.businessId },
  customer: {
    email: "tolu@example.com",
    first_name: "Tolu",
    last_name: "Adeyemi",
  },
  channel: "card",
  ...patch,
});

let shelf: ReturnType<typeof mockShelf>;

beforeEach(() => {
  vi.clearAllMocks();
  mockedDb.payment.findUnique.mockResolvedValue(null);
  mockedDb.payment.create.mockImplementation(async ({ data }: any) => ({
    id: "pay_1",
    ...data,
  }));
  mockedDb.order.findFirst.mockResolvedValue(null);
  mockedDb.order.findUnique.mockResolvedValue(ORDER);
  mockedDb.order.update.mockImplementation(async ({ data }: any) => ({
    ...ORDER,
    ...data,
  }));
  shelf = mockShelf(mockedDb.productOption, [
    { id: "opt_1", stock: 10, product: { tracksStock: true } },
  ]);
  // The order is still waiting for payment, so the claim succeeds.
  mockedDb.order.updateMany.mockResolvedValue({ count: 1 });
  mockedDb.$transaction.mockImplementation(async (cb: (tx: any) => unknown) =>
    cb(mockedDb),
  );

  mockedReceipt.create.mockResolvedValue({
    id: "rcp_1",
    publicId: "rcp_pub",
  });
  mockedEmail.sendOrderEmail.mockResolvedValue({ success: true });
  mockedNotifier.notify.mockResolvedValue(undefined);
});

describe("processOrderPayment", () => {
  it("marks the order NEW, numbers it, records the payment and takes the stock", async () => {
    const result = await processOrderPayment(paymentFor());

    expect(result).toEqual({ order: { publicId: "ord_pub" } });

    expect(mockedDb.order.updateMany).toHaveBeenCalledWith({
      where: { id: "ord_1", status: "AWAITING_PAYMENT" },
      data: { status: "NEW", paidAt: expect.any(Date) },
    });
    expect(mockedDb.order.update).toHaveBeenCalledWith({
      where: { id: "ord_1" },
      data: { orderNumber: "ORD-1001", oversold: false },
    });

    expect(mockedDb.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "biz_1",
        orderId: "ord_1",
        customerId: "cus_1",
        amount: 93000,
        method: "PAYSTACK",
        reference: "ref_123",
        clientName: "Tolu Adeyemi",
        clientEmail: "tolu@example.com",
        clientPhone: "08035550142",
      }),
    });

    expect(shelf.stockOf("opt_1")).toBe(8);

    expect(mockedDb.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("sets oversold when a late payment finds the stock gone, and never goes below zero", async () => {
    shelf = mockShelf(mockedDb.productOption, [
      { id: "opt_1", stock: 1, product: { tracksStock: true } },
    ]);

    const result = await processOrderPayment(paymentFor());

    expect(result).toEqual({ order: { publicId: "ord_pub" } });
    expect(mockedDb.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ oversold: true }),
      }),
    );
    expect(shelf.stockOf("opt_1")).toBe(0);
    expect(mockedNotifier.notify).toHaveBeenCalledWith(
      "biz_1",
      expect.stringContaining(
        "Paid after it sold out. Restock or refund the customer.",
      ),
    );
  });

  it("does nothing the second time a reference arrives", async () => {
    mockedDb.payment.findUnique.mockResolvedValue({
      id: "pay_old",
      order: { publicId: "ord_pub" },
    });

    const result = await processOrderPayment(paymentFor());

    expect(result).toEqual({ order: { publicId: "ord_pub" } });
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
    expect(mockedDb.order.update).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(shelf.stockOf("opt_1")).toBe(10);
    expect(mockedReceipt.create).not.toHaveBeenCalled();
    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
  });

  it("records a second charge for a paid order without taking stock again or renumbering", async () => {
    // A different reference: the customer paid twice for the same order.
    mockedDb.order.updateMany.mockResolvedValue({ count: 0 });
    mockedDb.order.findUniqueOrThrow.mockResolvedValue({
      orderNumber: "ORD-1022",
      slug: "tobi-hair-abc",
    });

    const result = await processOrderPayment(paymentFor({ reference: "ref_second" }));

    expect(result).toEqual({ order: { publicId: "ord_pub" } });
    expect(mockedDb.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orderId: "ord_1", reference: "ref_second", amount: 93000 }),
    });
    expect(shelf.stockOf("opt_1")).toBe(10);
    expect(mockedDb.order.update).not.toHaveBeenCalled();
    expect(mockedReceipt.create).not.toHaveBeenCalled();
    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
    expect(mockedNotifier.notify).toHaveBeenCalledWith(
      "biz_1",
      "💳 A second payment of NGN 93,000 came in for ORD-1022 (Tolu Adeyemi). Refund the customer if they paid twice by mistake.",
    );
  });

  it("records nothing when the amount doesn't match", async () => {
    const result = await processOrderPayment(paymentFor({ amount: 9_000_000 }));

    expect(result).toBeNull();
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(mockedDb.order.update).not.toHaveBeenCalled();
    expect(shelf.stockOf("opt_1")).toBe(10);
    expect(mockedReceipt.create).not.toHaveBeenCalled();
    expect(mockedNotifier.notify).not.toHaveBeenCalled();
  });

  it("records nothing when the business doesn't match", async () => {
    const result = await processOrderPayment(
      paymentFor({
        metadata: { orderId: ORDER.id, businessId: "biz_other" },
      }),
    );

    expect(result).toBeNull();
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
  });

  it("finds the order by its slug when the metadata has no orderId", async () => {
    mockedDb.order.findUnique
      .mockResolvedValueOnce({ id: "ord_1" })
      .mockResolvedValueOnce(ORDER);

    const result = await processOrderPayment(
      paymentFor({ metadata: { orderSlug: ORDER.slug, businessId: "biz_1" } }),
    );

    expect(result).toEqual({ order: { publicId: "ord_pub" } });
    expect(mockedDb.order.findUnique).toHaveBeenCalledWith({
      where: { slug: ORDER.slug },
      select: { id: true },
    });
  });

  it("creates the receipt with the product lines and a Delivery line", async () => {
    await processOrderPayment(paymentFor());

    expect(mockedReceipt.create).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: "biz_1",
        customerId: "cus_1",
        paymentId: "pay_1",
        paymentMethod: "PAYSTACK",
        currency: "NGN",
        subtotal: 90000,
        total: 93000,
        amountPaid: 93000,
        lines: [
          {
            productOptionId: "opt_1",
            name: 'Frontal wig — 20"',
            quantity: 2,
            unitPrice: 45000,
            total: 90000,
          },
          { name: "Delivery", quantity: 1, unitPrice: 3000, total: 3000 },
        ],
      }),
    );

    expect(mockedDb.order.update).toHaveBeenCalledWith({
      where: { id: "ord_1" },
      data: { receiptId: "rcp_1" },
    });
  });

  it("emails the customer the confirmed order with receipt and order links", async () => {
    await processOrderPayment(paymentFor());

    expect(mockedEmail.sendOrderEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "confirmed",
        to: "tolu@example.com",
        orderNumber: "ORD-1001",
        total: 93000,
        currency: "NGN",
        fulfilment: "DELIVERY",
        deliveryAddress: "12 Admiralty Way",
        lines: [{ name: 'Frontal wig — 20"', quantity: 2, total: 90000 }],
        receiptUrl: expect.stringMatching(/\/receipts\/rcp_pub$/),
        orderUrl: expect.stringMatching(/\/orders\/ord_pub$/),
      }),
    );
  });

  it("does not email when the customer gave no email at checkout", async () => {
    mockedDb.order.findUnique.mockResolvedValue({
      ...ORDER,
      clientEmail: null,
    });

    await processOrderPayment(paymentFor());

    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
  });

  it("ignores bachs: references on the legacy Paystack path", async () => {
    const result = await processOrderPayment(
      paymentFor({ reference: "bachs:sandbox:chg_1" }),
    );

    expect(result).toBeNull();
    expect(mockedDb.payment.findUnique).not.toHaveBeenCalled();
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
  });
});

describe("applyOrder", () => {
  const ORDER_ATTEMPT: CheckoutAttempt = {
    id: "att_ord_1",
    merchantId: "merch_1",
    accountId: "acct_bachs_1",
    environment: "sandbox",
    kind: "order",
    targetId: "ord_1",
    publicId: "ord_pub",
    requestKey: "req_ord_1",
    digest: "digest_ord_1",
    gross: new Prisma.Decimal("93000.00"),
    fee: new Prisma.Decimal("1395.00"),
    currency: "NGN",
    state: "OPEN",
    checkoutId: "chk_ord_1",
    holdUntil: new Date(Date.now() + 10 * 60 * 1000),
    expiresAt: new Date(Date.now() + 20 * 60 * 1000),
    openKey: "merch_1:order:ord_1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };

  let tx: any;

  beforeEach(() => {
    mockedReceipt.createInTransaction.mockResolvedValue({
      id: "rcp_ord_1",
      publicId: "rcp_pub_1",
    });
    tx = {
      merchantAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: "merch_1",
          businessId: "biz_1",
        }),
      },
      order: {
        findUnique: vi.fn().mockResolvedValue({
          ...ORDER,
          deliveryFee: new Prisma.Decimal("3000.00"),
          subtotal: new Prisma.Decimal("90000.00"),
          total: new Prisma.Decimal("93000.00"),
        }),
        findFirst: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({ ...ORDER, status: "NEW" }),
      },
      productOption: {
        findMany: vi.fn(),
        updateMany: vi.fn(),
        update: vi.fn(),
      },
      payment: {
        create: vi.fn().mockImplementation(async ({ data }: any) => ({
          id: "pay_ord_1",
          ...data,
        })),
      },
      paymentEffect: {
        createMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
    };
    shelf = mockShelf(tx.productOption, [
      { id: "opt_1", stock: 10, product: { tracksStock: true } },
    ]);
  });

  it("claims AWAITING_PAYMENT, takes stock, numbers the order, creates receipt with delivery line, links order.receiptId, and queues effects", async () => {
    const result = await applyOrder(tx, ORDER_ATTEMPT, "bachs:sandbox:chg_ord_1");

    expect(result).toBe("PAID");
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: "ord_1", status: "AWAITING_PAYMENT" },
      data: { status: "NEW", paidAt: expect.any(Date) },
    });
    expect(shelf.stockOf("opt_1")).toBe(8);
    expect(tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "biz_1",
        orderId: "ord_1",
        customerId: "cus_1",
        amount: new Prisma.Decimal("93000.00"),
        method: "BACHS",
        reference: "bachs:sandbox:chg_ord_1",
      }),
    });
    expect(mockedReceipt.createInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        businessId: "biz_1",
        paymentId: "pay_ord_1",
        paymentMethod: "BACHS",
        subtotal: 90000,
        total: 93000,
        amountPaid: 93000,
        lines: [
          {
            productOptionId: "opt_1",
            name: 'Frontal wig — 20"',
            quantity: 2,
            unitPrice: 45000,
            total: 90000,
          },
          { name: "Delivery", quantity: 1, unitPrice: 3000, total: 3000 },
        ],
      }),
    );
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: "ord_1" },
      data: {
        orderNumber: "ORD-1001",
        oversold: false,
        receiptId: "rcp_ord_1",
      },
    });
    const queued = tx.paymentEffect.createMany.mock.calls[0][0].data;
    expect(queued).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_ord_1",
            PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
            PAYMENT_EFFECT_ROLE.SYSTEM,
          ),
          resourceId: "rcp_ord_1",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_ord_1",
            PAYMENT_EFFECT_KIND.ORDER_PAID_ALERT,
            PAYMENT_EFFECT_ROLE.OWNER,
          ),
          resourceId: "pay_ord_1",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_ord_1",
            PAYMENT_EFFECT_KIND.ORDER_PAID_EMAIL,
            PAYMENT_EFFECT_ROLE.CUSTOMER,
          ),
          resourceId: "pay_ord_1",
        }),
      ]),
    );
  });

  it("marks oversold when stock is short after hold expiry", async () => {
    shelf = mockShelf(tx.productOption, [
      { id: "opt_1", stock: 1, product: { tracksStock: true } },
    ]);

    const result = await applyOrder(tx, ORDER_ATTEMPT, "bachs:sandbox:chg_ord_late");

    expect(result).toBe("PAID");
    expect(shelf.stockOf("opt_1")).toBe(0);
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: "ord_1" },
      data: expect.objectContaining({ oversold: true, receiptId: "rcp_ord_1" }),
    });
  });

  it("does not decrement stock again on a distinct duplicate charge and flags REVIEW", async () => {
    tx.order.updateMany.mockResolvedValue({ count: 0 });

    const result = await applyOrder(tx, ORDER_ATTEMPT, "bachs:sandbox:chg_ord_dup");

    expect(result).toBe("REVIEW");
    expect(shelf.stockOf("opt_1")).toBe(10);
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(mockedReceipt.createInTransaction).not.toHaveBeenCalled();
    expect(tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: "ord_1",
        method: "BACHS",
        reference: "bachs:sandbox:chg_ord_dup",
      }),
    });
    expect(tx.paymentEffect.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_ord_1",
            PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
            PAYMENT_EFFECT_ROLE.OPS,
          ),
          resourceId: "pay_ord_1",
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("propagates errors if receipt creation fails so the transaction rolls back", async () => {
    mockedReceipt.createInTransaction.mockRejectedValueOnce(
      new Error("receipt boom"),
    );

    await expect(
      applyOrder(tx, ORDER_ATTEMPT, "bachs:sandbox:chg_ord_err"),
    ).rejects.toThrow("receipt boom");
    expect(tx.order.update).not.toHaveBeenCalled();
  });
});
