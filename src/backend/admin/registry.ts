import { nameKey } from "@/backend/services/customer/normalize";
import { db } from "@/server/db";
import { ForbiddenException } from "@/utils/exceptions";
import { type AdminRegistry, type ResourceHooks, resolveRegistry } from "./kit/policy";
import type { ResolvedRegistry } from "./kit/types";

// Spec §7.2, the Sara table: what /api/admin exposes, and why anything isn't.
// A Prisma model that is neither listed here nor excluded fails registry.test.
// Fields matching the secret pattern (the Google Calendar tokens on a
// business, `token` on a chat link, the Auth.js account tokens, a session's
// `sessionToken`) are hidden by the kit itself, so nothing here lists them.

const TOTALS_NOTE = "Totals aren't recomputed from lines or payments.";
const PROVIDER_PAYMENT_METHODS = new Set(["BACHS", "PAYSTACK", "STRIPE"]);
const RECEIPT_IDENTITY_FIELDS = [
  "businessId",
  "paymentId",
  "paymentMethod",
  "receiptNumber",
  "publicId",
  "slug",
] as const;

function isProviderPaymentMethod(value: unknown): boolean {
  return typeof value === "string" && PROVIDER_PAYMENT_METHODS.has(value);
}

function isProviderPaymentReference(value: unknown): boolean {
  return typeof value === "string" && value.startsWith("bachs:");
}

function isProviderPaymentRow(row: Record<string, unknown> | null): boolean {
  if (!row) return false;
  return (
    isProviderPaymentMethod(row.method) ||
    isProviderPaymentReference(row.reference)
  );
}

async function isLinkedToProviderPayment(paymentId: unknown): Promise<boolean> {
  if (typeof paymentId !== "string" || paymentId.length === 0) return false;
  const payment = await db.payment.findUnique({
    where: { id: paymentId },
    select: { method: true, reference: true },
  });
  return isProviderPaymentRow(payment as Record<string, unknown> | null);
}

const guardPaymentWrite: NonNullable<ResourceHooks["guardWrite"]> = ({
  mode,
  before,
  body,
}) => {
  if (mode === "create") {
    if (
      body &&
      (isProviderPaymentMethod(body.method) ||
        isProviderPaymentReference(body.reference))
    ) {
      throw new ForbiddenException("Provider payments can't be created here");
    }
    return;
  }

  if (mode === "update") {
    if (isProviderPaymentRow(before)) {
      throw new ForbiddenException("Provider payments can't be changed here");
    }
    if (
      body &&
      (isProviderPaymentMethod(body.method) ||
        isProviderPaymentReference(body.reference))
    ) {
      throw new ForbiddenException(
        "Payments can't be switched to a provider method here",
      );
    }
    return;
  }

  if (isProviderPaymentRow(before)) {
    throw new ForbiddenException("Provider payments can't be deleted here");
  }
};

const guardReceiptWrite: NonNullable<ResourceHooks["guardWrite"]> = async ({
  mode,
  before,
  body,
}) => {
  if (mode === "create") {
    if (
      body &&
      (isProviderPaymentMethod(body.paymentMethod) ||
        (await isLinkedToProviderPayment(body.paymentId)))
    ) {
      throw new ForbiddenException(
        "Provider-backed receipts can't be created here",
      );
    }
    return;
  }

  const beforeProviderBacked =
    (before !== null && isProviderPaymentMethod(before.paymentMethod)) ||
    (await isLinkedToProviderPayment(before?.paymentId));

  if (mode === "delete") {
    if (beforeProviderBacked) {
      throw new ForbiddenException(
        "Provider-backed receipts can't be deleted here",
      );
    }
    return;
  }

  if (!body) return;

  if (beforeProviderBacked) {
    for (const field of RECEIPT_IDENTITY_FIELDS) {
      if (body[field] !== undefined && body[field] !== before?.[field]) {
        throw new ForbiddenException(
          "Provider-backed receipt identities can't be changed here",
        );
      }
    }
    return;
  }

  if (
    isProviderPaymentMethod(body.paymentMethod) ||
    (body.paymentId !== undefined &&
      body.paymentId !== before?.paymentId &&
      (await isLinkedToProviderPayment(body.paymentId)))
  ) {
    throw new ForbiddenException(
      "Receipts can't be linked to provider payments here",
    );
  }
};

/**
 * Keeps `Customer.nameKey` in step with `name`. Sara writes the key whenever
 * it writes a name, and customer matching reads it, so a name written here
 * without it would stop matching. Applies only when the body sets `name`.
 */
