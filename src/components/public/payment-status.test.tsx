import { Prisma } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { publicBusinessSelect } from "@/backend/selects";
import { paymentFormSchema } from "@/backend/validators/document-form.validator";
import {
  receiptValidatorSchema,
  updateReceiptValidatorSchema,
} from "@/backend/validators/receipt.validator";
import { SharedDocumentPage } from "@/components/documents/shared-document-page";
import { PublicBookingPage } from "@/components/public/booking-page";
import { OrderPage } from "@/components/public/order-page";
import { ServiceProfile } from "@/components/public/service-profile";
import { ReceiptRow } from "@/components/receipts/receipt-row";
import type { ReceiptDto } from "@/types";
import type { PublicBooking } from "@/utils/booking-view";
import type { PublicOrder } from "@/utils/order-page";
import {
  isAttemptRetryable,
  isCheckoutBlocked,
  paymentStatusText,
  resolveBookingPaymentStatus,
  resolveInvoicePaymentStatus,
  resolveOrderPaymentStatus,
  startBoundedRefreshPoll,
} from "@/utils/payment-status";
import type { ServicePage } from "@/utils/service-page";
import type { SharedDocument } from "@/utils/shared-document";

const BASE_BOOKING: PublicBooking = {
  publicId: "bkg_pub_1",
  status: "PENDING",
  startTime: "2026-10-12T14:00:00.000Z",
  endTime: "2026-10-12T18:00:00.000Z",
  units: 1,
  holdExpiresAt: "2026-10-12T13:30:00.000Z",
  amount: 25000,
  currency: "NGN",
  clientName: "Ada Okafor",
  service: { slug: "knotless-braids", name: "Knotless braids", bookingMode: "SLOT" },
  businessName: "Acme Salon",
  businessAddress: "12 Admiralty Way, Lekki",
  receiptPath: null,
  paymentStatus: "checking",
  canBookAgain: true,
};

const BASE_ORDER: PublicOrder = {
  publicId: "ord_pub_1",
  orderNumber: null,
  status: "AWAITING_PAYMENT",
  fulfilment: "DELIVERY",
  statusLabel: "Awaiting payment",
  statusTone: "muted",
  businessName: "Tobi Hair",
  currency: "NGN",
  lines: [{ name: 'Frontal wig — 20"', quantity: 1, unitPrice: 45000, total: 45000 }],
  subtotal: 45000,
  deliveryFee: 3000,
  total: 48000,
  deliveryAddress: "14 Ozumba Mbadiwe, VI",
  pickupAddress: "12 Admiralty Way, Lekki",
  paidAt: null,
  createdAt: "2026-10-21T09:20:00.000Z",
  receiptPath: null,
  paymentStatus: "checking",
};

const BASE_INVOICE: SharedDocument = {
  kind: "invoice",
  number: "INV-1012",
  status: { label: "Unpaid", tone: "muted" },
  voided: false,
  businessName: "Acme Salon",
  customerName: "Ada Okafor",
  currency: "NGN",
  lines: [{ description: "Knotless braids", quantity: 1, unitPrice: 50000, total: 50000 }],
  subtotal: 50000,
  taxAmount: 0,
  discount: 0,
  total: 50000,
  amountPaid: 0,
  balance: 50000,
  issuedAt: "2026-10-01T09:00:00.000Z",
  dueAt: "2026-10-12T00:00:00.000Z",
  paymentMethod: null,
  notes: null,
  pdfUrl: "https://cdn.test/INV-1012.pdf",
  payable: { amount: 50000, currency: "NGN" },
  paymentStatus: null,
};

const BASE_SERVICE: ServicePage = {
  slug: "knotless-braids",
  name: "Knotless braids",
  image: null,
  price: "25000",
  duration: 240,
  bookingMode: "SLOT",
  description: null,
  currency: "NGN",
  checkInTime: null,
  checkOutTime: null,
  minUnits: 1,
  maxUnits: 30,
  businessName: "Acme Salon",
  isPaymentReady: true,
  others: [],
};

