import type { PaymentEffect } from "@prisma/client";
import { emailService, type SendResult } from "@/backend/services/email";
import { googleCalendarService } from "@/backend/services/googleCalendar";
import { formatMoney } from "@/backend/services/messaging/engine/amount";
import {
  ownerNotifier,
  type NotifyDeliveryResult,
} from "@/backend/services/messaging/notify";
import { orderAlertText } from "@/backend/services/order/alerts";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
} from "@/backend/services/payments/collect";
import { finalizeReceipt } from "@/backend/services/receipt/finalize";
import { db } from "@/server/db";
import { publicLink } from "@/server/share";
import { NotFoundException } from "@/utils/exceptions";
import { bookingWhen } from "@/utils/format";
import { PAYMENT_METHOD } from "@/utils/labels";

export class PaymentEffectRetryableError extends Error {
  readonly retryable = true;

  constructor(message: string) {
    super(message);
    this.name = "PaymentEffectRetryableError";
  }
}

export class PaymentEffectReviewError extends Error {
  readonly review = true;
  readonly reason: string;

  constructor(reason: string, message?: string) {
    super(message ?? reason);
    this.name = "PaymentEffectReviewError";
    this.reason = reason;
  }
}

export type PaymentEffectWorkItem = Pick<
  PaymentEffect,
  "id" | "key" | "kind" | "resourceId"
>;

function recipientRoleFromKey(key: string): string {
  const parts = key.split(":");
  return parts[parts.length - 1] ?? "";
}

function assertEmailDelivered(result: SendResult, label: string): void {
  if (result.success) return;

  const message =
    result.error instanceof Error ? result.error.message : String(result.error);
  if (/validation_error|invalid/i.test(message)) {
    throw new PaymentEffectReviewError(
      `email_rejected:${label}`,
      `Email permanently rejected for ${label}`,
    );
  }
  throw new PaymentEffectRetryableError(
    `Email delivery failed for ${label}`,
  );
}

function assertNotifyDelivered(
  result: NotifyDeliveryResult,
  label: string,
): void {
  if (result.attempted === 0 || result.failed === 0) {
    return;
  }
  if (result.uncertain) {
    throw new PaymentEffectReviewError(
      `uncertain_notification:${label}`,
      `Uncertain non-idempotent notification delivery for ${label}`,
    );
  }
  throw new PaymentEffectRetryableError(
    `Owner notification failed for ${label}`,
  );
}

/**
 * Ensures a receipt has a stored PDF URL before document delivery or completion.
 * Reuses an already-persisted URL; otherwise runs `finalizeReceipt` and verifies
 * that a non-empty `url` was actually saved (since `finalizeReceipt` swallows
 * renderer/upload errors for best-effort callers).
 */
async function ensureReceiptPdfReady(receiptId: string): Promise<string> {
  const existing = await db.receipt.findUnique({
    where: { id: receiptId },
    select: { id: true, url: true },
  });
  if (!existing) {
    throw new PaymentEffectReviewError("receipt_not_found");
  }
  if (existing.url?.trim()) {
    return existing.url.trim();
  }

  try {
    await finalizeReceipt(receiptId);
  } catch (error) {
    if (error instanceof NotFoundException) {
      throw new PaymentEffectReviewError("receipt_not_found");
    }
    throw new PaymentEffectRetryableError("Receipt finalization failed");
  }

  const updated = await db.receipt.findUnique({
    where: { id: receiptId },
    select: { id: true, url: true },
  });
  const storedUrl = updated?.url?.trim();
  if (!storedUrl) {
    throw new PaymentEffectRetryableError("Receipt PDF URL was not persisted");
  }
  return storedUrl;
}

function classifyCalendarError(error: unknown): never {
  const status =
    typeof error === "object" &&
    error !== null &&
    "response" in error &&
    typeof (error as { response?: { status?: unknown } }).response?.status ===
      "number"
      ? (error as { response: { status: number } }).response.status
      : undefined;

  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : undefined;

  if (code === "ECONNABORTED" || code === "ETIMEDOUT") {
    throw new PaymentEffectReviewError(
      "calendar_sync_uncertain",
      "Google Calendar createEvent timed out with uncertain outcome",
    );
  }

  if (status !== undefined && status >= 400 && status < 500 && status !== 429 && status !== 408) {
    throw new PaymentEffectReviewError(
      `calendar_sync_rejected_${status}`,
      `Google Calendar rejected request with status ${status}`,
    );
  }

  throw new PaymentEffectRetryableError("Google Calendar sync failed");
}

