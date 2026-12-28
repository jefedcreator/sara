import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/server/db";
import type { BachsEnvironment } from "./config";

export const BACHS_EVENT_SOURCES = ["connect", "all"] as const;

export const BACHS_SUBSCRIBED_EVENTS = [
  "account.updated",
  "capability.updated",
  "checkout.completed",
  "checkout.expired",
  "collection.succeeded",
  "collection.failed",
  "collection.underpaid",
  "payout.paid",
  "payout.failed",
  "refund.created",
  "refund.paid",
  "refund.succeeded",
  "refund.failed",
  "dispute.created",
  "dispute.updated",
  "dispute.won",
  "dispute.lost",
  "dispute.closed",
  "dispute.alert.created",
] as const;

export type BachsSubscribedEventType = (typeof BACHS_SUBSCRIBED_EVENTS)[number];

export const PAYMENT_EVENT_STATE = {
  PENDING: "PENDING",
  REVIEW: "REVIEW",
} as const;

export type PaymentEventState =
  (typeof PAYMENT_EVENT_STATE)[keyof typeof PAYMENT_EVENT_STATE];

export class BachsInvalidJsonError extends Error {
  constructor(message = "Invalid Bachs webhook JSON payload") {
    super(message);
    this.name = "BachsInvalidJsonError";
  }
}

export class BachsEventPersistenceError extends Error {
  constructor(message = "Failed to persist Bachs webhook event") {
    super(message);
    this.name = "BachsEventPersistenceError";
  }
}

// --- Shared field validators ---

const nonEmptyString = z.string().trim().min(1);
const amountString = z.string().regex(/^\d+(?:\.\d{1,2})?$/);
const nullableId = z
  .string()
  .nullable()
  .optional()
  .transform((value) => {
    if (value === null || value === undefined) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  });
const nullableString = z
  .string()
  .nullable()
  .optional()
  .transform((value) => {
    if (value === null || value === undefined) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  });
const nullableBoolean = z
  .boolean()
  .nullable()
  .optional()
  .transform((value) => value ?? null);
const nullableAmount = amountString
  .nullable()
  .optional()
  .transform((value) => value ?? null);
const nullableTimestamp = z
  .union([nonEmptyString, z.number().finite()])
  .nullable()
  .optional()
  .transform((value) => value ?? null);

// --- Persisted sanitized facts schemas (shared with Tasks 9–11) ---