afterEach(() => {
  vi.useRealTimers();
});

describe("paymentStatusText", () => {
  it("never treats a redirect as proof", () => {
    expect(paymentStatusText("checking")).toBe("Checking your payment…");
    expect(paymentStatusText("paid")).toBe("Payment received");
    expect(paymentStatusText("retry")).toBe("Payment did not complete. Try again.");
    expect(paymentStatusText("review")).toContain("do not pay again");
  });
});

describe("checkout attempt status resolution", () => {
  it("handles both return orders (return before webhook vs webhook before return)", () => {
    // Customer returns before webhook lands
    expect(
      resolveBookingPaymentStatus({
        bookingStatus: "PENDING",
        holdActive: true,
        attempt: { state: "OPEN" },
      }),
    ).toBe("checking");
    expect(
      resolveOrderPaymentStatus({
        orderStatus: "AWAITING_PAYMENT",
        attempt: { state: "OPEN" },
      }),
    ).toBe("checking");

    // Webhook lands before customer returns
    expect(
      resolveBookingPaymentStatus({
        bookingStatus: "CONFIRMED",
        holdActive: false,
        attempt: { state: "PAID" },
      }),
    ).toBe("paid");
    expect(
      resolveOrderPaymentStatus({
        orderStatus: "NEW",
        attempt: { state: "PAID" },
      }),
    ).toBe("paid");
  });

  it("blocks a second payment for in-flight or ambiguous attempts and allows retry only on proven failure/expiry", () => {
    for (const state of ["CREATING", "OPEN", "UNKNOWN", "REVIEW"]) {
      expect(isCheckoutBlocked({ state })).toBe(true);
      expect(isAttemptRetryable({ state })).toBe(false);
    }
    for (const state of ["FAILED", "EXPIRED"]) {
      expect(isCheckoutBlocked({ state })).toBe(false);
      expect(isAttemptRetryable({ state })).toBe(true);
    }
  });

  it("maps a late resold slot (cancelled booking with REVIEW or PAID attempt) to review", () => {
    expect(
      resolveBookingPaymentStatus({
        bookingStatus: "CANCELLED",
        holdActive: false,
        attempt: { state: "REVIEW" },
      }),
    ).toBe("review");
    expect(
      resolveBookingPaymentStatus({
        bookingStatus: "CANCELLED",
        holdActive: false,
        attempt: { state: "PAID" },
      }),
    ).toBe("review");
  });

  it("distinguishes a fully paid invoice from an individual payment received on a partially paid invoice", () => {
    const partialStatus = resolveInvoicePaymentStatus({
      invoiceStatus: "PARTIALLY_PAID",
      balance: 30000,
      attempt: { state: "PAID" },
    });
    expect(partialStatus).toBe("paid");

    const partialHtml = renderToStaticMarkup(
      <SharedDocumentPage
        doc={{
          ...BASE_INVOICE,
          status: { label: "Partially paid", tone: "accent" },
          amountPaid: 20000,
          balance: 30000,
          payable: { amount: 30000, currency: "NGN" },
          paymentStatus: "paid",
        }}
        publicId="inv_pub_1"
      />,
    );
    expect(partialHtml).toContain("Payment received");
    expect(partialHtml).toContain("still remaining on this invoice");
    expect(partialHtml).not.toContain("paid in full");
    expect(partialHtml).toContain("Pay NGN 30,000");

    const fullHtml = renderToStaticMarkup(
      <SharedDocumentPage
        doc={{
          ...BASE_INVOICE,
          status: { label: "Paid", tone: "accent" },
          amountPaid: 50000,
          balance: 0,
          payable: null,
          paymentStatus: "paid",
        }}
        publicId="inv_pub_1"
      />,
    );
    expect(fullHtml).toContain("Payment received");
    expect(fullHtml).toContain("paid in full");
    expect(fullHtml).not.toContain("Pay NGN");
  });
});