async function handleBookingCalendar(bookingId: string): Promise<void> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    include: {
      business: {
        select: {
          id: true,
          googleCalendarId: true,
          googleCalendarAccessToken: true,
          googleCalendarRefreshToken: true,
          googleCalendarTokenExpiry: true,
        },
      },
      service: {
        select: {
          name: true,
          bookingMode: true,
        },
      },
    },
  });

  if (!booking) {
    throw new PaymentEffectReviewError("booking_not_found");
  }

  // Reuse stored calendar event ID on replay.
  if (booking.googleEventId?.trim()) {
    return;
  }

  let result;
  try {
    result = await googleCalendarService.createEventStrict(
      booking.business,
      booking,
      booking.service,
    );
  } catch (error) {
    classifyCalendarError(error);
  }

  if (result.status === "created") {
    await db.booking.update({
      where: { id: booking.id },
      data: { googleEventId: result.googleEventId },
    });
  }
}

async function handleBookingConfirmedEmail(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: effect.resourceId },
    include: {
      receipt: { select: { id: true, publicId: true, url: true } },
      booking: {
        include: {
          service: {
            select: {
              name: true,
              duration: true,
              bookingMode: true,
            },
          },
          business: {
            select: {
              name: true,
              email: true,
              address: true,
              city: true,
              state: true,
              currency: true,
            },
          },
          customer: { select: { email: true } },
        },
      },
    },
  });

  if (!payment?.booking) {
    throw new PaymentEffectReviewError("booking_payment_not_found");
  }

  const booking = payment.booking;
  const to =
    booking.clientEmail ?? payment.clientEmail ?? booking.customer?.email;
  if (!to) return;

  if (payment.receipt) {
    await ensureReceiptPdfReady(payment.receipt.id);
  }

  const result = await emailService.sendBookingConfirmationEmail(
    {
      to,
      business: booking.business,
      serviceName: booking.service.name,
      startTime: booking.startTime,
      duration: booking.service.duration,
      amount: Number(payment.amount),
      currency: booking.business.currency,
      receiptUrl: payment.receipt
        ? publicLink("receipt", payment.receipt.publicId)
        : null,
      bookingUrl: publicLink("booking", booking.publicId),
      span: {
        bookingMode: booking.service.bookingMode,
        endTime: booking.endTime,
        units: booking.units,
      },
    },
    { idempotencyKey: effect.key },
  );

  assertEmailDelivered(result, PAYMENT_EFFECT_KIND.BOOKING_CONFIRMED_EMAIL);
}

async function handleBookingOwnerAlert(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: effect.resourceId },
    include: {
      receipt: { select: { id: true, publicId: true } },
      booking: {
        include: {
          service: { select: { name: true, bookingMode: true } },
          business: {
            select: {
              id: true,
              currency: true,
              owner: { select: { email: true } },
            },
          },
          customer: { select: { email: true } },
        },
      },
    },
  });

  if (!payment?.booking) {
    throw new PaymentEffectReviewError("booking_payment_not_found");
  }

  const booking = payment.booking;
  const whenText = bookingWhen({
    bookingMode: booking.service.bookingMode,
    startTime: booking.startTime.toISOString(),
    endTime: booking.endTime.toISOString(),
    units: booking.units,
  });

  // Send idempotent owner email first so a retry after email failure never
  // duplicates a non-idempotent chat notification.
  const ownerEmail = booking.business.owner?.email;
  if (ownerEmail) {
    const emailResult = await emailService.sendNewBookingEmail(
      {
        to: ownerEmail,
        clientName: booking.clientName ?? "A customer",
        clientEmail:
          booking.clientEmail ??
          payment.clientEmail ??
          booking.customer?.email ??
          null,
        clientPhone: booking.clientPhone ?? payment.clientPhone ?? null,
        serviceName: booking.service.name,
        startTime: booking.startTime,
        amount: Number(payment.amount),
        currency: booking.business.currency,
        span: {
          bookingMode: booking.service.bookingMode,
          endTime: booking.endTime,
          units: booking.units,
        },
      },
      { idempotencyKey: `${effect.key}:email` },
    );
    assertEmailDelivered(emailResult, PAYMENT_EFFECT_KIND.BOOKING_OWNER_ALERT);
  }

  const paidLine = `💰 ${booking.clientName ?? "A customer"} paid ${formatMoney(
    Number(payment.amount),
    booking.business.currency,
  )} for ${booking.service.name} (${whenText}).`;
  const receiptUrl = payment.receipt
    ? publicLink("receipt", payment.receipt.publicId)
    : null;
  const text = receiptUrl ? `${paidLine}\nReceipt: ${receiptUrl}` : paidLine;

  const notifyResult = await ownerNotifier.notifyStrict(
    payment.businessId,
    text,
  );
  assertNotifyDelivered(notifyResult, PAYMENT_EFFECT_KIND.BOOKING_OWNER_ALERT);
}

