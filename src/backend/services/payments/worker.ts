import crypto from "node:crypto";
import type { PaymentEffect, PaymentEvent } from "@prisma/client";
import { refreshAccount } from "@/backend/services/bachs/accounts";
import { BachsRequestError } from "@/backend/services/bachs/client";
import {
  paymentEventFactsSchema,
  type PaymentEventFacts,
} from "@/backend/services/bachs/events";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  collect,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import {
  PaymentEffectReviewError,
  executePaymentEffect,
} from "@/backend/services/payments/effects";
import { reconcile } from "@/backend/services/payments/reconcile";
import { db } from "@/server/db";

export const MAX_PAYMENT_BATCH_SIZE = 25;
export const MAX_PAYMENT_RETRIES = 8;
export const DEFAULT_LEASE_MS = 60_000;
export const DEFAULT_HOST_BUDGET_MS = 45_000;

export interface RunPaymentBatchOptions {
  limit?: number;
  leaseMs?: number;
  budgetMs?: number;
}

export interface PaymentBatchResult {
  processed: number;
  review: number;
}

/**
 * Exponential backoff delay in seconds, capped at 1 hour (3600s).
 */
export function retryDelay(retries: number): number {
  return Math.min(3600, 30 * 2 ** retries);
}

class LeaseLostError extends Error {
  constructor() {
    super("Payment worker lease was lost");
    this.name = "LeaseLostError";
  }
}

function alertOperations(params: {
  kind: "event" | "effect";
  id: string;
  type: string;
  reason: string;
  retries: number;
}): void {
  // Never log raw webhook payloads, secrets, or hosted URLs.
  console.error("[payments:ops-review]", JSON.stringify(params));
}

async function completeEvent(
  eventId: string,
  leaseToken: string,
): Promise<boolean> {
  const updated = await db.paymentEvent.updateMany({
    where: {
      id: eventId,
      state: "RUNNING",
      leaseToken,
    },
    data: {
      state: "DONE",
      reason: null,
      leaseToken: null,
      leaseUntil: null,
    },
  });
  return updated.count === 1;
}

async function markEventReview(
  event: Pick<PaymentEvent, "id" | "eventType" | "retries">,
  leaseToken: string,
  reason: string,
  retries: number = event.retries,
): Promise<boolean> {
  let committed = false;
  try {
    await db.$transaction(async (tx) => {
      const updated = await tx.paymentEvent.updateMany({
        where: {
          id: event.id,
          state: "RUNNING",
          leaseToken,
        },
        data: {
          state: "REVIEW",
          reason,
          retries,
          leaseToken: null,
          leaseUntil: null,
        },
      });
      if (updated.count !== 1) {
        throw new LeaseLostError();
      }

      await tx.paymentEffect.createMany({
        data: [
          {
            key: paymentEffectKey(
              event.id,
              PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
              PAYMENT_EFFECT_ROLE.OPS,
            ),
            kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
            resourceId: event.id,
            state: "PENDING",
          },
        ],
        skipDuplicates: true,
      });
    });
    committed = true;
  } catch (error) {
    if (error instanceof LeaseLostError) {
      return false;
    }
    throw error;
  }

  if (committed) {
    alertOperations({
      kind: "event",
      id: event.id,
      type: event.eventType,
      reason,
      retries,
    });
  }
  return committed;
}

async function handleEventFailure(
  event: Pick<PaymentEvent, "id" | "eventType" | "retries">,
  leaseToken: string,
  now: Date,
  error: unknown,
): Promise<"review" | "retried" | "lost"> {
  if (error instanceof BachsRequestError && !error.retryable) {
    const marked = await markEventReview(
      event,
      leaseToken,
      `provider_rejected:${error.code.toLowerCase()}`,
    );
    return marked ? "review" : "lost";
  }

  const nextRetries = event.retries + 1;
  if (nextRetries >= MAX_PAYMENT_RETRIES) {
    const marked = await markEventReview(
      event,
      leaseToken,
      "retry_exhausted",
      nextRetries,
    );
    return marked ? "review" : "lost";
  }

  const nextAt = new Date(now.getTime() + retryDelay(event.retries) * 1000);
  const updated = await db.paymentEvent.updateMany({
    where: {
      id: event.id,
      state: "RUNNING",
      leaseToken,
    },
    data: {
      state: "PENDING",
      retries: nextRetries,
      nextAt,
      leaseToken: null,
      leaseUntil: null,
    },
  });
  return updated.count === 1 ? "retried" : "lost";
}