describe("bounded polling (stalled network and unmount)", () => {
  it("stops calling refresh after maxTries and fires onTimeout", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const onTimeout = vi.fn();

    const stop = startBoundedRefreshPoll({
      refresh,
      onTimeout,
      intervalMs: 3000,
      maxTries: 3,
    });

    vi.advanceTimersByTime(9000);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(onTimeout).toHaveBeenCalledTimes(1);

    // Further time does not trigger more refreshes
    vi.advanceTimersByTime(15000);
    expect(refresh).toHaveBeenCalledTimes(3);
    stop();
  });

  it("stops polling immediately on cleanup (unmount / terminal state)", () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const onTimeout = vi.fn();

    const stop = startBoundedRefreshPoll({
      refresh,
      onTimeout,
      intervalMs: 3000,
      maxTries: 10,
    });

    vi.advanceTimersByTime(3000);
    expect(refresh).toHaveBeenCalledTimes(1);
    stop();

    vi.advanceTimersByTime(30000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});

describe("public pages rendering and gating", () => {
  it("renders checking state on booking and order pages without Paystack copy", () => {
    const bookingHtml = renderToStaticMarkup(
      <PublicBookingPage booking={BASE_BOOKING} view="held" />,
    );
    expect(bookingHtml).toContain("Checking your payment…");
    expect(bookingHtml).not.toMatch(/paystack/i);

    const orderHtml = renderToStaticMarkup(<OrderPage order={BASE_ORDER} />);
    expect(orderHtml).toContain("Checking your payment…");
    expect(orderHtml).not.toMatch(/paystack/i);

    const reviewOrderHtml = renderToStaticMarkup(
      <OrderPage order={{ ...BASE_ORDER, paymentStatus: "review" }} />,
    );
    expect(reviewOrderHtml).toContain("do not pay again");
    expect(reviewOrderHtml).toContain('Frontal wig — 20&quot;');

    const retryOrderHtml = renderToStaticMarkup(
      <OrderPage order={{ ...BASE_ORDER, paymentStatus: "retry" }} />,
    );
    expect(retryOrderHtml).toContain("Payment did not complete. Try again.");
    expect(retryOrderHtml).toContain('Frontal wig — 20&quot;');
  });

  it("hides second payment button on invoice when checking or under review (stale tab guard)", () => {
    const checkingHtml = renderToStaticMarkup(
      <SharedDocumentPage
        doc={{ ...BASE_INVOICE, paymentStatus: "checking" }}
        publicId="inv_pub_1"
      />,
    );
    expect(checkingHtml).toContain("Checking your payment…");
    expect(checkingHtml).not.toContain("Pay NGN 50,000");

    const reviewHtml = renderToStaticMarkup(
      <SharedDocumentPage
        doc={{ ...BASE_INVOICE, paymentStatus: "review" }}
        publicId="inv_pub_1"
      />,
    );
    expect(reviewHtml).toContain("do not pay again");
    expect(reviewHtml).not.toContain("Pay NGN 50,000");
  });

  it("gates ServiceProfile when merchant is not payment-ready", () => {
    const disabledHtml = renderToStaticMarkup(
      <ServiceProfile page={{ ...BASE_SERVICE, isPaymentReady: false }} />,
    );
    expect(disabledHtml).toContain("Not available to book online yet");
    expect(disabledHtml).not.toContain("/book/knotless-braids");
  });
});

describe("manual receipts, provider display, and publicBusinessSelect", () => {
  it("restricts manual receipt create and edit paymentMethod to CASH or BANK_TRANSFER", () => {
    for (const method of ["CASH", "BANK_TRANSFER"] as const) {
      expect(
        receiptValidatorSchema.safeParse({
          subtotal: 10000,
          total: 10000,
          amountPaid: 10000,
          paymentMethod: method,
        }).success,
      ).toBe(true);
      expect(
        updateReceiptValidatorSchema.safeParse({ paymentMethod: method }).success,
      ).toBe(true);
    }

    for (const method of ["PAYSTACK", "STRIPE", "BACHS"]) {
      expect(
        receiptValidatorSchema.safeParse({
          subtotal: 10000,
          total: 10000,
          amountPaid: 10000,
          paymentMethod: method,
        }).success,
      ).toBe(false);
      expect(
        updateReceiptValidatorSchema.safeParse({ paymentMethod: method }).success,
      ).toBe(false);
    }
  });

  it("restricts manual invoice payment form inputs to CASH or BANK_TRANSFER", () => {
    const schema = paymentFormSchema(50000);
    for (const method of ["CASH", "BANK_TRANSFER"] as const) {
      expect(
        schema.safeParse({ amount: "20000", paymentMethod: method, withReceipt: true })
          .success,
      ).toBe(true);
    }
    for (const method of ["PAYSTACK", "STRIPE", "BACHS"]) {
      expect(
        schema.safeParse({ amount: "20000", paymentMethod: method, withReceipt: true })
          .success,
      ).toBe(false);
    }
  });

  it("renders historical Paystack receipts as Paystack and verified BACHS receipts as Bachs without Edit", () => {
    const baseReceipt: ReceiptDto = {
      id: "rcp_1",
      slug: "rcp-1",
      publicId: "pub_rcp_1",
      businessId: "biz_1",
      customerId: null,
      paymentId: "pay_1",
      receiptNumber: "RCP-1001",
      name: "Bisi Akande",
      email: "bisi@example.com",
      phone: null,
      currency: "NGN",
      subtotal: new Prisma.Decimal("15000"),
      taxAmount: new Prisma.Decimal("0"),
      discount: new Prisma.Decimal("0"),
      total: new Prisma.Decimal("15000"),
      amountPaid: new Prisma.Decimal("15000"),
      paymentMethod: "PAYSTACK",
      notes: null,
      url: "https://cdn.test/rcp.pdf",
      createdAt: new Date("2026-10-05T00:00:00.000Z"),
      updatedAt: new Date("2026-10-05T00:00:00.000Z"),
      business: {
        id: "biz_1",
        ownerId: "usr_1",
        name: "Sara Salon",
        slug: "sara-salon",
        email: null,
        phone: null,
        address: null,
        city: null,
        state: null,
        country: null,
        logoUrl: null,
        currency: "NGN",
      },
      payment: null,
      lines: [],
    };

    const paystackHtml = renderToStaticMarkup(
      <ReceiptRow receipt={baseReceipt} link="https://app.sara.ng/receipts/pub_rcp_1" onEdit={vi.fn()} />,
    );
    expect(paystackHtml).toContain("Paystack");
    expect(paystackHtml).not.toContain(">Edit<");

    const bachsHtml = renderToStaticMarkup(
      <ReceiptRow
        receipt={{ ...baseReceipt, paymentMethod: "BACHS" }}
        link="https://app.sara.ng/receipts/pub_rcp_1"
        onEdit={vi.fn()}
      />,
    );
    expect(bachsHtml).toContain("Bachs");
    expect(bachsHtml).not.toContain(">Edit<");

    // Payment-linked receipt with unhydrated `payment: null` is also non-editable
    const linkedCashHtml = renderToStaticMarkup(
      <ReceiptRow
        receipt={{ ...baseReceipt, paymentId: "pay_2", payment: null, paymentMethod: "CASH" }}
        link="https://app.sara.ng/receipts/pub_rcp_1"
        onEdit={vi.fn()}
      />,
    );
    expect(linkedCashHtml).not.toContain(">Edit<");
  });

  it("keeps publicBusinessSelect free of all account and credential fields", () => {
    const keys = Object.keys(publicBusinessSelect);
    for (const forbidden of [
      "settlementBank",
      "settlementAccount",
      "settlementAccountName",
      "paystackSubaccountCode",
      "monoAccountId",
      "merchantAccounts",
      "googleCalendarAccessToken",
      "googleCalendarRefreshToken",
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });
});
