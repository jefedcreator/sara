import { Prisma, type CheckoutAttempt } from "@prisma/client";
import { blockingBookingsWhere } from "@/backend/services/booking/conflicts";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  queuePaymentEffects,
} from "@/backend/services/payments/collect";
import { receiptService } from "@/backend/services/receipt";

/**
 * Applies a verified Bachs collection to a booking inside the caller's
 * serializable transaction.
 *
 * - Re-reads the booking inside `tx`.
 * - Confirms `PENDING` bookings only; never reconfirms a cancelled or paid
 *   booking (persists payment evidence and flags `REVIEW` instead).
 * - If the hold expired, checks `blockingBookingsWhere` with `excludeId` and
 *   the original time range; a conflict cancels the booking, records payment,
 *   and queues refund + cancellation alerts.
 * - Otherwise confirms the booking, records the `BACHS` payment, issues one
 *   receipt via `receiptService.createInTransaction`, and queues post-commit
 *   effects (receipt finalization, Calendar sync, customer email, owner alert).
 */
export async function applyBooking(
  tx: Prisma.TransactionClient,
  attempt: CheckoutAttempt,
  reference: string,
): Promise<"PAID" | "REVIEW"> {
  const [merchant, booking] = await Promise.all([
    tx.merchantAccount.findUnique({
      where: { id: attempt.merchantId },
      select: { id: true, businessId: true },
    }),
    tx.booking.findUnique({
      where: { id: attempt.targetId },
      include: {
        service: {
          select: {
            id: true,
            name: true,
            slug: true,
            duration: true,
            price: true,
            bookingMode: true,
          },
        },
        business: {
          select: {
            id: true,
            currency: true,
          },
        },
      },
    }),
  ]);

  if (!merchant || !booking || booking.businessId !== merchant.businessId) {
    await queuePaymentEffects(tx, [
      {
        subjectId: attempt.id,
        kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
        recipientRole: PAYMENT_EFFECT_ROLE.OPS,
        resourceId: attempt.id,
      },
    ]);
    return "REVIEW";
  }

  const bookingCurrency = booking.business.currency.trim().toUpperCase();
  const bookingAmount = new Prisma.Decimal(booking.amount);
  const amountMatches =
    bookingCurrency === "NGN" && bookingAmount.eq(attempt.gross);

  const paymentData: Prisma.PaymentUncheckedCreateInput = {
    businessId: booking.businessId,
    bookingId: booking.id,
    customerId: booking.customerId ?? null,
    amount: attempt.gross,
    method: "BACHS",
    reference,
    clientName: booking.clientName,
    clientEmail: booking.clientEmail ?? null,
    clientPhone: booking.clientPhone ?? null,
  };

  // Never reconfirm a cancelled, confirmed, or completed booking, and never
  // confirm if the saved booking currency or amount diverged.
  if (booking.status !== "PENDING" || !amountMatches) {
    const payment = await tx.payment.create({ data: paymentData });
    await queuePaymentEffects(tx, [
      {
        subjectId: payment.id,
        kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
        recipientRole: PAYMENT_EFFECT_ROLE.OPS,
        resourceId: payment.id,
      },
    ]);
    return "REVIEW";
  }

  const now = new Date();
  let hasConflict = false;
  if (booking.holdExpiresAt && booking.holdExpiresAt <= now) {
    const taken = await tx.booking.findFirst({
      where: blockingBookingsWhere(
        {
          id: booking.serviceId,
          businessId: booking.businessId,
          bookingMode: booking.service.bookingMode,
        },
        { start: booking.startTime, end: booking.endTime },
        { now, excludeId: booking.id },
      ),
      select: { id: true },
    });
    hasConflict = Boolean(taken);
  }

  if (hasConflict) {
    await tx.booking.update({
      where: { id: booking.id },
      data: { status: "CANCELLED" },
    });
    const payment = await tx.payment.create({ data: paymentData });
    await queuePaymentEffects(tx, [
      {
        subjectId: payment.id,
        kind: PAYMENT_EFFECT_KIND.BOOKING_CONFLICT_REFUND_ALERT,
        recipientRole: PAYMENT_EFFECT_ROLE.OWNER,
        resourceId: payment.id,
      },
      {
        subjectId: payment.id,
        kind: PAYMENT_EFFECT_KIND.BOOKING_CONFLICT_REFUND_ALERT,
        recipientRole: PAYMENT_EFFECT_ROLE.CUSTOMER,
        resourceId: payment.id,
      },
    ]);
    return "PAID";
  }

  await tx.booking.update({
    where: { id: booking.id },
    data: { status: "CONFIRMED" },
  });

  const payment = await tx.payment.create({ data: paymentData });

  const units = booking.units > 0 ? booking.units : 1;
  const grossNumber = Number(attempt.gross);
  const unitPrice = Number(
    attempt.gross.div(units).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
  );

  const receipt = await receiptService.createInTransaction(tx, {
    businessId: booking.businessId,
    customerId: booking.customerId ?? null,
    paymentId: payment.id,
    name: booking.clientName,
    email: booking.clientEmail ?? null,
    phone: booking.clientPhone ?? null,
    currency: booking.business.currency,
    subtotal: grossNumber,
    taxAmount: 0,
    discount: 0,
    total: grossNumber,
    amountPaid: grossNumber,
    paymentMethod: "BACHS",
    lines: [
      {
        serviceId: booking.serviceId,
        description: booking.service.name,
        quantity: units,
        unitPrice,
        total: grossNumber,
      },
    ],
  });

  await queuePaymentEffects(tx, [
    {
      subjectId: payment.id,
      kind: PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
      recipientRole: PAYMENT_EFFECT_ROLE.SYSTEM,
      resourceId: receipt.id,
    },
    {
      subjectId: payment.id,
      kind: PAYMENT_EFFECT_KIND.BOOKING_CALENDAR,
      recipientRole: PAYMENT_EFFECT_ROLE.OWNER,
      resourceId: booking.id,
    },
    {
      subjectId: payment.id,
      kind: PAYMENT_EFFECT_KIND.BOOKING_CONFIRMED_EMAIL,
      recipientRole: PAYMENT_EFFECT_ROLE.CUSTOMER,
      resourceId: payment.id,
    },
    {
      subjectId: payment.id,
      kind: PAYMENT_EFFECT_KIND.BOOKING_OWNER_ALERT,
      recipientRole: PAYMENT_EFFECT_ROLE.OWNER,
      resourceId: payment.id,
    },
  ]);

  return "PAID";
}