type CheckoutEventFacts = Extract<
  PaymentEventFacts,
  { kind: "checkout.completed" | "checkout.expired" }
>;

function isVerifiedTerminalExpiry(facts: CheckoutEventFacts): boolean {
  if (!facts.checkoutId?.trim()) return false;
  const status = facts.status?.trim().toLowerCase();
  if (status && status !== "expired") return false;
  const paymentStatus = facts.paymentStatus?.trim().toLowerCase();
  if (paymentStatus === "paid" || paymentStatus === "succeeded") return false;
  return true;
}

async function processCheckoutExpired(
  event: PaymentEvent,
  leaseToken: string,
  facts: CheckoutEventFacts,
): Promise<"processed" | "lost"> {
  try {
    await db.$transaction(async (tx) => {
      const owned = await tx.paymentEvent.findFirst({
        where: { id: event.id, state: "RUNNING", leaseToken },
        select: { id: true },
      });
      if (!owned) {
        throw new LeaseLostError();
      }

      const checkoutId = facts.checkoutId?.trim();
      const accountId = event.accountId?.trim();

      if (checkoutId && accountId && isVerifiedTerminalExpiry(facts)) {
        const attempt = await tx.checkoutAttempt.findUnique({
          where: {
            environment_checkoutId: {
              environment: event.environment,
              checkoutId,
            },
          },
          select: { id: true, accountId: true, state: true },
        });

        // Clear openKey only on verified terminal expiry; never downgrade PAID
        // or REVIEW, and never reject later verified money.
        if (
          attempt &&
          attempt.accountId === accountId &&
          attempt.state !== "PAID" &&
          attempt.state !== "REVIEW"
        ) {
          await tx.checkoutAttempt.updateMany({
            where: {
              id: attempt.id,
              state: { notIn: ["PAID", "REVIEW"] },
            },
            data: {
              state: "EXPIRED",
              openKey: null,
            },
          });
        }
      }

      const completed = await tx.paymentEvent.updateMany({
        where: { id: event.id, state: "RUNNING", leaseToken },
        data: {
          state: "DONE",
          reason: null,
          leaseToken: null,
          leaseUntil: null,
        },
      });
      if (completed.count !== 1) {
        throw new LeaseLostError();
      }
    });
    return "processed";
  } catch (error) {
    if (error instanceof LeaseLostError) {
      return "lost";
    }
    throw error;
  }
}

async function processMerchantRefreshEvent(
  event: PaymentEvent,
  leaseToken: string,
  accountId: string,
): Promise<"processed" | "review" | "lost"> {
  const merchant = await db.merchantAccount.findUnique({
    where: {
      environment_accountId: {
        environment: event.environment,
        accountId,
      },
    },
    select: { id: true },
  });

  if (!merchant) {
    const marked = await markEventReview(
      event,
      leaseToken,
      "merchant_account_not_found",
    );
    return marked ? "review" : "lost";
  }

  await refreshAccount(merchant.id);
  const done = await completeEvent(event.id, leaseToken);
  return done ? "processed" : "lost";
}