async function handleBookingConflictRefundAlert(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: effect.resourceId },
    include: {
      booking: {
        include: {
          service: {
            select: { name: true, slug: true, bookingMode: true },
          },
          business: {
            select: {
              id: true,
              name: true,
              email: true,
              currency: true,
            },
          },
          customer: { select: { email: true } },
        },
      },
    },
  });

  if (!payment?.booking) {
    throw new PaymentEffectReviewError("booking_payment_not_found");
  }

  const booking = payment.booking;
  const role = recipientRoleFromKey(effect.key);

  if (role === PAYMENT_EFFECT_ROLE.CUSTOMER) {
    const to =
      booking.clientEmail ?? payment.clientEmail ?? booking.customer?.email;
    if (!to) return;

    const emailResult = await emailService.sendBookingCancellationEmail(
      {
        to,
        business: booking.business,
        serviceName: booking.service.name,
        serviceSlug: booking.service.slug,
        startTime: booking.startTime,
        span: {
          bookingMode: booking.service.bookingMode,
          endTime: booking.endTime,
          units: booking.units,
        },
      },
      { idempotencyKey: effect.key },
    );
    assertEmailDelivered(
      emailResult,
      PAYMENT_EFFECT_KIND.BOOKING_CONFLICT_REFUND_ALERT,
    );
    return;
  }

  const whenText = bookingWhen({
    bookingMode: booking.service.bookingMode,
    startTime: booking.startTime.toISOString(),
    endTime: booking.endTime.toISOString(),
    units: booking.units,
  });
  const text = `⚠️ ${booking.clientName ?? "A customer"} paid ${formatMoney(
    Number(payment.amount),
    booking.business.currency,
  )} for ${booking.service.name} (${whenText}), but that time was already booked. The booking is cancelled. Refund it from your payment dashboard.`;

  const notifyResult = await ownerNotifier.notifyStrict(
    payment.businessId,
    text,
  );
  assertNotifyDelivered(
    notifyResult,
    PAYMENT_EFFECT_KIND.BOOKING_CONFLICT_REFUND_ALERT,
  );
}

async function handleOrderPaidAlert(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: effect.resourceId },
    include: {
      order: {
        include: {
          lines: true,
        },
      },
    },
  });

  if (!payment?.order) {
    throw new PaymentEffectReviewError("order_payment_not_found");
  }

  const order = payment.order;
  const text = orderAlertText({
    orderNumber: order.orderNumber ?? order.slug,
    clientName: order.clientName,
    lines: order.lines.map((line) => ({
      name: line.name,
      quantity: line.quantity,
    })),
    total: Number(order.total),
    currency: order.currency,
    fulfilment: order.fulfilment,
    deliveryAddress: order.deliveryAddress,
    oversold: order.oversold,
  });

  const notifyResult = await ownerNotifier.notifyStrict(
    payment.businessId,
    text,
  );
  assertNotifyDelivered(notifyResult, PAYMENT_EFFECT_KIND.ORDER_PAID_ALERT);
}

async function handleOrderPaidEmail(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: effect.resourceId },
    include: {
      receipt: { select: { id: true, publicId: true, url: true } },
      order: {
        include: {
          lines: true,
          business: {
            select: { id: true, name: true, email: true, address: true },
          },
          receipt: { select: { id: true, publicId: true, url: true } },
        },
      },
    },
  });

  if (!payment?.order) {
    throw new PaymentEffectReviewError("order_payment_not_found");
  }

  const order = payment.order;
  const to = order.clientEmail ?? payment.clientEmail;
  if (!to) return;

  const receipt = payment.receipt ?? order.receipt;
  if (receipt && !receipt.url?.trim()) {
    await ensureReceiptPdfReady(receipt.id);
  }

  const result = await emailService.sendOrderEmail(
    {
      kind: "confirmed",
      to,
      business: order.business,
      orderNumber: order.orderNumber ?? order.slug,
      lines: order.lines.map((line) => ({
        name: line.name,
        quantity: line.quantity,
        total: Number(line.total),
      })),
      total: Number(order.total),
      currency: order.currency,
      fulfilment: order.fulfilment,
      deliveryAddress: order.deliveryAddress,
      pickupAddress: order.business.address ?? null,
      receiptUrl: receipt ? publicLink("receipt", receipt.publicId) : null,
      orderUrl: publicLink("order", order.publicId),
    },
    { idempotencyKey: effect.key },
  );

  assertEmailDelivered(result, PAYMENT_EFFECT_KIND.ORDER_PAID_EMAIL);
}

