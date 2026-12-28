import {
  paymentEventFactsSchema,
  type PaymentEventFacts,
} from "@/backend/services/bachs/events";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  bachsPaymentReference,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import { db } from "@/server/db";

/**
 * Default operational age threshold (15 minutes) before stranded `CREATING`,
 * `UNKNOWN`, expired `OPEN`, or unmatched paid `checkout.completed` records
 * are escalated to `REVIEW`.
 */
export const DEFAULT_RECONCILE_AGE_MS = 15 * 60 * 1000;
export const DEFAULT_RECONCILE_LIMIT = 50;

export interface ReconcileOptions {
  /** Operational age threshold in milliseconds. Defaults to 15 minutes. */
  maxAgeMs?: number;
  /** Maximum rows scanned per category per run. Defaults to 50. */
  limit?: number;
}

type CheckoutCompletedFacts = Extract<
  PaymentEventFacts,
  { kind: "checkout.completed" | "checkout.expired" }
>;

function isPaidCheckoutEvidence(facts: CheckoutCompletedFacts): boolean {
  if (facts.kind !== "checkout.completed") return false;
  const paymentStatus = facts.paymentStatus?.trim().toLowerCase();
  if (paymentStatus) {
    return paymentStatus === "paid" || paymentStatus === "succeeded";
  }
  const status = facts.status?.trim().toLowerCase();
  return (
    status === "paid" ||
    status === "succeeded" ||
    status === "completed" ||
    status === "complete"
  );
}

function alertReconciliation(params: {
  kind: "attempt" | "event";
  id: string;
  reason: string;
}): void {
  // Never log raw webhook payloads, secrets, or hosted URLs.
  console.error("[payments:reconcile]", JSON.stringify(params));
}

async function queueReviewAlert(
  subjectId: string,
  resourceId: string,
): Promise<void> {
  await db.paymentEffect.createMany({
    data: [
      {
        key: paymentEffectKey(
          subjectId,
          PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
          PAYMENT_EFFECT_ROLE.OPS,
        ),
        kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
        resourceId,
        state: "PENDING",
      },
    ],
    skipDuplicates: true,
  });
}

/**
 * Scans for stranded checkout attempts and unmatched paid checkout evidence,
 * flagging them for operational `REVIEW` without ever declaring a charge
 * successful from a local timer.
 *
 * Scanned categories (indexed by `[state, updatedAt]` on `CheckoutAttempt` and
 * filtered by operational age threshold `maxAgeMs`, defaulting to 15 minutes):
 * 1. Stale `CREATING` and `UNKNOWN` `CheckoutAttempt` rows older than `maxAgeMs`.
 * 2. Expired `OPEN` `CheckoutAttempt` rows (`expiresAt <= now`, or `expiresAt`
 *    null and `updatedAt <= now - maxAgeMs`).
 * 3. `DONE` `checkout.completed` `PaymentEvent` rows with paid evidence older
 *    than `maxAgeMs` that have no matching `Payment` or `PAID` `CheckoutAttempt`.
 *
 * ## Operator Reconciliation Runbook
 *
 * Unresolved attempts stay visible in `REVIEW` until reconciled manually.
 * Never create a `Payment` or mark an attempt `PAID` from a local timer.
 *
 * 1. **Compare provider dashboard to local state:** Match the Bachs dashboard
 *    charge (`charge_id`), connected account (`account`), attempt reference
 *    (`CheckoutAttempt.id`), gross amount, currency (`NGN`), and platform fee
 *    against local `CheckoutAttempt` and `Payment` records.
 * 2. **Replay signed webhook event:** When a verified charge exists in Bachs
 *    but was never delivered locally, request a signed `collection.succeeded`
 *    event replay from the Bachs dashboard, let the payment worker process it,
 *    and verify that exactly one `Payment` row exists for `bachs:<env>:<chargeId>`.
 * 3. **Missing `charge_id`:** Quarantine stays in `REVIEW` (`missing_charge_id`).
 *    Locate the charge in the Bachs dashboard by `checkout_id` and `reference`,
 *    confirm whether funds settled, and request a corrected signed replay or
 *    resolve with Bachs support before touching fulfilment.
 * 4. **Unexpected currency:** Quarantine stays in `REVIEW` (`invalid_currency`).
 *    Sara only settles `NGN` automatically without FX conversion; refund or
 *    settle manually via the Bachs dashboard and record the operational resolution.
 * 5. **Late refunds (`refund.*`):** Refunds always land in `REVIEW`
 *    (`reconciliation:refund.*`). Verify the original `Payment` by `charge_id`,
 *    adjust order/booking/invoice fulfilment status if required, and notify the
 *    merchant without deleting the original `Payment` ledger entry.
 * 6. **Disputes (`dispute.*`):** Disputes always land in `REVIEW`
 *    (`reconciliation:dispute.*`). Track `dueAt` from the event facts, submit
 *    evidence in the Bachs dashboard before the deadline, and record the final
 *    won/lost outcome once closed.
 *
 * @returns The number of stranded attempts/events newly flagged for `REVIEW`.
 */
