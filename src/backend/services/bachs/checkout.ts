import { Prisma, type CheckoutAttempt } from "@prisma/client";
import {
  checkoutKindSchema,
  type CheckoutKind,
} from "@/backend/services/payments/attempts";
import { canCollect } from "@/backend/services/payments/readiness";
import { db } from "@/server/db";
import { publicLink } from "@/server/share";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@/utils/exceptions";
import { refreshAccount } from "./accounts";
import { BachsRequestError, bachsDirectCheckoutRequest } from "./client";
import { readBachsConfig } from "./config";
import {
  checkoutSessionResponseSchema,
  parseProviderTimestamp,
  type CheckoutSessionResponse,
} from "./contracts";

export type Price = Pick<
  CheckoutAttempt,
  "id" | "gross" | "fee" | "publicId"
> & { kind: "invoice" | "booking" | "order" };

export function checkoutBody(a: Price) {
  const kind = checkoutKindSchema.parse(a.kind);
  const url = publicLink(kind, a.publicId);
  return {
    pricing: { currency: "NGN", amount: a.gross.toFixed(2) },
    reference: a.id,
    ...(a.fee.gt(0) ? { platform_fee: a.fee.toFixed(2) } : {}),
    customer_bears_fee: false,
    metadata: { attemptId: a.id },
    success_url: url,
    cancel_url: url,
  };
}

function parseDecimalStrict(value: string | number): Prisma.Decimal | null {
  try {
    const decimal = new Prisma.Decimal(value);
    return decimal.isFinite() ? decimal : null;
  } catch {
    return null;
  }
}

function validateSessionEcho(
  session: CheckoutSessionResponse,
  attempt: CheckoutAttempt,
  now: Date,
): Date {
  if (session.status.trim().toLowerCase() !== "open") {
    throw new BachsRequestError({
      message: "Bachs checkout session did not return open status",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      method: "POST",
    });
  }

  if (session.reference !== attempt.id) {
    throw new BachsRequestError({
      message: "Bachs checkout session reference does not match attempt ID",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      method: "POST",
    });
  }

  if (
    attempt.checkoutId !== null &&
    session.checkout_id !== attempt.checkoutId
  ) {
    throw new BachsRequestError({
      message: "Bachs checkout replay returned a different checkout_id",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      method: "POST",
    });
  }

  const returnedCurrency = session.pricing.currency.trim().toUpperCase();
  if (returnedCurrency !== "NGN" || returnedCurrency !== attempt.currency) {
    throw new BachsRequestError({
      message: "Bachs checkout session currency does not match NGN",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      method: "POST",
    });
  }

  const returnedAmount = parseDecimalStrict(session.pricing.amount);
  if (!returnedAmount || !returnedAmount.eq(attempt.gross)) {
    throw new BachsRequestError({
      message: "Bachs checkout session amount does not match attempt gross",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      method: "POST",
    });
  }

  if (session.platform_fee !== undefined && session.platform_fee !== null) {
    const returnedFee = parseDecimalStrict(session.platform_fee);
    if (!returnedFee || !returnedFee.eq(attempt.fee)) {
      throw new BachsRequestError({
        message: "Bachs checkout session platform_fee does not match attempt fee",
        code: "INVALID_RESPONSE",
        retryable: false,
        outcome: "unknown",
        method: "POST",
      });
    }
  }

  const expiresAt = parseProviderTimestamp(session.expires_at);
  if (!expiresAt || expiresAt.getTime() <= now.getTime()) {
    throw new BachsRequestError({
      message: "Bachs checkout session expiry is missing or already elapsed",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      method: "POST",
    });
  }

  return expiresAt;
}

async function expireAssociatedUnpaidHold(
  kind: CheckoutKind,
  targetId: string,
  now: Date,
): Promise<void> {
  // Never extend an already-expired hold: only shorten holds that are still > now.
  if (kind === "booking") {
    await db.booking.updateMany({
      where: {
        id: targetId,
        status: "PENDING",
        holdExpiresAt: { gt: now },
      },
      data: { holdExpiresAt: now },
    });
  } else if (kind === "order") {
    await db.order.updateMany({
      where: {
        id: targetId,
        status: "AWAITING_PAYMENT",
        holdExpiresAt: { gt: now },
      },
      data: { holdExpiresAt: now },
    });
  }
}

async function markDefinitiveFailure(
  attempt: CheckoutAttempt,
  kind: CheckoutKind,
): Promise<void> {
  const now = new Date();
  const updated = await db.checkoutAttempt.updateMany({
    where: {
      id: attempt.id,
      state: "CREATING",
    },
    data: {
      state: "FAILED",
      openKey: null,
    },
  });

  if (updated.count > 0) {
    await expireAssociatedUnpaidHold(kind, attempt.targetId, now);
  }
}

async function markExpiredBeforeOpen(
  attempt: CheckoutAttempt,
): Promise<void> {
  // Only CREATING attempts (never sent to Bachs) may be locally expired.
  // OPEN attempts must retain openKey until verified terminal expiry/reconciliation.
  await db.checkoutAttempt.updateMany({
    where: {
      id: attempt.id,
      state: "CREATING",
    },
    data: {
      state: "EXPIRED",
      openKey: null,
    },
  });
}

