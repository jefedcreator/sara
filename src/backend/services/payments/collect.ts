import { Prisma, type CheckoutAttempt, type Payment } from "@prisma/client";
import { withSerializable } from "@/backend/services/assistant/transaction";
import {
  paymentEventFactsSchema,
  type PaymentEventFacts,
} from "@/backend/services/bachs/events";
import { applyBooking } from "@/backend/services/booking/payment";
import { applyInvoice } from "@/backend/services/invoice/payment";
import { applyOrder } from "@/backend/services/order/payment";
import { db } from "@/server/db";

export const PAYMENT_EFFECT_STATE = {
  PENDING: "PENDING",
  RUNNING: "RUNNING",
  DONE: "DONE",
  FAILED: "FAILED",
} as const;

export type PaymentEffectState =
  (typeof PAYMENT_EFFECT_STATE)[keyof typeof PAYMENT_EFFECT_STATE];

export const PAYMENT_EFFECT_KIND = {
  FINALIZE_RECEIPT: "finalize_receipt",
  BOOKING_CALENDAR: "booking_calendar",
  BOOKING_CONFIRMED_EMAIL: "booking_confirmed_email",
  BOOKING_OWNER_ALERT: "booking_owner_alert",
  BOOKING_CONFLICT_REFUND_ALERT: "booking_conflict_refund_alert",
  ORDER_PAID_ALERT: "order_paid_alert",
  ORDER_PAID_EMAIL: "order_paid_email",
  INVOICE_PAID_ALERT: "invoice_paid_alert",
  INVOICE_PAID_EMAIL: "invoice_paid_email",
  PAYMENT_REVIEW_ALERT: "payment_review_alert",
} as const;

export type PaymentEffectKind =
  (typeof PAYMENT_EFFECT_KIND)[keyof typeof PAYMENT_EFFECT_KIND];

export const PAYMENT_EFFECT_ROLE = {
  SYSTEM: "system",
  OWNER: "owner",
  CUSTOMER: "customer",
  OPS: "ops",
} as const;

export type PaymentEffectRole =
  (typeof PAYMENT_EFFECT_ROLE)[keyof typeof PAYMENT_EFFECT_ROLE];

export interface PaymentEffectDraft {
  subjectId: string;
  kind: PaymentEffectKind;
  recipientRole: PaymentEffectRole;
  resourceId: string;
}

export function paymentEffectKey(
  subjectId: string,
  kind: PaymentEffectKind,
  recipientRole: PaymentEffectRole,
): string {
  return `${subjectId}:${kind}:${recipientRole}`;
}

export async function queuePaymentEffects(
  tx: Prisma.TransactionClient,
  effects: PaymentEffectDraft[],
): Promise<void> {
  if (effects.length === 0) return;
  await tx.paymentEffect.createMany({
    data: effects.map((effect) => ({
      key: paymentEffectKey(
        effect.subjectId,
        effect.kind,
        effect.recipientRole,
      ),
      kind: effect.kind,
      resourceId: effect.resourceId,
      state: PAYMENT_EFFECT_STATE.PENDING,
    })),
    skipDuplicates: true,
  });
}

export class PaymentEventRetryableError extends Error {
  readonly retryable = true;

  constructor(message: string) {
    super(message);
    this.name = "PaymentEventRetryableError";
  }
}

export function matchesGross(
  gross: Prisma.Decimal,
  amount: string,
  currency: string,
): boolean {
  return (
    currency === "NGN" &&
    /^\d+(?:\.\d{1,2})?$/.test(amount) &&
    gross.gt(0) &&
    gross.eq(amount)
  );
}