export async function reconcile(
  now: Date = new Date(),
  options: ReconcileOptions = {},
): Promise<number> {
  const maxAgeMs = Math.max(0, options.maxAgeMs ?? DEFAULT_RECONCILE_AGE_MS);
  const limit = Math.max(1, options.limit ?? DEFAULT_RECONCILE_LIMIT);
  const cutoff = new Date(now.getTime() - maxAgeMs);

  let flagged = 0;

  // 1. Stale CREATING and UNKNOWN attempts (uses @@index([state, updatedAt])).
  const staleAttempts = await db.checkoutAttempt.findMany({
    where: {
      state: { in: ["CREATING", "UNKNOWN"] },
      updatedAt: { lte: cutoff },
    },
    orderBy: [{ updatedAt: "asc" }],
    take: limit,
    select: { id: true, state: true },
  });

  for (const attempt of staleAttempts) {
    const updated = await db.checkoutAttempt.updateMany({
      where: {
        id: attempt.id,
        state: attempt.state,
      },
      data: {
        state: "REVIEW",
      },
    });
    if (updated.count !== 1) continue;

    await queueReviewAlert(attempt.id, attempt.id);
    alertReconciliation({
      kind: "attempt",
      id: attempt.id,
      reason: `stale_${attempt.state.toLowerCase()}_attempt`,
    });
    flagged += 1;
  }

  // 2. Expired OPEN attempts (never declared PAID or EXPIRED by local timer;
  //    kept visible in REVIEW until reconciled or verified by signed event).
  const expiredOpenAttempts = await db.checkoutAttempt.findMany({
    where: {
      state: "OPEN",
      OR: [
        { expiresAt: { lte: now } },
        { expiresAt: null, updatedAt: { lte: cutoff } },
      ],
    },
    orderBy: [{ updatedAt: "asc" }],
    take: limit,
    select: { id: true, state: true },
  });

  for (const attempt of expiredOpenAttempts) {
    const updated = await db.checkoutAttempt.updateMany({
      where: {
        id: attempt.id,
        state: "OPEN",
      },
      data: {
        state: "REVIEW",
      },
    });
    if (updated.count !== 1) continue;

    await queueReviewAlert(attempt.id, attempt.id);
    alertReconciliation({
      kind: "attempt",
      id: attempt.id,
      reason: "expired_open_attempt",
    });
    flagged += 1;
  }

  // 3. Unmatched paid checkout.completed evidence older than maxAgeMs.
  //    Filter `reason: null` and mark matched/non-paid events `reason: "reconciled"`
  //    so already-verified DONE events never starve newer unmatched ones.
  const completedEvents = await db.paymentEvent.findMany({
    where: {
      eventType: "checkout.completed",
      state: "DONE",
      reason: null,
      updatedAt: { lte: cutoff },
    },
    orderBy: [{ updatedAt: "asc" }],
    take: limit,
  });

  const markCheckoutEventReconciled = async (eventId: string) => {
    await db.paymentEvent.updateMany({
      where: {
        id: eventId,
        state: "DONE",
        reason: null,
      },
      data: {
        reason: "reconciled",
      },
    });
  };

  for (const event of completedEvents) {
    const parsed = paymentEventFactsSchema.safeParse(event.facts);
    if (!parsed.success || parsed.data.kind !== "checkout.completed") {
      await markCheckoutEventReconciled(event.id);
      continue;
    }

    const facts = parsed.data;
    if (!isPaidCheckoutEvidence(facts)) {
      await markCheckoutEventReconciled(event.id);
      continue;
    }

    const chargeId = facts.chargeId?.trim();
    if (chargeId) {
      const payment = await db.payment.findUnique({
        where: {
          reference: bachsPaymentReference(event.environment, chargeId),
        },
        select: { id: true },
      });
      if (payment) {
        await markCheckoutEventReconciled(event.id);
        continue;
      }
    }

    const checkoutId = facts.checkoutId?.trim();
    const reference = facts.reference?.trim();
    let attempt = checkoutId
      ? await db.checkoutAttempt.findUnique({
          where: {
            environment_checkoutId: {
              environment: event.environment,
              checkoutId,
            },
          },
          select: { id: true, state: true, environment: true },
        })
      : null;

    if (!attempt && reference) {
      const byRef = await db.checkoutAttempt.findUnique({
        where: { id: reference },
        select: { id: true, state: true, environment: true },
      });
      if (byRef && byRef.environment === event.environment) {
        attempt = byRef;
      }
    }

    if (attempt?.state === "PAID") {
      await markCheckoutEventReconciled(event.id);
      continue;
    }

    const updatedEvent = await db.paymentEvent.updateMany({
      where: {
        id: event.id,
        state: "DONE",
        reason: null,
      },
      data: {
        state: "REVIEW",
        reason: "unmatched_checkout_completed",
      },
    });
    if (updatedEvent.count !== 1) continue;

    if (attempt && attempt.state !== "REVIEW") {
      await db.checkoutAttempt.updateMany({
        where: {
          id: attempt.id,
          state: { notIn: ["PAID", "REVIEW"] },
        },
        data: {
          state: "REVIEW",
        },
      });
    }

    await queueReviewAlert(event.id, attempt?.id ?? event.id);
    alertReconciliation({
      kind: "event",
      id: event.id,
      reason: "unmatched_checkout_completed",
    });
    flagged += 1;
  }

  return flagged;
}
