/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type CheckoutAttempt, type MerchantAccount } from "@prisma/client";

vi.mock("@/env", () => ({
  env: { NEXT_PUBLIC_APP_URL: "https://app.sara.ng" },
}));

vi.mock("@/server/db", () => {
  const db: any = {
    payment: { findUnique: vi.fn(), create: vi.fn() },
    invoice: { findUnique: vi.fn(), update: vi.fn() },
    merchantAccount: { findUnique: vi.fn() },
    checkoutAttempt: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      createMany: vi.fn(),
    },
  };
  db.$transaction = vi.fn(async (cb: (tx: typeof db) => unknown) => cb(db));
  return { db };
});

vi.mock("@/backend/services/bachs/checkout", () => ({
  openCheckout: vi.fn(),
}));

vi.mock("@/backend/services/receipt", () => ({
  receiptService: { create: vi.fn(), createInTransaction: vi.fn() },
}));

vi.mock("@/backend/services/order", () => ({
  orderService: { createFromInvoice: vi.fn() },
}));

vi.mock("@/backend/services/email/documents", () => ({
  emailReceipt: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/backend/services/messaging/notify", () => ({
  ownerNotifier: { notify: vi.fn().mockResolvedValue(undefined) },
}));

import { openCheckout } from "@/backend/services/bachs/checkout";
import { emailReceipt } from "@/backend/services/email/documents";
import { ownerNotifier } from "@/backend/services/messaging/notify";
import { orderService } from "@/backend/services/order";
import type { SuccessfulPaymentData } from "@/backend/services/paystack";
import { receiptService } from "@/backend/services/receipt";
import { db } from "@/server/db";
import { ConflictException } from "@/utils/exceptions";

import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import { applyInvoice, invoicePayments } from "./payment";

const mockedDb = db as any;
const mockedOpenCheckout = vi.mocked(openCheckout);
const mockedReceipt = receiptService as any;
const mockedOrders = orderService as any;
const mockedEmail = emailReceipt as any;
const mockedNotifier = ownerNotifier as any;

const envKeys = [
  "BACHS_ENV",
  "BACHS_CHECKOUT_MODE",
  "BACHS_API_KEY",
  "BACHS_WEBHOOK_SECRET",
  "BACHS_PLATFORM_FEE_BPS",
] as const;
const savedEnv: Record<string, string | undefined> = {};

const MERCHANT: MerchantAccount = {
  id: "merch_1",
  businessId: "biz_1",
  environment: "sandbox",
  accountId: "acct_bachs_1",
  setupDigest: "setup_1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  enrolled: true,
  card: true,
  transfer: true,
  payouts: true,
  bankReady: true,
  state: "ACTIVE",
  checkedAt: new Date("2026-01-01T00:00:00.000Z"),
  revision: 1,
};

const INVOICE = {
  id: "inv_1",
  publicId: "inv_pub",
  businessId: "biz_1",
  customerId: "cus_1",
  invoiceNumber: "INV-1042",
  status: "PARTIALLY_PAID" as string,
  currency: "NGN",
  clientName: "Tolu Adeyemi",
  clientEmail: "tolu@example.com" as string | null,
  clientPhone: "08035550142",
  total: new Prisma.Decimal("50000.00"),
  amountPaid: new Prisma.Decimal("20000.00"),
  business: {
    id: "biz_1",
    name: "Tobi Hair",
    email: "hello@tobi.test",
  },
};

const paymentFor = (
  patch: Partial<SuccessfulPaymentData> = {},
): SuccessfulPaymentData => ({
  reference: "ref_inv_1",
  amount: 3_000_000,
  metadata: { invoiceId: INVOICE.id, businessId: INVOICE.businessId },
  customer: { email: "tolu@example.com" },
  channel: "card",
  ...patch,
});