export const accountUpdatedFactsSchema = z.object({
  kind: z.literal("account.updated"),
  accountId: nonEmptyString,
  status: z.string().nullable(),
  payoutsEnabled: z.boolean().nullable(),
  chargesEnabled: z.boolean().nullable(),
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const capabilityUpdatedFactsSchema = z.object({
  kind: z.literal("capability.updated"),
  accountId: nonEmptyString,
  capability: z.string().nullable(),
  status: z.string().nullable(),
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const checkoutEventFactsSchema = z.object({
  kind: z.enum(["checkout.completed", "checkout.expired"]),
  checkoutId: z.string().nullable(),
  chargeId: z.string().nullable(),
  reference: z.string().nullable(),
  status: z.string().nullable(),
  paymentStatus: z.string().nullable(),
  currency: z.string().nullable(),
  amount: amountString.nullable(),
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const collectionSucceededFactsSchema = z.object({
  kind: z.literal("collection.succeeded"),
  chargeId: z.string().nullable(),
  checkoutId: z.string().nullable(),
  reference: z.string().nullable(),
  status: z.literal("SUCCEEDED"),
  currency: nonEmptyString,
  amount: amountString,
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const collectionIssueFactsSchema = z.object({
  kind: z.enum(["collection.failed", "collection.underpaid"]),
  chargeId: z.string().nullable(),
  checkoutId: z.string().nullable(),
  reference: z.string().nullable(),
  status: nonEmptyString,
  currency: nonEmptyString,
  amount: amountString,
  expectedAmount: amountString.nullable(),
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const payoutEventFactsSchema = z.object({
  kind: z.enum(["payout.paid", "payout.failed"]),
  payoutId: z.string().nullable(),
  reference: z.string().nullable(),
  status: nonEmptyString,
  currency: nonEmptyString,
  amount: amountString,
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const refundEventFactsSchema = z.object({
  kind: z.literal("refund"),
  eventType: z.enum([
    "refund.created",
    "refund.paid",
    "refund.succeeded",
    "refund.failed",
  ]),
  refundId: z.string().nullable(),
  chargeId: z.string().nullable(),
  reference: z.string().nullable(),
  status: z.string().nullable(),
  currency: nonEmptyString,
  amount: amountString,
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const disputeEventFactsSchema = z.object({
  kind: z.literal("dispute"),
  eventType: z.enum([
    "dispute.created",
    "dispute.updated",
    "dispute.won",
    "dispute.lost",
    "dispute.closed",
    "dispute.alert.created",
  ]),
  disputeId: z.string().nullable(),
  chargeId: z.string().nullable(),
  reference: z.string().nullable(),
  status: z.string().nullable(),
  currency: z.string().nullable(),
  amount: amountString.nullable(),
  dueAt: z.union([z.string(), z.number()]).nullable(),
  occurredAt: z.union([z.string(), z.number()]).nullable(),
});

export const reviewEventFactsSchema = z.object({
  kind: z.literal("review"),
  reason: nonEmptyString,
  eventId: z.string().nullable(),
  eventType: z.string().nullable(),
  accountId: z.string().nullable(),
  issuePaths: z.array(z.string()),
});

export const paymentEventFactsSchema = z.discriminatedUnion("kind", [
  accountUpdatedFactsSchema,
  capabilityUpdatedFactsSchema,
  checkoutEventFactsSchema,
  collectionSucceededFactsSchema,
  collectionIssueFactsSchema,
  payoutEventFactsSchema,
  refundEventFactsSchema,
  disputeEventFactsSchema,
  reviewEventFactsSchema,
]);

export type PaymentEventFacts = z.output<typeof paymentEventFactsSchema>;

// --- Inbound Bachs Connect webhook envelope schemas ---

const baseEnvelope = {
  id: nonEmptyString,
  account: nonEmptyString,
  created_at: nullableTimestamp,
  created: nullableTimestamp,
};

const accountUpdatedInboundSchema = z.object({
  ...baseEnvelope,
  type: z.literal("account.updated"),
  data: z.object({
    status: nullableString,
    state: nullableString,
    payouts_enabled: nullableBoolean,
    charges_enabled: nullableBoolean,
    updated_at: nullableTimestamp,
  }),
});

const capabilityUpdatedInboundSchema = z.object({
  ...baseEnvelope,
  type: z.literal("capability.updated"),
  data: z.object({
    capability: nullableString,
    name: nullableString,
    id: nullableId,
    status: nullableString,
    updated_at: nullableTimestamp,
  }),
});

const checkoutInboundSchema = z.object({
  ...baseEnvelope,
  type: z.enum(["checkout.completed", "checkout.expired"]),
  data: z.object({
    checkout_id: nullableId,
    id: nullableId,
    charge_id: nullableId,
    reference: nullableId,
    status: nullableString,
    payment_status: nullableString,
    currency: nullableString,
    amount: nullableAmount,
    completed_at: nullableTimestamp,
    expires_at: nullableTimestamp,
    created_at: nullableTimestamp,
  }),
});

const collectionSucceededInboundSchema = z.object({
  ...baseEnvelope,
  type: z.literal("collection.succeeded"),
  data: z.object({
    charge_id: nullableId,
    checkout_id: nullableId,
    reference: nullableId,
    status: z.literal("SUCCEEDED"),
    currency: nonEmptyString,
    amount: amountString,
    paid_at: nullableTimestamp,
    created_at: nullableTimestamp,
  }),
});

const collectionIssueInboundSchema = z.object({
  ...baseEnvelope,
  type: z.enum(["collection.failed", "collection.underpaid"]),
  data: z.object({
    charge_id: nullableId,
    checkout_id: nullableId,
    reference: nullableId,
    status: nonEmptyString,
    currency: nonEmptyString,
    amount: amountString,
    expected_amount: nullableAmount,
    paid_at: nullableTimestamp,
    failed_at: nullableTimestamp,
    created_at: nullableTimestamp,
  }),
});

const payoutInboundSchema = z.object({
  ...baseEnvelope,
  type: z.enum(["payout.paid", "payout.failed"]),
  data: z.object({
    payout_id: nullableId,
    id: nullableId,
    reference: nullableId,
    status: nonEmptyString,
    currency: nonEmptyString,
    amount: amountString,
    paid_at: nullableTimestamp,
    failed_at: nullableTimestamp,
    created_at: nullableTimestamp,
  }),
});

const refundInboundSchema = z.object({
  ...baseEnvelope,
  type: z.enum([
    "refund.created",
    "refund.paid",
    "refund.succeeded",
    "refund.failed",
  ]),
  data: z.object({
    refund_id: nullableId,
    id: nullableId,
    charge_id: nullableId,
    reference: nullableId,
    status: nullableString,
    currency: nonEmptyString,
    amount: amountString,
    created_at: nullableTimestamp,
    updated_at: nullableTimestamp,
  }),
});

const disputeInboundSchema = z.object({
  ...baseEnvelope,
  type: z.enum([
    "dispute.created",
    "dispute.updated",
    "dispute.won",
    "dispute.lost",
    "dispute.closed",
    "dispute.alert.created",
  ]),
  data: z.object({
    dispute_id: nullableId,
    id: nullableId,
    charge_id: nullableId,
    reference: nullableId,
    status: nullableString,
    currency: nullableString,
    amount: nullableAmount,
    due_at: nullableTimestamp,
    created_at: nullableTimestamp,
    updated_at: nullableTimestamp,
  }),
});

const SUBSCRIBED_EVENT_SET = new Set<string>(BACHS_SUBSCRIBED_EVENTS);

function readBachsEnvironment(
  source: Record<string, string | undefined> = process.env,
): BachsEnvironment {
  const raw = source.BACHS_ENV?.trim();
  if (!raw || raw === "sandbox") return "sandbox";
  if (raw === "live") return "live";
  throw new Error(
    `Invalid BACHS_ENV "${raw}": expected "sandbox" or "live"`,
  );
}

function readOptionalIdentifier(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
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

interface ParsedEventRecord {
  eventId: string;
  accountId: string | null;
  eventType: string;
  state: PaymentEventState;
  reason: string | null;
  facts: PaymentEventFacts;
}

function buildReviewRecord(params: {
  raw: Buffer;
  eventId: string | null;
  eventType: string | null;
  accountId: string | null;
  reason: string;
  issuePaths?: string[];
}): ParsedEventRecord {
  const syntheticId =
    params.eventId ??
    `missing-id:${createHash("sha256").update(params.raw).digest("hex")}`;

  return {
    eventId: syntheticId,
    accountId: params.accountId,
    eventType: params.eventType ?? "unknown",
    state: PAYMENT_EVENT_STATE.REVIEW,
    reason: params.reason,
    facts: {
      kind: "review",
      reason: params.reason,
      eventId: params.eventId,
      eventType: params.eventType,
      accountId: params.accountId,
      issuePaths: params.issuePaths ?? [],
    },
  };
}

function parseInboundEnvelope(
  raw: Buffer,
  payload: Record<string, unknown>,
): ParsedEventRecord {
  const eventId = readOptionalIdentifier(payload, "id");
  const eventType = readOptionalIdentifier(payload, "type");
  const accountId = readOptionalIdentifier(payload, "account");

  if (!eventId) {
    return buildReviewRecord({
      raw,
      eventId,
      eventType,
      accountId,
      reason: "missing_event_id",
    });
  }

  if (!eventType) {
    return buildReviewRecord({
      raw,
      eventId,
      eventType,
      accountId,
      reason: "missing_event_type",
    });
  }

  if (!SUBSCRIBED_EVENT_SET.has(eventType)) {
    return buildReviewRecord({
      raw,
      eventId,
      eventType,
      accountId,
      reason: "unknown_event_type",
    });
  }

  if (!accountId) {
    return buildReviewRecord({
      raw,
      eventId,
      eventType,
      accountId,
      reason: "missing_account_id",
    });
  }

  const envelopeOccurredAt = (
    env: { created_at: string | number | null; created: string | number | null },
  ) => env.created_at ?? env.created ?? null;

  switch (eventType as BachsSubscribedEventType) {
    case "account.updated": {
      const parsed = accountUpdatedInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: "account.updated",
          accountId: account,
          status: data.status ?? data.state ?? null,
          payoutsEnabled: data.payouts_enabled,
          chargesEnabled: data.charges_enabled,
          occurredAt: data.updated_at ?? envelopeOccurredAt(parsed.data),
        },
      };
    }

    case "capability.updated": {
      const parsed = capabilityUpdatedInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: "capability.updated",
          accountId: account,
          capability: data.capability ?? data.name ?? data.id ?? null,
          status: data.status,
          occurredAt: data.updated_at ?? envelopeOccurredAt(parsed.data),
        },
      };
    }

    case "checkout.completed":
    case "checkout.expired": {
      const parsed = checkoutInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: parsed.data.type,
          checkoutId: data.checkout_id ?? data.id ?? null,
          chargeId: data.charge_id,
          reference: data.reference,
          status: data.status,
          paymentStatus: data.payment_status,
          currency: data.currency,
          amount: data.amount,
          occurredAt:
            data.completed_at ??
            data.expires_at ??
            data.created_at ??
            envelopeOccurredAt(parsed.data),
        },
      };
    }

    case "collection.succeeded": {
      const parsed = collectionSucceededInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: "collection.succeeded",
          chargeId: data.charge_id,
          checkoutId: data.checkout_id,
          reference: data.reference,
          status: data.status,
          currency: data.currency,
          amount: data.amount,
          occurredAt:
            data.paid_at ?? data.created_at ?? envelopeOccurredAt(parsed.data),
        },
      };
    }

    case "collection.failed":
    case "collection.underpaid": {
      const parsed = collectionIssueInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: parsed.data.type,
          chargeId: data.charge_id,
          checkoutId: data.checkout_id,
          reference: data.reference,
          status: data.status,
          currency: data.currency,
          amount: data.amount,
          expectedAmount: data.expected_amount,
          occurredAt:
            data.failed_at ??
            data.paid_at ??
            data.created_at ??
            envelopeOccurredAt(parsed.data),
        },
      };
    }

    case "payout.paid":
    case "payout.failed": {
      const parsed = payoutInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: parsed.data.type,
          payoutId: data.payout_id ?? data.id ?? null,
          reference: data.reference,
          status: data.status,
          currency: data.currency,
          amount: data.amount,
          occurredAt:
            data.paid_at ??
            data.failed_at ??
            data.created_at ??
            envelopeOccurredAt(parsed.data),
        },
      };
    }

    case "refund.created":
    case "refund.paid":
    case "refund.succeeded":
    case "refund.failed": {
      const parsed = refundInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: "refund",
          eventType: parsed.data.type,
          refundId: data.refund_id ?? data.id ?? null,
          chargeId: data.charge_id,
          reference: data.reference,
          status: data.status,
          currency: data.currency,
          amount: data.amount,
          occurredAt:
            data.updated_at ??
            data.created_at ??
            envelopeOccurredAt(parsed.data),
        },
      };
    }

    case "dispute.created":
    case "dispute.updated":
    case "dispute.won":
    case "dispute.lost":
    case "dispute.closed":
    case "dispute.alert.created": {
      const parsed = disputeInboundSchema.safeParse(payload);
      if (!parsed.success) {
        return buildReviewRecord({
          raw,
          eventId,
          eventType,
          accountId,
          reason: "invalid_event_payload",
          issuePaths: parsed.error.issues.map((i) => i.path.join(".")),
        });
      }
      const { id, account, data } = parsed.data;
      return {
        eventId: id,
        accountId: account,
        eventType: parsed.data.type,
        state: PAYMENT_EVENT_STATE.PENDING,
        reason: null,
        facts: {
          kind: "dispute",
          eventType: parsed.data.type,
          disputeId: data.dispute_id ?? data.id ?? null,
          chargeId: data.charge_id,
          reference: data.reference,
          status: data.status,
          currency: data.currency,
          amount: data.amount,
          dueAt: data.due_at,
          occurredAt:
            data.updated_at ??
            data.created_at ??
            envelopeOccurredAt(parsed.data),
        },
      };
    }
  }
}

/**
 * Parses a verified Bachs Connect webhook body and durably persists ONLY
 * allowlisted sanitized facts into `PaymentEvent`.
 *
 * - Throws `BachsInvalidJsonError` if `raw` is not a valid JSON object.
 * - Persists validly signed unknown shapes, missing identifiers, or malformed
 *   event payloads as allowlisted `REVIEW` records (never storing raw bodies
 *   or sender account numbers).
 * - Treats duplicate `[environment, eventId]` inserts (`P2002`) as idempotent.
 * - Throws `BachsEventPersistenceError` on transient database failures.
 */
export async function ingest(raw: Buffer): Promise<void> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new BachsInvalidJsonError();
  }

  if (
    typeof decoded !== "object" ||
    decoded === null ||
    Array.isArray(decoded)
  ) {
    throw new BachsInvalidJsonError();
  }

  const environment = readBachsEnvironment();
  const record = parseInboundEnvelope(raw, decoded as Record<string, unknown>);

  try {
    await db.paymentEvent.create({
      data: {
        environment,
        eventId: record.eventId,
        accountId: record.accountId,
        eventType: record.eventType,
        facts: record.facts as Prisma.InputJsonValue,
        state: record.state,
        reason: record.reason,
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return;
    }
    throw new BachsEventPersistenceError();
  }
}