async function processPaymentEvent(
  event: PaymentEvent,
  leaseToken: string,
  now: Date,
): Promise<"processed" | "review" | "retried" | "lost"> {
  const parsed = paymentEventFactsSchema.safeParse(event.facts);
  if (!parsed.success) {
    const marked = await markEventReview(
      event,
      leaseToken,
      "invalid_event_facts",
    );
    return marked ? "review" : "lost";
  }

  const facts = parsed.data;

  try {
    switch (facts.kind) {
      case "collection.succeeded": {
        await collect(event.id, leaseToken);
        const latest = await db.paymentEvent.findUnique({
          where: { id: event.id },
          select: { state: true, leaseToken: true },
        });
        if (!latest || latest.leaseToken !== null) {
          return "lost";
        }
        if (latest.state === "REVIEW") return "review";
        if (latest.state === "DONE") return "processed";
        return "lost";
      }

      case "checkout.completed": {
        // Record checkout.completed as evidence only; never create a charge.
        const done = await completeEvent(event.id, leaseToken);
        return done ? "processed" : "lost";
      }

      case "checkout.expired": {
        return await processCheckoutExpired(event, leaseToken, facts);
      }

      case "collection.failed": {
        // No charge on failed collections; record as evidence.
        const done = await completeEvent(event.id, leaseToken);
        return done ? "processed" : "lost";
      }

      case "collection.underpaid": {
        // No charge on underpaid collections; flag for manual reconciliation.
        const marked = await markEventReview(
          event,
          leaseToken,
          "collection_underpaid",
        );
        return marked ? "review" : "lost";
      }

      case "account.updated":
      case "capability.updated": {
        // Refresh merchant state from Bachs instead of trusting arrival order.
        return await processMerchantRefreshEvent(
          event,
          leaseToken,
          facts.accountId,
        );
      }

      case "payout.paid": {
        // Track payouts separately from gross income; no second sale.
        const done = await completeEvent(event.id, leaseToken);
        return done ? "processed" : "lost";
      }

      case "payout.failed": {
        const marked = await markEventReview(
          event,
          leaseToken,
          "payout_failed",
        );
        return marked ? "review" : "lost";
      }

      case "refund": {
        const marked = await markEventReview(
          event,
          leaseToken,
          `reconciliation:${facts.eventType}`,
        );
        return marked ? "review" : "lost";
      }

      case "dispute": {
        const marked = await markEventReview(
          event,
          leaseToken,
          `reconciliation:${facts.eventType}`,
        );
        return marked ? "review" : "lost";
      }

      case "review": {
        const marked = await markEventReview(
          event,
          leaseToken,
          facts.reason || "event_review_required",
        );
        return marked ? "review" : "lost";
      }
    }
  } catch (error) {
    return handleEventFailure(event, leaseToken, now, error);
  }
}

async function processPaymentEffect(
  effect: PaymentEffect,
  leaseToken: string,
  now: Date,
): Promise<"processed" | "review" | "retried" | "lost"> {
  try {
    await executePaymentEffect(effect);
    const done = await db.paymentEffect.updateMany({
      where: {
        id: effect.id,
        state: "RUNNING",
        leaseToken,
      },
      data: {
        state: "DONE",
        leaseToken: null,
        leaseUntil: null,
      },
    });
    return done.count === 1 ? "processed" : "lost";
  } catch (error) {
    if (error instanceof PaymentEffectReviewError) {
      const updated = await db.paymentEffect.updateMany({
        where: {
          id: effect.id,
          state: "RUNNING",
          leaseToken,
        },
        data: {
          state: "REVIEW",
          leaseToken: null,
          leaseUntil: null,
        },
      });
      if (updated.count !== 1) return "lost";
      alertOperations({
        kind: "effect",
        id: effect.id,
        type: effect.kind,
        reason: error.reason,
        retries: effect.retries,
      });
      return "review";
    }

    const nextRetries = effect.retries + 1;
    if (nextRetries >= MAX_PAYMENT_RETRIES) {
      const updated = await db.paymentEffect.updateMany({
        where: {
          id: effect.id,
          state: "RUNNING",
          leaseToken,
        },
        data: {
          state: "REVIEW",
          retries: nextRetries,
          leaseToken: null,
          leaseUntil: null,
        },
      });
      if (updated.count !== 1) return "lost";
      alertOperations({
        kind: "effect",
        id: effect.id,
        type: effect.kind,
        reason: "retry_exhausted",
        retries: nextRetries,
      });
      return "review";
    }

    const nextAt = new Date(now.getTime() + retryDelay(effect.retries) * 1000);
    const updated = await db.paymentEffect.updateMany({
      where: {
        id: effect.id,
        state: "RUNNING",
        leaseToken,
      },
      data: {
        state: "PENDING",
        retries: nextRetries,
        nextAt,
        leaseToken: null,
        leaseUntil: null,
      },
    });
    return updated.count === 1 ? "retried" : "lost";
  }
}