function setNameKey(data: Record<string, unknown>): Record<string, unknown> {
  return typeof data.name === "string"
    ? { ...data, nameKey: nameKey(data.name) }
    : data;
}

export const adminRegistry: AdminRegistry = {
  product: "sara",
  resources: [
    {
      key: "users",
      model: "User",
      group: "People",
      title: "email",
    },
    {
      key: "businesses",
      model: "Business",
      group: "Businesses",
      title: "name",
    },
    {
      key: "business-hours",
      model: "BusinessHours",
      group: "Businesses",
      title: "dayOfWeek",
    },
    {
      key: "business-closures",
      model: "BusinessClosure",
      group: "Businesses",
      title: "date",
    },
    {
      key: "services",
      model: "Service",
      group: "Catalogue",
      title: "name",
    },
    {
      key: "products",
      model: "Product",
      group: "Catalogue",
      title: "name",
    },
    {
      key: "product-options",
      model: "ProductOption",
      group: "Catalogue",
      title: "name",
    },
    {
      key: "gallery-items",
      model: "GalleryItem",
      group: "Catalogue",
      title: "url",
    },
    {
      key: "customers",
      model: "Customer",
      group: "Customers",
      title: "name",
      readOnly: ["nameKey"],
      hooks: { beforeWrite: setNameKey },
    },
    {
      key: "bookings",
      model: "Booking",
      group: "Sales",
      title: "clientName",
    },
    {
      key: "invoices",
      model: "Invoice",
      group: "Sales",
      title: "invoiceNumber",
      note: TOTALS_NOTE,
    },
    {
      key: "invoice-lines",
      model: "InvoiceLine",
      group: "Sales",
      title: "name",
      note: TOTALS_NOTE,
    },
    {
      key: "receipts",
      model: "Receipt",
      group: "Sales",
      title: "receiptNumber",
      note: TOTALS_NOTE,
      hooks: { guardWrite: guardReceiptWrite },
    },
    {
      key: "receipt-lines",
      model: "ReceiptLine",
      group: "Sales",
      title: "name",
      note: TOTALS_NOTE,
    },
    {
      key: "orders",
      model: "Order",
      group: "Sales",
      title: "clientName",
      note: TOTALS_NOTE,
    },
    {
      key: "order-lines",
      model: "OrderLine",
      group: "Sales",
      title: "name",
      note: TOTALS_NOTE,
    },
    {
      key: "payments",
      model: "Payment",
      group: "Sales",
      title: "clientName",
      note: "Offline payments only. Provider payments can't be created, edited or deleted here.",
      hooks: { guardWrite: guardPaymentWrite },
    },
    {
      key: "chat-identities",
      model: "ChatIdentity",
      group: "Chat",
      title: "externalId",
    },
    {
      key: "chat-sessions",
      model: "ChatSession",
      group: "Chat",
      title: "state",
      note: "Live chat state. Editing it changes what Sara does next in that chat.",
    },
    {
      key: "chat-link-tokens",
      model: "ChatLinkToken",
      group: "Sign-in",
      title: "externalId",
      signIn: true,
    },
    {
      key: "accounts",
      model: "Account",
      group: "Sign-in",
      title: "provider",
      signIn: true,
      hidden: ["session_state"],
    },
    {
      key: "sessions",
      model: "Session",
      group: "Sign-in",
      title: "userId",
      signIn: true,
    },
  ],
  excluded: {
    AssistantConversation: "Internal scoped conversation memory and execution leases.",
    AssistantTurn: "Private conversation records and durable request replay results.",
    AssistantAction: "Immutable approvals must use the scoped assistant lifecycle.",
    AssistantUsage: "Internal request accounting; not an owner-facing usage screen.",
    AssistantDailyUsage: "Atomic quota counters must only change through reservations.",
    CheckoutAttempt: "Durable checkout attempts are managed by the payments lifecycle.",
    MerchantAccount: "Connected Bachs merchant accounts are managed by the payments lifecycle.",
    PaymentEffect: "Durable post-payment side-effect jobs must not be edited.",
    PaymentEvent: "Durable provider webhook events and processing leases must not be edited.",
    ProcessedChatMessage: "Durable provider replay claims must not be edited.",
    VerificationToken: "Sign-in tokens with no single id.",
  },
};

export const resolvedAdmin: ResolvedRegistry = resolveRegistry(adminRegistry);
