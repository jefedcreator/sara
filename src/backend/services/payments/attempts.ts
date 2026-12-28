import crypto from "node:crypto";
import { Prisma, type CheckoutAttempt, type MerchantAccount } from "@prisma/client";
import { z } from "zod";
import { readBachsConfig } from "@/backend/services/bachs/config";
import { canCollect } from "@/backend/services/payments/readiness";
import { BadRequestException, ConflictException } from "@/utils/exceptions";
import type { PublicKind } from "@/utils/public-links";

export type CheckoutKind = Exclude<PublicKind, "receipt">;

export const CHECKOUT_KINDS = [
  "booking",
  "order",
  "invoice",
] as const satisfies readonly CheckoutKind[];

export const checkoutKindSchema = z.enum(CHECKOUT_KINDS);

export const ATTEMPT_STATES = [
  "CREATING",
  "OPEN",
  "UNKNOWN",
  "FAILED",
  "EXPIRED",
  "PAID",
  "REVIEW",
] as const;

export const attemptStateSchema = z.enum(ATTEMPT_STATES);
export type AttemptState = z.output<typeof attemptStateSchema>;

const REQUEST_KEY_CONTROL_PATTERN = /[\u0000-\u0020\u007f]/;
const MAX_REQUEST_KEY_LENGTH = 128;

export interface AttemptInput {
  merchant: MerchantAccount;
  kind: CheckoutKind | string;
  targetId: string;
  publicId: string;
  gross: Prisma.Decimal;
  fee: Prisma.Decimal;
  currency: string;
  requestKey?: string | null;
  digest: string;
  holdUntil?: Date | null;
  /** Optional current target gross price to reject stale/changed prices. */
  expectedGross?: Prisma.Decimal;
  /** Optional clock override for deterministic tests. */
  now?: Date;
}

export function buildOpenKey(
  merchantId: string,
  kind: CheckoutKind,
  targetId: string,
): string {
  return `${merchantId}:${kind}:${targetId}`;
}