/**
 * Claims and processes at most 25 due `PaymentEvent` and `PaymentEffect` items
 * per run using conditional leases, reclaiming expired `RUNNING` work,
 * enforcing a host execution time budget, and escalating exhausted items to
 * `REVIEW`.
 */
export async function runPaymentBatch(
  now: Date = new Date(),
  options: RunPaymentBatchOptions = {},
): Promise<PaymentBatchResult> {
  const limit = Math.min(
    MAX_PAYMENT_BATCH_SIZE,
    Math.max(1, options.limit ?? MAX_PAYMENT_BATCH_SIZE),
  );
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const budgetMs = options.budgetMs ?? DEFAULT_HOST_BUDGET_MS;
  const startedAt = Date.now();

  let processed = 0;
  let review = 0;
  let claimedCount = 0;

  const isWithinBudget = () => Date.now() - startedAt < budgetMs;

  const dueEvents = await db.paymentEvent.findMany({
    where: {
      OR: [
        { state: "PENDING", nextAt: { lte: now } },
        { state: "RUNNING", leaseUntil: { lte: now } },
      ],
    },
    orderBy: [{ nextAt: "asc" }, { createdAt: "asc" }],
    take: limit,
  });

  for (const candidate of dueEvents) {
    if (claimedCount >= limit || !isWithinBudget()) break;

    const leaseToken = crypto.randomUUID();
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const claimed = await db.paymentEvent.updateMany({
      where: {
        id: candidate.id,
        OR: [
          { state: "PENDING", nextAt: { lte: now } },
          { state: "RUNNING", leaseUntil: { lte: now } },
        ],
      },
      data: {
        state: "RUNNING",
        leaseToken,
        leaseUntil,
      },
    });

    if (claimed.count !== 1) continue;
    claimedCount += 1;

    const outcome = await processPaymentEvent(candidate, leaseToken, now);
    if (outcome === "processed") processed += 1;
    else if (outcome === "review") review += 1;
  }

  const remainingCapacity = limit - claimedCount;
  if (remainingCapacity > 0 && isWithinBudget()) {
    const dueEffects = await db.paymentEffect.findMany({
      where: {
        OR: [
          { state: "PENDING", nextAt: { lte: now } },
          { state: "RUNNING", leaseUntil: { lte: now } },
        ],
      },
      orderBy: [{ nextAt: "asc" }, { createdAt: "asc" }],
      take: remainingCapacity,
    });

    for (const candidate of dueEffects) {
      if (claimedCount >= limit || !isWithinBudget()) break;

      const leaseToken = crypto.randomUUID();
      const leaseUntil = new Date(now.getTime() + leaseMs);
      const claimed = await db.paymentEffect.updateMany({
        where: {
          id: candidate.id,
          OR: [
            { state: "PENDING", nextAt: { lte: now } },
            { state: "RUNNING", leaseUntil: { lte: now } },
          ],
        },
        data: {
          state: "RUNNING",
          leaseToken,
          leaseUntil,
        },
      });

      if (claimed.count !== 1) continue;
      claimedCount += 1;

      const outcome = await processPaymentEffect(candidate, leaseToken, now);
      if (outcome === "processed") processed += 1;
      else if (outcome === "review") review += 1;
    }
  }

  if (isWithinBudget()) {
    review += await reconcile(now);
  }

  return { processed, review };
}