async function handleInvoicePaidAlert(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: effect.resourceId },
    include: {
      invoice: {
        select: {
          id: true,
          invoiceNumber: true,
          clientName: true,
          currency: true,
        },
      },
    },
  });

  if (!payment?.invoice) {
    throw new PaymentEffectReviewError("invoice_payment_not_found");
  }

  const invoice = payment.invoice;
  const text = `💳 ${invoice.invoiceNumber} paid · ${invoice.clientName} · ${formatMoney(
    Number(payment.amount),
    invoice.currency,
  )}`;

  const notifyResult = await ownerNotifier.notifyStrict(
    payment.businessId,
    text,
  );
  assertNotifyDelivered(notifyResult, PAYMENT_EFFECT_KIND.INVOICE_PAID_ALERT);
}

async function handleInvoicePaidEmail(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: effect.resourceId },
    include: {
      receipt: {
        select: {
          id: true,
          publicId: true,
          receiptNumber: true,
          name: true,
          email: true,
          amountPaid: true,
          currency: true,
          paymentMethod: true,
          createdAt: true,
          url: true,
        },
      },
      invoice: {
        include: {
          business: {
            select: { id: true, name: true, email: true },
          },
        },
      },
    },
  });

  if (!payment?.invoice) {
    throw new PaymentEffectReviewError("invoice_payment_not_found");
  }

  if (!payment.receipt) {
    throw new PaymentEffectReviewError("invoice_receipt_not_found");
  }

  const receipt = payment.receipt;
  if (!receipt.email) return;

  if (!receipt.url?.trim()) {
    await ensureReceiptPdfReady(receipt.id);
  }

  const result = await emailService.sendReceiptEmail(
    {
      to: receipt.email,
      business: payment.invoice.business,
      customerName: receipt.name,
      number: receipt.receiptNumber,
      amountPaid: receipt.amountPaid.toString(),
      currency: receipt.currency,
      issuedAt: receipt.createdAt,
      method: receipt.paymentMethod
        ? (PAYMENT_METHOD[receipt.paymentMethod] ?? null)
        : null,
      url: publicLink("receipt", receipt.publicId),
    },
    { idempotencyKey: effect.key },
  );

  assertEmailDelivered(result, PAYMENT_EFFECT_KIND.INVOICE_PAID_EMAIL);
}

function handlePaymentReviewAlert(effect: PaymentEffectWorkItem): void {
  // Structured ops alert without raw webhook payloads, secrets, or hosted URLs.
  console.error(
    "[payments:review]",
    JSON.stringify({
      effectId: effect.id,
      effectKey: effect.key,
      resourceId: effect.resourceId,
    }),
  );
}

/**
 * Executes one claimed `PaymentEffect` by kind, loading the target resource
 * by ID, reusing stored receipt/calendar IDs, verifying PDF persistence before
 * document delivery, and surfacing retryable vs review-escalating failures.
 */
export async function executePaymentEffect(
  effect: PaymentEffectWorkItem,
): Promise<void> {
  switch (effect.kind) {
    case PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT:
      await ensureReceiptPdfReady(effect.resourceId);
      return;
    case PAYMENT_EFFECT_KIND.BOOKING_CALENDAR:
      await handleBookingCalendar(effect.resourceId);
      return;
    case PAYMENT_EFFECT_KIND.BOOKING_CONFIRMED_EMAIL:
      await handleBookingConfirmedEmail(effect);
      return;
    case PAYMENT_EFFECT_KIND.BOOKING_OWNER_ALERT:
      await handleBookingOwnerAlert(effect);
      return;
    case PAYMENT_EFFECT_KIND.BOOKING_CONFLICT_REFUND_ALERT:
      await handleBookingConflictRefundAlert(effect);
      return;
    case PAYMENT_EFFECT_KIND.ORDER_PAID_ALERT:
      await handleOrderPaidAlert(effect);
      return;
    case PAYMENT_EFFECT_KIND.ORDER_PAID_EMAIL:
      await handleOrderPaidEmail(effect);
      return;
    case PAYMENT_EFFECT_KIND.INVOICE_PAID_ALERT:
      await handleInvoicePaidAlert(effect);
      return;
    case PAYMENT_EFFECT_KIND.INVOICE_PAID_EMAIL:
      await handleInvoicePaidEmail(effect);
      return;
    case PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT:
      handlePaymentReviewAlert(effect);
      return;
    default:
      throw new PaymentEffectReviewError(
        "unsupported_effect_kind",
        `Unsupported payment effect kind: ${effect.kind}`,
      );
  }
}