export function computeAttemptDigest(input: {
  merchantId: string;
  accountId: string;
  environment: string;
  kind: CheckoutKind;
  targetId: string;
  publicId: string;
  gross: Prisma.Decimal;
  fee: Prisma.Decimal;
  currency: string;
}): string {
  const canonical = JSON.stringify({
    merchantId: input.merchantId,
    accountId: input.accountId,
    environment: input.environment,
    kind: input.kind,
    targetId: input.targetId,
    publicId: input.publicId,
    gross: input.gross.toFixed(2),
    fee: input.fee.toFixed(2),
    currency: input.currency.trim().toUpperCase(),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function assertMatchesExistingAttempt(
  existing: CheckoutAttempt,
  params: {
    kind: CheckoutKind;
    targetId: string;
    publicId: string;
    digest: string;
    gross: Prisma.Decimal;
    fee: Prisma.Decimal;
    currency: string;
  },
): void {
  if (
    existing.digest !== params.digest ||
    existing.kind !== params.kind ||
    existing.targetId !== params.targetId ||
    existing.publicId !== params.publicId ||
    existing.currency !== params.currency ||
    !existing.gross.eq(params.gross) ||
    !existing.fee.eq(params.fee)
  ) {
    throw new ConflictException(
      "Checkout request key was already used with different parameters",
    );
  }
}

function resolveRequestKey(rawKey: string | null | undefined): {
  key: string;
  clientSupplied: boolean;
} {
  // Drain-release compatibility: legacy clients that omit requestKey receive a
  // server-issued random key (cannot deduplicate two legacy requests; openKey
  // still prevents parallel active checkouts).
  if (rawKey === undefined || rawKey === null) {
    return {
      key: `legacy:${crypto.randomUUID()}`,
      clientSupplied: false,
    };
  }

  const trimmed = rawKey.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_REQUEST_KEY_LENGTH ||
    REQUEST_KEY_CONTROL_PATTERN.test(trimmed)
  ) {
    throw new BadRequestException("Invalid checkout request key");
  }

  return { key: trimmed, clientSupplied: true };
}

/**
 * Reserves a local `CheckoutAttempt` inside the caller's database transaction
 * before any outbound call to Bachs.
 *
 * - Looks up an idempotent retry by `[merchantId, requestKey]` before creating
 *   a new hold, reusing identical attempts and rejecting changed inputs (409).
 * - Stores `openKey` (`<merchantId>:<kind>:<targetId>`) while active to prevent
 *   parallel payment starts without sharing sessions between different payers.
 * - Rejects new issuance for non-NGN currencies, invalid kinds (including
 *   `receipt`), expired holds, revoked/unready accounts, or changed prices.
 */
export async function reserveAttempt(
  tx: Prisma.TransactionClient,
  input: AttemptInput,
): Promise<CheckoutAttempt> {
  const parsedKind = checkoutKindSchema.safeParse(input.kind);
  if (!parsedKind.success) {
    throw new BadRequestException(
      "Checkout kind must be booking, order, or invoice",
    );
  }
  const kind = parsedKind.data;

  const targetId = input.targetId.trim();
  const publicId = input.publicId.trim();
  const digest = input.digest.trim();
  if (!targetId || !publicId || !digest) {
    throw new BadRequestException(
      "targetId, publicId, and digest are required",
    );
  }

  const normalizedCurrency = input.currency.trim().toUpperCase();
  const { key: requestKey, clientSupplied } = resolveRequestKey(
    input.requestKey,
  );

  // Look up a retry before creating a new hold.
  if (clientSupplied) {
    const existing = await tx.checkoutAttempt.findUnique({
      where: {
        merchantId_requestKey: {
          merchantId: input.merchant.id,
          requestKey,
        },
      },
    });
    if (existing) {
      assertMatchesExistingAttempt(existing, {
        kind,
        targetId,
        publicId,
        digest,
        gross: input.gross,
        fee: input.fee,
        currency: normalizedCurrency,
      });
      return existing;
    }
  }

  // Reject non-NGN without conversion.
  if (normalizedCurrency !== "NGN") {
    throw new BadRequestException("Only NGN checkouts are supported");
  }

  // Validate monetary bounds.
  if (
    !input.gross.isFinite() ||
    input.gross.lte(0) ||
    input.gross.decimalPlaces() > 2 ||
    !input.fee.isFinite() ||
    input.fee.lt(0) ||
    input.fee.decimalPlaces() > 2 ||
    input.fee.gte(input.gross)
  ) {
    throw new BadRequestException("Invalid checkout price or platform fee");
  }

  // Reject changed price.
  if (input.expectedGross !== undefined && !input.gross.eq(input.expectedGross)) {
    throw new ConflictException("Checkout price has changed");
  }

  // Reject expired holds.
  const now = input.now ?? new Date();
  if (input.holdUntil && input.holdUntil.getTime() <= now.getTime()) {
    throw new ConflictException("Hold has expired");
  }

  // Reject revoked, unready, or wrong-environment merchant accounts.
  const config = readBachsConfig();
  if (input.merchant.environment !== config.environment) {
    throw new ConflictException(
      "Merchant account belongs to a different Bachs environment",
    );
  }

  const accountId = input.merchant.accountId?.trim();
  if (!accountId || !canCollect(input.merchant, config.mode)) {
    throw new ConflictException(
      "Merchant account is not ready to collect payments",
    );
  }

  const openKey = buildOpenKey(input.merchant.id, kind, targetId);

  // Use INSERT ... ON CONFLICT DO NOTHING so unique conflicts never abort the
  // enclosing PostgreSQL transaction (25P02).
  const inserted = await tx.checkoutAttempt.createMany({
    data: [
      {
        merchantId: input.merchant.id,
        accountId,
        environment: input.merchant.environment,
        kind,
        targetId,
        publicId,
        requestKey,
        digest,
        gross: input.gross,
        fee: input.fee,
        currency: "NGN",
        state: "CREATING",
        holdUntil: input.holdUntil ?? null,
        openKey,
      },
    ],
    skipDuplicates: true,
  });

  if (inserted.count === 1) {
    const created = await tx.checkoutAttempt.findUnique({
      where: {
        merchantId_requestKey: {
          merchantId: input.merchant.id,
          requestKey,
        },
      },
    });
    if (!created) {
      throw new ConflictException("Failed to load reserved checkout attempt");
    }
    return created;
  }

  // Conflict occurred without aborting the transaction: if a concurrent retry
  // with the same client requestKey won the race, verify its digest and reuse.
  if (clientSupplied) {
    const winner = await tx.checkoutAttempt.findUnique({
      where: {
        merchantId_requestKey: {
          merchantId: input.merchant.id,
          requestKey,
        },
      },
    });
    if (winner) {
      assertMatchesExistingAttempt(winner, {
        kind,
        targetId,
        publicId,
        digest,
        gross: input.gross,
        fee: input.fee,
        currency: normalizedCurrency,
      });
      return winner;
    }
  }

  // Otherwise another independent request owns the active openKey.
  throw new ConflictException(
    "An active checkout attempt already exists for this item",
  );
}