async function markUnknownForReconciliation(
  attemptId: string,
): Promise<void> {
  // Keep openKey intact so no second charge is issued while reconciling.
  await db.checkoutAttempt.updateMany({
    where: {
      id: attemptId,
      state: "CREATING",
    },
    data: {
      state: "UNKNOWN",
    },
  });
}

/**
 * Opens (or idempotently replays) a direct merchant checkout session on Bachs
 * Connect for an already-committed `CheckoutAttempt`.
 *
 * Never logs or persists hosted `checkout_url` values.
 */
export async function openCheckout(
  id: string,
): Promise<{ paymentUrl: string; paymentReference: string }> {
  const attempt = await db.checkoutAttempt.findUnique({
    where: { id },
  });

  if (!attempt) {
    throw new NotFoundException("Checkout attempt not found");
  }

  const parsedKind = checkoutKindSchema.safeParse(attempt.kind);
  if (!parsedKind.success) {
    throw new BadRequestException("Invalid checkout attempt kind");
  }
  const kind = parsedKind.data;

  const config = readBachsConfig();
  if (attempt.environment !== config.environment) {
    throw new ConflictException(
      "Checkout attempt belongs to a different Bachs environment",
    );
  }

  if (attempt.currency.trim().toUpperCase() !== "NGN") {
    throw new BadRequestException("Only NGN checkouts are supported");
  }

  if (attempt.state === "PAID" || attempt.state === "REVIEW") {
    throw new ConflictException("Checkout attempt is already completed");
  }

  if (attempt.state === "FAILED" || attempt.state === "EXPIRED") {
    throw new ConflictException("Checkout attempt is no longer active");
  }

  if (attempt.state === "UNKNOWN") {
    throw new ConflictException(
      "Checkout attempt outcome is pending reconciliation",
    );
  }

  if (attempt.state !== "CREATING" && attempt.state !== "OPEN") {
    throw new ConflictException("Checkout attempt is in an invalid state");
  }

  const nowBeforeRefresh = new Date();
  if (
    attempt.holdUntil &&
    attempt.holdUntil.getTime() <= nowBeforeRefresh.getTime()
  ) {
    if (attempt.state === "CREATING") {
      await markExpiredBeforeOpen(attempt);
    }
    throw new ConflictException("Hold has expired");
  }

  if (
    attempt.state === "OPEN" &&
    attempt.expiresAt &&
    attempt.expiresAt.getTime() <= nowBeforeRefresh.getTime()
  ) {
    throw new ConflictException("Checkout session has expired");
  }

  // Refresh merchant readiness before opening/replaying the hosted checkout.
  const merchant = await refreshAccount(attempt.merchantId);
  const accountId = attempt.accountId.trim();

  if (
    !accountId ||
    merchant.environment !== attempt.environment ||
    merchant.accountId !== accountId ||
    !canCollect(merchant, config.mode)
  ) {
    await markDefinitiveFailure(attempt, kind);
    throw new ConflictException(
      "Merchant account is not ready to collect payments",
    );
  }

  const nowAfterRefresh = new Date();
  if (
    attempt.holdUntil &&
    attempt.holdUntil.getTime() <= nowAfterRefresh.getTime()
  ) {
    if (attempt.state === "CREATING") {
      await markExpiredBeforeOpen(attempt);
    }
    throw new ConflictException("Hold has expired");
  }

  if (
    attempt.state === "OPEN" &&
    attempt.expiresAt &&
    attempt.expiresAt.getTime() <= nowAfterRefresh.getTime()
  ) {
    throw new ConflictException("Checkout session has expired");
  }

  const body = checkoutBody({
    id: attempt.id,
    kind,
    publicId: attempt.publicId,
    gross: attempt.gross,
    fee: attempt.fee,
  });

  let session: CheckoutSessionResponse;
  try {
    session = await bachsDirectCheckoutRequest(
      "/v1/checkout-sessions",
      checkoutSessionResponseSchema,
      {
        accountId,
        key: attempt.id,
        body,
      },
    );
  } catch (error) {
    if (error instanceof BachsRequestError && error.outcome === "definitive") {
      await markDefinitiveFailure(attempt, kind);
    } else {
      await markUnknownForReconciliation(attempt.id);
    }
    throw error;
  }

  let expiresAt: Date;
  try {
    expiresAt = validateSessionEcho(session, attempt, new Date());
  } catch (error) {
    await markUnknownForReconciliation(attempt.id);
    throw error;
  }

  let updated: { count: number };
  try {
    updated = await db.checkoutAttempt.updateMany({
      where: {
        id: attempt.id,
        state: { in: ["CREATING", "OPEN"] },
      },
      data: {
        checkoutId: session.checkout_id,
        state: "OPEN",
        expiresAt,
      },
    });
  } catch (error) {
    // Provider succeeded, but persisting OPEN failed: best-effort mark UNKNOWN
    // (keeping openKey intact) and never return the unpersisted checkout URL.
    await markUnknownForReconciliation(attempt.id).catch(() => undefined);
    throw error;
  }

  if (updated.count === 0) {
    const latest = await db.checkoutAttempt.findUnique({
      where: { id: attempt.id },
    });
    if (latest?.state === "PAID" || latest?.state === "REVIEW") {
      throw new ConflictException("Checkout attempt has already been paid");
    }
    throw new ConflictException("Checkout attempt state changed concurrently");
  }

  return {
    paymentUrl: session.checkout_url,
    paymentReference: attempt.id,
  };
}