let attemptStore: Map<string, CheckoutAttempt>;

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of envKeys) savedEnv[k] = process.env[k];
  process.env.BACHS_ENV = "sandbox";
  process.env.BACHS_CHECKOUT_MODE = "pilot";
  process.env.BACHS_API_KEY = "sk_sandbox_test_key";
  process.env.BACHS_WEBHOOK_SECRET = "whsec_test";
  process.env.BACHS_PLATFORM_FEE_BPS = "150";

  attemptStore = new Map();
  mockedDb.invoice.findUnique.mockResolvedValue(INVOICE);
  mockedDb.invoice.update.mockResolvedValue({});
  mockedDb.merchantAccount.findUnique.mockResolvedValue(MERCHANT);
  mockedDb.checkoutAttempt.findFirst.mockResolvedValue(null);
  mockedDb.checkoutAttempt.findUnique.mockImplementation(async ({ where }: any) => {
    const key = where?.merchantId_requestKey;
    if (!key) return null;
    return attemptStore.get(`${key.merchantId}:${key.requestKey}`) ?? null;
  });
  mockedDb.checkoutAttempt.createMany.mockImplementation(async ({ data }: any) => {
    const row = data[0];
    const mapKey = `${row.merchantId}:${row.requestKey}`;
    if (attemptStore.has(mapKey)) return { count: 0 };
    attemptStore.set(mapKey, {
      id: "att_inv_1",
      checkoutId: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    });
    return { count: 1 };
  });
  mockedDb.payment.findUnique.mockResolvedValue(null);
  mockedDb.payment.create.mockImplementation(async ({ data }: any) => ({
    id: "pay_1",
    ...data,
  }));
  mockedDb.$transaction.mockImplementation(async (cb: (tx: any) => unknown) =>
    cb(mockedDb),
  );
  mockedOpenCheckout.mockResolvedValue({
    paymentUrl: "https://checkout.bachs.io/s/inv_session",
    paymentReference: "att_inv_1",
  });
  mockedReceipt.create.mockResolvedValue({ id: "rcp_1", publicId: "rcp_pub" });
  mockedOrders.createFromInvoice.mockResolvedValue(null);
  mockedEmail.mockResolvedValue(null);
  mockedNotifier.notify.mockResolvedValue(undefined);
});

