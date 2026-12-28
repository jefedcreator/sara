/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/db", () => ({
  db: {
    invoice: { findUnique: vi.fn() },
    receipt: { findUnique: vi.fn() },
    merchantAccount: { findUnique: vi.fn() },
    checkoutAttempt: { findFirst: vi.fn() },
  },
}));

import { db } from "@/server/db";

import { getSharedInvoice, getSharedReceipt } from "./documents";

const mockedDb = db as any;

const READY_MERCHANT = {
  state: "ACTIVE",
  enrolled: true,
  card: true,
  transfer: true,
  payouts: true,
  bankReady: true,
};

const INVOICE_ROW = {
  id: "inv_1",
  businessId: "biz_1",
  invoiceNumber: "INV-1012",
  status: "PARTIALLY_PAID",
  clientName: "Ada Okafor",
  currency: "NGN",
  subtotal: 62000,
  taxAmount: 0,
  discount: 0,
  total: 62000,
  amountPaid: 20000,
  sentAt: new Date("2026-10-01T09:00:00.000Z"),
  createdAt: new Date("2026-09-30T09:00:00.000Z"),
  dueAt: new Date("2026-10-12T00:00:00.000Z"),
  notes: null,
  url: "https://cdn.test/INV-1012.pdf",
  business: { name: "Acme Salon" },
  lines: [
    { name: "Knotless braids", description: "", quantity: 1, unitPrice: 53000, total: 53000 },
    { name: "Extensions", description: "Hair extensions, colour 1B", quantity: 3, unitPrice: 3000, total: 9000 },
  ],
};

const RECEIPT_ROW = {
  receiptNumber: "RCP-1007",
  name: "Ada Okafor",
  currency: "NGN",
  subtotal: 15000,
  taxAmount: 0,
  discount: 0,
  total: 15000,
  amountPaid: 15000,
  paymentMethod: "BANK_TRANSFER",
  createdAt: new Date("2026-09-29T10:00:00.000Z"),
  notes: null,
  url: null,
  business: { name: "Acme Salon" },
  lines: [],
};

const selectOf = (mock: any) => mock.mock.calls[0][0].select;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.BACHS_ENV = "sandbox";
  process.env.BACHS_CHECKOUT_MODE = "all";
  process.env.BACHS_API_KEY = "sk_sandbox_test_key";
  process.env.BACHS_WEBHOOK_SECRET = "whsec_test";
  process.env.BACHS_PLATFORM_FEE_BPS = "0";
  mockedDb.merchantAccount.findUnique.mockResolvedValue(READY_MERCHANT);
  mockedDb.checkoutAttempt.findFirst.mockResolvedValue(null);
});

describe("getSharedInvoice", () => {
  it("looks the invoice up by its public id alone", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(INVOICE_ROW);
    const doc = await getSharedInvoice("Xk39fjQ2aB7mN0pR");
    expect(mockedDb.invoice.findUnique.mock.calls[0][0].where).toEqual({
      publicId: "Xk39fjQ2aB7mN0pR",
    });
    expect(doc).toMatchObject({
      kind: "invoice",
      number: "INV-1012",
      businessName: "Acme Salon",
      balance: 42000,
      lines: [
        { description: "Knotless braids", quantity: 1, unitPrice: 53000, total: 53000 },
        { description: "Hair extensions, colour 1B", quantity: 3, unitPrice: 3000, total: 9000 },
      ],
    });
  });

  it("returns null for an unknown id", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(null);
    expect(await getSharedInvoice("nope")).toBeNull();
  });

  it("never reads the customer's contact details", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(null);
    await getSharedInvoice("x");
    const select = selectOf(mockedDb.invoice.findUnique);
    expect(select).not.toHaveProperty("clientEmail");
    expect(select).not.toHaveProperty("clientPhone");
    // Only the business name; no legacy settlement or subaccount fields.
    expect(select.business.select).toEqual({
      name: true,
    });
  });
});