export function bachsPaymentReference(
  environment: string,
  chargeId: string,
): string {
  return `bachs:${environment}:${chargeId}`;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  ) {
    return true;
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

type AttemptWithMerchant = CheckoutAttempt & {
  merchant: {
    id: string;
    businessId: string;
    accountId: string | null;
    environment: string;
  };
};

function paymentMatchesAttemptTarget(
  payment: Pick<
    Payment,
    "businessId" | "bookingId" | "orderId" | "invoiceId"
  >,
  attempt: AttemptWithMerchant,
): boolean {
  if (payment.businessId !== attempt.merchant.businessId) return false;
  if (attempt.kind === "booking") {
    return payment.bookingId === attempt.targetId;
  }
  if (attempt.kind === "order") {
    return payment.orderId === attempt.targetId;
  }
  if (attempt.kind === "invoice") {
    return payment.invoiceId === attempt.targetId;
  }
  return false;
}

async function markEventDone(
  tx: Prisma.TransactionClient,
  eventId: string,
): Promise<void> {
  await tx.paymentEvent.update({
    where: { id: eventId },
    data: {
      state: "DONE",
      reason: null,
      leaseToken: null,
      leaseUntil: null,
    },
  });
}

async function quarantineEvent(
  tx: Prisma.TransactionClient,
  eventId: string,
  reason: string,
  alertSubjectId: string = eventId,
  alertResourceId: string = eventId,
): Promise<void> {
  await tx.paymentEvent.update({
    where: { id: eventId },
    data: {
      state: "REVIEW",
      reason,
      leaseToken: null,
      leaseUntil: null,
    },
  });
  await queuePaymentEffects(tx, [
    {
      subjectId: alertSubjectId,
      kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
      recipientRole: PAYMENT_EFFECT_ROLE.OPS,
      resourceId: alertResourceId,
    },
  ]);
}

async function loadLocalCustomerSnapshot(
  tx: Prisma.TransactionClient,
  attempt: AttemptWithMerchant,
): Promise<{
  customerId: string | null;
  clientName: string | null;
  clientEmail: string | null;
  clientPhone: string | null;
} | null> {
  if (attempt.kind === "booking") {
    const booking = await tx.booking.findUnique({
      where: { id: attempt.targetId },
      select: {
        businessId: true,
        customerId: true,
        clientName: true,
        clientEmail: true,
        clientPhone: true,
      },
    });
    if (!booking || booking.businessId !== attempt.merchant.businessId) {
      return null;
    }
    return {
      customerId: booking.customerId ?? null,
      clientName: booking.clientName,
      clientEmail: booking.clientEmail ?? null,
      clientPhone: booking.clientPhone ?? null,
    };
  }

  if (attempt.kind === "order") {
    const order = await tx.order.findUnique({
      where: { id: attempt.targetId },
      select: {
        businessId: true,
        customerId: true,
        clientName: true,
        clientEmail: true,
        clientPhone: true,
      },
    });
    if (!order || order.businessId !== attempt.merchant.businessId) {
      return null;
    }
    return {
      customerId: order.customerId ?? null,
      clientName: order.clientName,
      clientEmail: order.clientEmail ?? null,
      clientPhone: order.clientPhone ?? null,
    };
  }

  if (attempt.kind === "invoice") {
    const invoice = await tx.invoice.findUnique({
      where: { id: attempt.targetId },
      select: {
        businessId: true,
        customerId: true,
        clientName: true,
        clientEmail: true,
        clientPhone: true,
      },
    });
    if (!invoice || invoice.businessId !== attempt.merchant.businessId) {
      return null;
    }
    return {
      customerId: invoice.customerId ?? null,
      clientName: invoice.clientName,
      clientEmail: invoice.clientEmail ?? null,
      clientPhone: invoice.clientPhone ?? null,
    };
  }

  return null;
}

function extractCollectionFacts(
  facts: PaymentEventFacts,
): Extract<PaymentEventFacts, { kind: "collection.succeeded" }> | null {
  if (facts.kind !== "collection.succeeded") return null;
  return facts;
}

/**
 * Matches and applies a claimed Bachs `collection.succeeded` `PaymentEvent`
 * atomically inside a serializable transaction.
 *
 * - Reloads the claimed event by `[id, leaseToken, state = "RUNNING"]`.
 * - Throws `PaymentEventRetryableError` if the attempt exists but has not yet
 *   persisted its Bachs `checkoutId`.
 * - Quarantines unresolved or mismatched events as `REVIEW`.
 * - Handles concurrent `P2002` on `Payment.reference` outside the failed
 *   transaction by re-reading and checking the winning payment.
 */
export async function collect(
  eventId: string,
  leaseToken: string,
): Promise<void> {
  try {
    await withSerializable(async (tx) => {
      const event = await tx.paymentEvent.findFirst({
        where: { id: eventId, leaseToken, state: "RUNNING" },
      });
      if (!event) return;

      const parsedFacts = paymentEventFactsSchema.safeParse(event.facts);
      if (!parsedFacts.success) {
        await quarantineEvent(tx, event.id, "invalid_event_facts");
        return;
      }

      const facts = extractCollectionFacts(parsedFacts.data);
      if (!facts) {
        await quarantineEvent(tx, event.id, "unsupported_collection_event");
        return;
      }

      const accountId = event.accountId?.trim();
      const chargeId = facts.chargeId?.trim();
      const checkoutId = facts.checkoutId?.trim();
      const attemptReference = facts.reference?.trim();

      if (!accountId) {
        await quarantineEvent(tx, event.id, "missing_account_id");
        return;
      }
      if (!chargeId) {
        await quarantineEvent(tx, event.id, "missing_charge_id");
        return;
      }
      if (!checkoutId) {
        await quarantineEvent(tx, event.id, "missing_checkout_id");
        return;
      }
      if (!attemptReference) {
        await quarantineEvent(tx, event.id, "missing_reference");
        return;
      }
      if (facts.status !== "SUCCEEDED") {
        await quarantineEvent(tx, event.id, "invalid_collection_status");
        return;
      }
      if (facts.currency !== "NGN") {
        await quarantineEvent(tx, event.id, "invalid_currency");
        return;
      }

      const attempt = await tx.checkoutAttempt.findUnique({
        where: {
          environment_checkoutId: {
            environment: event.environment,
            checkoutId,
          },
        },
        include: {
          merchant: {
            select: {
              id: true,
              businessId: true,
              accountId: true,
              environment: true,
            },
          },
        },
      });

      if (!attempt) {
        const byReference = await tx.checkoutAttempt.findUnique({
          where: { id: attemptReference },
          select: {
            id: true,
            environment: true,
            checkoutId: true,
            state: true,
          },
        });
        if (
          byReference &&
          byReference.environment === event.environment &&
          byReference.checkoutId === null &&
          (byReference.state === "CREATING" || byReference.state === "UNKNOWN")
        ) {
          throw new PaymentEventRetryableError(
            "Checkout attempt session ID has not been persisted yet",
          );
        }
        await quarantineEvent(
          tx,
          event.id,
          byReference ? "checkout_id_mismatch" : "attempt_not_found",
        );
        return;
      }

      if (
        attempt.accountId !== accountId ||
        attempt.merchant.accountId !== accountId ||
        attempt.merchant.environment !== event.environment
      ) {
        await quarantineEvent(tx, event.id, "account_mismatch");
        return;
      }

      if (attempt.id !== attemptReference) {
        await quarantineEvent(tx, event.id, "reference_mismatch");
        return;
      }

      if (!attempt.targetId.trim() || !attempt.merchant.businessId.trim()) {
        await quarantineEvent(tx, event.id, "missing_target_or_business");
        return;
      }

      if (attempt.currency !== "NGN") {
        await quarantineEvent(tx, event.id, "attempt_currency_mismatch");
        return;
      }

      if (!matchesGross(attempt.gross, facts.amount, facts.currency)) {
        await quarantineEvent(tx, event.id, "amount_mismatch");
        return;
      }

      const reference = bachsPaymentReference(event.environment, chargeId);

      const existingPayment = await tx.payment.findUnique({
        where: { reference },
      });

      if (existingPayment) {
        if (paymentMatchesAttemptTarget(existingPayment, attempt)) {
          await markEventDone(tx, event.id);
        } else {
          await quarantineEvent(tx, event.id, "conflicting_payment_target");
        }
        return;
      }

      // Distinct second payment for an attempt already settled (or previously
      // settled into REVIEW with openKey cleared): record the actual funds
      // separately and flag REVIEW without re-fulfilling. Attempts escalated
      // by reconcile() keep openKey non-null and still need initial fulfilment.
      if (
        attempt.state === "PAID" ||
        (attempt.state === "REVIEW" && attempt.openKey === null)
      ) {
        const snapshot = await loadLocalCustomerSnapshot(tx, attempt);
        if (!snapshot) {
          await quarantineEvent(tx, event.id, "target_not_found");
          return;
        }

        const duplicatePayment = await tx.payment.create({
          data: {
            businessId: attempt.merchant.businessId,
            bookingId: attempt.kind === "booking" ? attempt.targetId : null,
            orderId: attempt.kind === "order" ? attempt.targetId : null,
            invoiceId: attempt.kind === "invoice" ? attempt.targetId : null,
            customerId: snapshot.customerId,
            amount: attempt.gross,
            method: "BACHS",
            reference,
            clientName: snapshot.clientName,
            clientEmail: snapshot.clientEmail,
            clientPhone: snapshot.clientPhone,
          },
        });

        await tx.checkoutAttempt.update({
          where: { id: attempt.id },
          data: { state: "REVIEW", openKey: null },
        });

        await quarantineEvent(
          tx,
          event.id,
          "duplicate_charge_for_attempt",
          duplicatePayment.id,
          duplicatePayment.id,
        );
        return;
      }

      let disposition: "PAID" | "REVIEW";
      if (attempt.kind === "booking") {
        disposition = await applyBooking(tx, attempt, reference);
      } else if (attempt.kind === "order") {
        disposition = await applyOrder(tx, attempt, reference);
      } else if (attempt.kind === "invoice") {
        disposition = await applyInvoice(tx, attempt, reference);
      } else {
        await quarantineEvent(tx, event.id, "unsupported_attempt_kind");
        return;
      }

      await tx.checkoutAttempt.update({
        where: { id: attempt.id },
        data: {
          state: disposition,
          openKey: null,
        },
      });

      if (disposition === "PAID") {
        await markEventDone(tx, event.id);
      } else {
        await tx.paymentEvent.update({
          where: { id: event.id },
          data: {
            state: "REVIEW",
            reason: `${attempt.kind}_review`,
            leaseToken: null,
            leaseUntil: null,
          },
        });
      }
    });
  } catch (error) {
    if (!isUniqueConstraintError(error)) {
      throw error;
    }

    // Recover outside the aborted PostgreSQL transaction (never query on an
    // aborted tx / 25P02): re-read the claimed event and winning payment.
    const event = await db.paymentEvent.findFirst({
      where: { id: eventId, leaseToken, state: "RUNNING" },
    });
    if (!event) return;

    const parsedFacts = paymentEventFactsSchema.safeParse(event.facts);
    if (!parsedFacts.success) throw error;

    const facts = extractCollectionFacts(parsedFacts.data);
    const chargeId = facts?.chargeId?.trim();
    const checkoutId = facts?.checkoutId?.trim();
    if (!facts || !chargeId || !checkoutId) throw error;

    const reference = bachsPaymentReference(event.environment, chargeId);
    const [winner, attempt] = await Promise.all([
      db.payment.findUnique({ where: { reference } }),
      db.checkoutAttempt.findUnique({
        where: {
          environment_checkoutId: {
            environment: event.environment,
            checkoutId,
          },
        },
        include: {
          merchant: {
            select: {
              id: true,
              businessId: true,
              accountId: true,
              environment: true,
            },
          },
        },
      }),
    ]);

    if (!winner || !attempt) {
      throw error;
    }

    await withSerializable(async (tx) => {
      const stillClaimed = await tx.paymentEvent.findFirst({
        where: { id: eventId, leaseToken, state: "RUNNING" },
        select: { id: true },
      });
      if (!stillClaimed) return;

      if (paymentMatchesAttemptTarget(winner, attempt)) {
        await markEventDone(tx, eventId);
      } else {
        await quarantineEvent(tx, eventId, "conflicting_payment_target");
      }
    });
  }
}