afterEach(() => {
  for (const k of envKeys) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("invoicePayments.start", () => {
  it("reserves NGN 25,000 less NGN 10,000 as 15000.00 and returns only paymentUrl", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue({
      ...INVOICE,
      total: new Prisma.Decimal("25000.00"),
      amountPaid: new Prisma.Decimal("10000.00"),
    });

    const result = await invoicePayments.start(
      "inv_pub",
      "44444444-4444-4444-8444-444444444444",
    );

    expect(result).toEqual({
      paymentUrl: "https://checkout.bachs.io/s/inv_session",
    });
    expect(Object.keys(result)).toEqual(["paymentUrl"]);
    expect(mockedDb.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
    const reserved = mockedDb.checkoutAttempt.createMany.mock.calls[0][0].data[0];
    expect(reserved.merchantId).toBe("merch_1");
    expect(reserved.accountId).toBe("acct_bachs_1");
    expect(reserved.kind).toBe("invoice");
    expect(reserved.targetId).toBe("inv_1");
    expect(reserved.publicId).toBe("inv_pub");
    expect(reserved.gross.toFixed(2)).toBe("15000.00");
    expect(reserved.fee.toFixed(2)).toBe("225.00");
    expect(reserved.currency).toBe("NGN");
    expect(reserved.requestKey).toBe("44444444-4444-4444-8444-444444444444");
    expect(mockedOpenCheckout).toHaveBeenCalledWith("att_inv_1");
  });

  it.each(["SENT", "PARTIALLY_PAID", "OVERDUE"])(
    "allows a %s invoice",
    async (status) => {
      mockedDb.invoice.findUnique.mockResolvedValue({ ...INVOICE, status });

      const result = await invoicePayments.start("inv_pub");
      expect(result).toEqual({
        paymentUrl: "https://checkout.bachs.io/s/inv_session",
      });
    },
  );

  it.each(["DRAFT", "PAID", "VOID"])("refuses a %s invoice", async (status) => {
    mockedDb.invoice.findUnique.mockResolvedValue({ ...INVOICE, status });

    await expect(invoicePayments.start("inv_pub")).rejects.toThrow(
      "This invoice can't be paid online",
    );
    expect(mockedDb.checkoutAttempt.createMany).not.toHaveBeenCalled();
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("refuses a nonpositive remaining balance", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue({
      ...INVOICE,
      total: new Prisma.Decimal("25000.00"),
      amountPaid: new Prisma.Decimal("25000.00"),
    });

    await expect(invoicePayments.start("inv_pub")).rejects.toThrow(
      "This invoice can't be paid online",
    );
    expect(mockedDb.checkoutAttempt.createMany).not.toHaveBeenCalled();
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("refuses a disabled merchant before writing any attempt", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      ...MERCHANT,
      state: "RESTRICTED",
    });

    await expect(invoicePayments.start("inv_pub")).rejects.toThrow(
      "not set up payment processing",
    );
    expect(mockedDb.checkoutAttempt.createMany).not.toHaveBeenCalled();
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("rechecks pending attempts before allowing another", async () => {
    mockedDb.checkoutAttempt.findFirst.mockResolvedValue({
      id: "att_existing",
      requestKey: "other-key",
    });

    await expect(
      invoicePayments.start(
        "inv_pub",
        "55555555-5555-4555-8555-555555555555",
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(mockedDb.checkoutAttempt.createMany).not.toHaveBeenCalled();
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("is not found for an unknown invoice", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(null);

    await expect(invoicePayments.start("nope")).rejects.toThrow(
      "Invoice not found",
    );
  });
});

describe("invoicePayments.process", () => {
  it("a part payment leaves the invoice PARTIALLY_PAID", async () => {
    // 30,000 paid on top of 20,000 against 50,000 is settled; use a smaller charge.
    const result = await invoicePayments.process(
      paymentFor({ amount: 1_000_000 }),
    );

    expect(result).toEqual({ invoice: { publicId: "inv_pub" } });
    expect(mockedDb.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "biz_1",
        invoiceId: "inv_1",
        customerId: "cus_1",
        amount: 10000,
        method: "PAYSTACK",
        reference: "ref_inv_1",
      }),
    });
    expect(mockedDb.invoice.update).toHaveBeenCalledWith({
      where: { id: "inv_1" },
      data: { amountPaid: 30000, status: "PARTIALLY_PAID" },
    });
    expect(mockedDb.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable",
    });
  });

  it("a full payment marks it PAID with paidAt", async () => {
    await invoicePayments.process(paymentFor());

    expect(mockedDb.invoice.update).toHaveBeenCalledWith({
      where: { id: "inv_1" },
      data: {
        amountPaid: 50000,
        status: "PAID",
        paidAt: expect.any(Date),
      },
    });
  });

  it("ignores a reference it has already recorded", async () => {
    mockedDb.payment.findUnique.mockResolvedValue({
      id: "pay_old",
      invoice: { publicId: "inv_pub" },
    });

    const result = await invoicePayments.process(paymentFor());

    expect(result).toEqual({ invoice: { publicId: "inv_pub" } });
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(mockedDb.invoice.update).not.toHaveBeenCalled();
    expect(mockedOrders.createFromInvoice).not.toHaveBeenCalled();
    expect(mockedReceipt.create).not.toHaveBeenCalled();
    expect(mockedEmail).not.toHaveBeenCalled();
    expect(mockedNotifier.notify).not.toHaveBeenCalled();
  });

  it("lands on the winner when a racing delivery takes the unique reference first", async () => {
    mockedDb.payment.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: "pay_win", invoice: { publicId: "inv_pub" } });
    mockedDb.$transaction.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );

    const result = await invoicePayments.process(paymentFor());

    expect(result).toEqual({ invoice: { publicId: "inv_pub" } });
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(mockedReceipt.create).not.toHaveBeenCalled();
    expect(mockedOrders.createFromInvoice).not.toHaveBeenCalled();
    expect(mockedNotifier.notify).not.toHaveBeenCalled();
  });

  it("records nothing when the business doesn't match", async () => {
    const result = await invoicePayments.process(
      paymentFor({ metadata: { invoiceId: "inv_1", businessId: "biz_other" } }),
    );

    expect(result).toBeNull();
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
  });

  it("records nothing when the metadata has no invoice", async () => {
    const result = await invoicePayments.process(
      paymentFor({ metadata: { businessId: "biz_1" } }),
    );

    expect(result).toBeNull();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
  });

  it("creates the order on the first payment of a product invoice", async () => {
    await invoicePayments.process(paymentFor({ amount: 1_000_000 }));

    expect(mockedOrders.createFromInvoice).toHaveBeenCalledTimes(1);
    // Handed the transaction client (the $transaction mock passes the db mock),
    // so the stock and the order commit or roll back together.
    expect(mockedDb.$transaction).toHaveBeenCalledTimes(2);
    expect(mockedOrders.createFromInvoice).toHaveBeenCalledWith(
      mockedDb,
      "inv_1",
    );
  });

  it("creates the receipt from the payment, copying the invoice lines, and emails it", async () => {
    await invoicePayments.process(paymentFor());

    expect(mockedReceipt.create).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: "biz_1",
        customerId: "cus_1",
        paymentId: "pay_1",
        name: "Tolu Adeyemi",
        email: "tolu@example.com",
        currency: "NGN",
        total: 30000,
        amountPaid: 30000,
        paymentMethod: "PAYSTACK",
      }),
    );
    // No lines passed: receiptService copies the invoice's lines for the payment.
    expect(mockedReceipt.create.mock.calls[0][0]).not.toHaveProperty("lines");
    expect(mockedEmail).toHaveBeenCalledWith(
      { id: "rcp_1", publicId: "rcp_pub" },
      expect.objectContaining({ name: "Tobi Hair" }),
    );
  });

  it("alerts the owner", async () => {
    await invoicePayments.process(paymentFor());

    expect(mockedNotifier.notify).toHaveBeenCalledWith(
      "biz_1",
      "💳 INV-1042 paid · Tolu Adeyemi · NGN 30,000",
    );
  });

  it("keeps the payment when the order, receipt or alert fail", async () => {
    mockedOrders.createFromInvoice.mockRejectedValue(new Error("boom"));
    mockedReceipt.create.mockRejectedValue(new Error("boom"));
    mockedNotifier.notify.mockRejectedValue(new Error("boom"));

    const result = await invoicePayments.process(paymentFor());

    expect(result).toEqual({ invoice: { publicId: "inv_pub" } });
    expect(mockedDb.payment.create).toHaveBeenCalledTimes(1);
  });

  it("ignores bachs: references on the legacy Paystack path", async () => {
    const result = await invoicePayments.process(
      paymentFor({ reference: "bachs:sandbox:chg_inv_1" }),
    );

    expect(result).toBeNull();
    expect(mockedDb.payment.findUnique).not.toHaveBeenCalled();
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
  });
});