describe("getSharedInvoice payable", () => {
  it("offers the whole remaining balance on a part-paid invoice", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(INVOICE_ROW);
    const doc = await getSharedInvoice("x");
    expect(doc?.payable).toEqual({ amount: 42000, currency: "NGN" });
    expect(JSON.stringify(doc)).not.toContain("ACCT_1");
  });

  it.each([
    ["PAID", 62000],
    ["VOID", 20000],
    ["DRAFT", 0],
  ])("payable is null for a %s invoice", async (status, amountPaid) => {
    mockedDb.invoice.findUnique.mockResolvedValue({
      ...INVOICE_ROW,
      status,
      amountPaid,
    });
    expect((await getSharedInvoice("x"))?.payable).toBeNull();
  });

  it("payable is null when the business can't take payments", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(INVOICE_ROW);
    mockedDb.merchantAccount.findUnique.mockResolvedValue(null);
    expect((await getSharedInvoice("x"))?.payable).toBeNull();
  });

  it.each(["CREATING", "OPEN", "UNKNOWN", "REVIEW"])(
    "disables a second payment when latest attempt is %s",
    async (state) => {
      mockedDb.invoice.findUnique.mockResolvedValue(INVOICE_ROW);
      mockedDb.checkoutAttempt.findFirst.mockResolvedValue({
        state,
        expiresAt: null,
        holdUntil: null,
      });
      const doc = await getSharedInvoice("x");
      expect(doc?.payable).toBeNull();
      expect(doc?.paymentStatus).toBe(state === "REVIEW" ? "review" : "checking");
    },
  );

  it.each(["FAILED", "EXPIRED"])(
    "allows retry when latest attempt is %s and invoice is still payable",
    async (state) => {
      mockedDb.invoice.findUnique.mockResolvedValue(INVOICE_ROW);
      mockedDb.checkoutAttempt.findFirst.mockResolvedValue({
        state,
        expiresAt: null,
        holdUntil: null,
      });
      const doc = await getSharedInvoice("x");
      expect(doc?.payable).toEqual({ amount: 42000, currency: "NGN" });
      expect(doc?.paymentStatus).toBe("retry");
    },
  );

  it("a receipt is never payable", async () => {
    mockedDb.receipt.findUnique.mockResolvedValue(RECEIPT_ROW);
    expect((await getSharedReceipt("x"))?.payable).toBeNull();
  });
});

describe("getSharedReceipt", () => {
  it("looks the receipt up by its public id alone", async () => {
    mockedDb.receipt.findUnique.mockResolvedValue(RECEIPT_ROW);
    const doc = await getSharedReceipt("b7T0qLm2Vn9cZ4wE");
    expect(mockedDb.receipt.findUnique.mock.calls[0][0].where).toEqual({
      publicId: "b7T0qLm2Vn9cZ4wE",
    });
    expect(doc).toMatchObject({
      kind: "receipt",
      number: "RCP-1007",
      paymentMethod: "Bank transfer",
      balance: 0,
    });
  });

  it("renders historical Paystack receipts and verified BACHS receipts with accurate labels", async () => {
    mockedDb.receipt.findUnique.mockResolvedValueOnce({
      ...RECEIPT_ROW,
      paymentMethod: "PAYSTACK",
    });
    expect((await getSharedReceipt("paystack_rcpt"))?.paymentMethod).toBe("Paystack");

    mockedDb.receipt.findUnique.mockResolvedValueOnce({
      ...RECEIPT_ROW,
      paymentMethod: "BACHS",
    });
    expect((await getSharedReceipt("bachs_rcpt"))?.paymentMethod).toBe("Bachs");
  });

  it("returns null for an unknown id and never reads contact details", async () => {
    mockedDb.receipt.findUnique.mockResolvedValue(null);
    expect(await getSharedReceipt("nope")).toBeNull();
    const select = selectOf(mockedDb.receipt.findUnique);
    expect(select).not.toHaveProperty("email");
    expect(select).not.toHaveProperty("phone");
  });
});