describe("applyInvoice", () => {
  const INV_ATTEMPT: CheckoutAttempt = {
    id: "att_inv_1",
    merchantId: "merch_1",
    accountId: "acct_bachs_1",
    environment: "sandbox",
    kind: "invoice",
    targetId: "inv_1",
    publicId: "inv_pub",
    requestKey: "req_inv_1",
    digest: "digest_inv_1",
    gross: new Prisma.Decimal("30000.00"),
    fee: new Prisma.Decimal("450.00"),
    currency: "NGN",
    state: "OPEN",
    checkoutId: "chk_inv_1",
    holdUntil: null,
    expiresAt: new Date(Date.now() + 20 * 60 * 1000),
    openKey: "merch_1:invoice:inv_1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  };

  let tx: any;

  beforeEach(() => {
    mockedReceipt.createInTransaction.mockResolvedValue({
      id: "rcp_inv_1",
      publicId: "rcp_inv_pub",
    });
    tx = {
      merchantAccount: {
        findUnique: vi.fn().mockResolvedValue({
          id: "merch_1",
          businessId: "biz_1",
        }),
      },
      invoice: {
        findUnique: vi.fn().mockResolvedValue(INVOICE),
        update: vi.fn().mockResolvedValue({}),
      },
      payment: {
        create: vi.fn().mockImplementation(async ({ data }: any) => ({
          id: "pay_inv_1",
          ...data,
        })),
      },
      paymentEffect: {
        createMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
    };
  });

  it("increments amountPaid, marks PAID with paidAt, runs createFromInvoice once, creates receipt in tx, and queues effects", async () => {
    const result = await applyInvoice(tx, INV_ATTEMPT, "bachs:sandbox:chg_inv_1");

    expect(result).toBe("PAID");
    expect(tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "biz_1",
        invoiceId: "inv_1",
        customerId: "cus_1",
        amount: new Prisma.Decimal("30000.00"),
        method: "BACHS",
        reference: "bachs:sandbox:chg_inv_1",
      }),
    });
    expect(tx.invoice.update).toHaveBeenCalledWith({
      where: { id: "inv_1" },
      data: {
        amountPaid: new Prisma.Decimal("50000.00"),
        status: "PAID",
        paidAt: expect.any(Date),
      },
    });
    expect(mockedOrders.createFromInvoice).toHaveBeenCalledTimes(1);
    expect(mockedOrders.createFromInvoice).toHaveBeenCalledWith(tx, "inv_1");
    expect(mockedReceipt.createInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        businessId: "biz_1",
        paymentId: "pay_inv_1",
        paymentMethod: "BACHS",
        total: 30000,
        amountPaid: 30000,
      }),
    );
    expect(
      mockedReceipt.createInTransaction.mock.calls[0][1],
    ).not.toHaveProperty("lines");

    const queued = tx.paymentEffect.createMany.mock.calls[0][0].data;
    expect(queued).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_inv_1",
            PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
            PAYMENT_EFFECT_ROLE.SYSTEM,
          ),
          resourceId: "rcp_inv_1",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_inv_1",
            PAYMENT_EFFECT_KIND.INVOICE_PAID_ALERT,
            PAYMENT_EFFECT_ROLE.OWNER,
          ),
          resourceId: "pay_inv_1",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_inv_1",
            PAYMENT_EFFECT_KIND.INVOICE_PAID_EMAIL,
            PAYMENT_EFFECT_ROLE.CUSTOMER,
          ),
          resourceId: "pay_inv_1",
        }),
      ]),
    );
  });

  it("preserves payment evidence and flags REVIEW on VOID invoice without changing invoice or stock", async () => {
    tx.invoice.findUnique.mockResolvedValue({ ...INVOICE, status: "VOID" });

    const result = await applyInvoice(tx, INV_ATTEMPT, "bachs:sandbox:chg_void");

    expect(result).toBe("REVIEW");
    expect(tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invoiceId: "inv_1",
        method: "BACHS",
        reference: "bachs:sandbox:chg_void",
      }),
    });
    expect(tx.invoice.update).not.toHaveBeenCalled();
    expect(mockedOrders.createFromInvoice).not.toHaveBeenCalled();
    expect(mockedReceipt.createInTransaction).not.toHaveBeenCalled();
    expect(tx.paymentEffect.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_inv_1",
            PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
            PAYMENT_EFFECT_ROLE.OPS,
          ),
          resourceId: "pay_inv_1",
        }),
      ],
      skipDuplicates: true,
    });
  });

  it("preserves payment evidence and flags REVIEW when a competing manual payment changed the remaining balance", async () => {
    tx.invoice.findUnique.mockResolvedValue({
      ...INVOICE,
      amountPaid: new Prisma.Decimal("35000.00"),
    });

    const result = await applyInvoice(tx, INV_ATTEMPT, "bachs:sandbox:chg_manual");

    expect(result).toBe("REVIEW");
    expect(tx.payment.create).toHaveBeenCalledTimes(1);
    expect(tx.invoice.update).not.toHaveBeenCalled();
    expect(mockedOrders.createFromInvoice).not.toHaveBeenCalled();
    expect(mockedReceipt.createInTransaction).not.toHaveBeenCalled();
  });

  it("propagates errors if receipt creation fails so the transaction rolls back", async () => {
    mockedReceipt.createInTransaction.mockRejectedValueOnce(
      new Error("receipt boom"),
    );

    await expect(
      applyInvoice(tx, INV_ATTEMPT, "bachs:sandbox:chg_inv_err"),
    ).rejects.toThrow("receipt boom");
    expect(tx.paymentEffect.createMany).not.toHaveBeenCalled();
  });
});
