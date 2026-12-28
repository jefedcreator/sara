import crypto from "node:crypto";
import { holdExpiresFrom, isSerializationFailure } from "@/backend/services/booking/conflicts";
import { withSerializable } from "@/backend/services/assistant/transaction";
import type { Effect } from "@/backend/services/assistant/types";
import { openCheckout } from "@/backend/services/bachs/checkout";
import { readBachsConfig } from "@/backend/services/bachs/config";
import { feeFor } from "@/backend/services/bachs/money";
import { customerService } from "@/backend/services/customer";
import { emailService } from "@/backend/services/email";
import type { ResolvedLine } from "@/backend/services/lines";
import { reserveAttempt } from "@/backend/services/payments/attempts";
import { canCollect } from "@/backend/services/payments/readiness";
import { optionLabel } from "@/utils/labels";
import {
  availableStock,
  returnStock,
  takeStock,
} from "@/backend/services/product/stock";
import { db } from "@/server/db";
import { publicLink } from "@/server/share";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@/utils/exceptions";
import {
  Prisma,
  type Order,
  type OrderLine,
  type OrderStatus,
  type PaymentMethod,
} from "@prisma/client";

export type CheckoutInput = {
  productSlug: string;
  optionId: string;
  quantity: number;
  fulfilment: "DELIVERY" | "PICKUP";
  deliveryAddress?: string | null;
  clientName: string;
  clientPhone: string;
  clientEmail?: string | null;
  requestKey?: string;
};

/** The owner's list never sees an unpaid checkout. */
export type OrderListStatus = Exclude<OrderStatus, "AWAITING_PAYMENT">;

/** OPEN is the "to send out" queue: new and ready orders together. */
export type OrderListFilter = OrderListStatus | "OPEN";

export type OrderListOptions = {
  status?: OrderListFilter;
  page: number;
  size: number;
};

export type OrderStatusChange = "READY" | "COMPLETED" | "CANCELLED";

export type OrderFulfilmentInput = {
  fulfilment: "DELIVERY" | "PICKUP";
  deliveryAddress?: string | null;
};

/** The receipt facts an in-person sale needs to become an order. */
export type ReceiptSale = {
  id: string;
  businessId: string;
  customerId: string | null;
  currency: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  amountPaid: number;
  paymentMethod: PaymentMethod | null;
  lines: ResolvedLine[];
};

/** Everything a paid-for order needs that does not depend on where it came from. */
type PaidOrderInput = {
  businessId: string;
  customerId: string | null;
  source: "RECEIPT" | "INVOICE";
  status: "NEW" | "COMPLETED";
  fulfilment: "DELIVERY" | "PICKUP";
  deliveryAddress: string | null;
  currency: string;
  clientName: string;
  clientPhone: string | null;
  clientEmail: string | null;
  invoiceId?: string;
  receiptId?: string;
  lines: ResolvedLine[];
};

/** The row an order list, an order page and every update returns. */
const orderSummaryInclude = {
  lines: { orderBy: { id: "asc" } },
  customer: { select: { id: true, name: true, phone: true, email: true } },
  invoice: { select: { id: true, publicId: true, invoiceNumber: true } },
  receipt: { select: { id: true, publicId: true, receiptNumber: true } },
} satisfies Prisma.OrderInclude;

/** The extra facts changing a status or fulfilment needs, never returned. */
const orderActionInclude = {
  ...orderSummaryInclude,
  business: {
    select: { name: true, email: true, address: true, deliveryFee: true },
  },
} satisfies Prisma.OrderInclude;

export type OrderSummary = Order & {
  lines: OrderLine[];
  customer: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
  } | null;
  invoice: {
    id: string;
    publicId: string;
    invoiceNumber: string;
  } | null;
  receipt: {
    id: string;
    publicId: string;
    receiptNumber: string;
  } | null;
};

/**
 * The owner may only move an order forward. A paid order can be completed
 * directly (some orders are handed over without a separate ready step), but
 * nothing reopens once it is completed or cancelled, and an unpaid checkout is
 * never managed by hand.
 */
const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatusChange[]> = {
  AWAITING_PAYMENT: [],
  NEW: ["READY", "COMPLETED", "CANCELLED"],
  READY: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

const STATUS_WORD: Record<OrderStatus, string> = {
  AWAITING_PAYMENT: "awaiting payment",
  NEW: "new",
  READY: "ready",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};

const STATUS_ACTION_WORD: Record<OrderStatusChange, string> = {
  READY: "ready",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
};

const EMAIL_KIND: Record<OrderStatusChange, "ready" | "completed" | "cancelled"> =
  {
    READY: "ready",
    COMPLETED: "completed",
    CANCELLED: "cancelled",
  };

const UNAVAILABLE = "This product is no longer available";
const PAYMENT_SETUP =
  "This business has not set up payment processing. Please contact the service provider.";
const RETRY_CONFLICT = "Those items were just taken. Please try again.";

const NOT_OFFERED = {
  DELIVERY: "This business doesn't offer delivery",
  PICKUP: "This business doesn't offer pickup",
} as const;

/**
 * The next order number for a business: ORD-1001, then upward, following the
 * invoice-number pattern. Unpaid checkouts have no number yet, so look at the
 * newest numbered order rather than the newest order.
 */
export async function nextOrderNumber(
  client: Prisma.TransactionClient,
  businessId: string,
): Promise<string> {
  const lastOrder = await client.order.findFirst({
    where: { businessId, orderNumber: { not: null } },
    orderBy: { createdAt: "desc" },
    select: { orderNumber: true },
  });

  let next = 1001;
  const last = lastOrder?.orderNumber;

  if (last?.startsWith("ORD-")) {
    const parsed = parseInt(last.slice("ORD-".length), 10);
    if (!Number.isNaN(parsed)) next = parsed + 1;
  }

  return `ORD-${next}`;
}

/** A slug no other order has, in the shape startCheckout uses. */
async function uniqueOrderSlug(
  client: Prisma.TransactionClient,
  businessId: string,
): Promise<string> {
  const business = await client.business.findUnique({
    where: { id: businessId },
    select: { slug: true },
  });
  const baseSlug = `${business?.slug ?? "order"}-${Date.now().toString(36)}`;
  let slug = baseSlug;
  for (let attempts = 0; attempts < 10; attempts++) {
    const existing = await client.order.findUnique({ where: { slug } });
    if (!existing) break;
    slug = `${baseSlug}-${Math.random().toString(36).substring(2, 7)}`;
  }
  return slug;
}

/**
 * Write an order for money that has already been taken: number it, take the
 * stock out and record the product lines. Must run inside the caller's
 * transaction so the order and the stock change together.
 */
async function placePaidOrder(
  client: Prisma.TransactionClient,
  input: PaidOrderInput,
): Promise<Order> {
  const productLines = input.lines.filter((line) => line.productOptionId);
  const subtotal = productLines.reduce((sum, line) => sum + line.total, 0);
  const now = new Date();

  const stock = await takeStock(
    client,
    productLines.map((line) => ({
      productOptionId: line.productOptionId!,
      quantity: line.quantity,
    })),
  );
  const orderNumber = await nextOrderNumber(client, input.businessId);
  const slug = await uniqueOrderSlug(client, input.businessId);

  return client.order.create({
    data: {
      slug,
      businessId: input.businessId,
      customerId: input.customerId,
      orderNumber,
      status: input.status,
      source: input.source,
      fulfilment: input.fulfilment,
      deliveryAddress:
        input.fulfilment === "DELIVERY" ? input.deliveryAddress : null,
      deliveryFee: 0,
      subtotal,
      total: subtotal,
      currency: input.currency,
      oversold: stock.short,
      invoiceId: input.invoiceId ?? null,
      receiptId: input.receiptId ?? null,
      clientName: input.clientName,
      clientPhone: input.clientPhone,
      clientEmail: input.clientEmail,
      paidAt: now,
      completedAt: input.status === "COMPLETED" ? now : null,
      lines: {
        create: productLines.map((line) => ({
          productOptionId: line.productOptionId,
          name: line.name,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          total: line.total,
        })),
      },
    },
  });
}

const isUniqueConstraint = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "P2002";

function computeOrderDigest(input: {
  merchantId: string;
  accountId: string;
  environment: string;
  productId: string;
  optionId: string;
  quantity: number;
  fulfilment: "DELIVERY" | "PICKUP";
  deliveryAddress: string | null;
  gross: Prisma.Decimal;
  fee: Prisma.Decimal;
  currency: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string | null;
}): string {
  const canonical = JSON.stringify({
    merchantId: input.merchantId,
    accountId: input.accountId,
    environment: input.environment,
    kind: "order",
    productId: input.productId,
    optionId: input.optionId,
    quantity: input.quantity,
    fulfilment: input.fulfilment,
    deliveryAddress: input.deliveryAddress,
    gross: input.gross.toFixed(2),
    fee: input.fee.toFixed(2),
    currency: input.currency,
    clientName: input.clientName,
    clientPhone: input.clientPhone,
    clientEmail: input.clientEmail,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

class OrderService {
  /**
   * Start an online checkout: hold the stock for 30 minutes, create the
   * AWAITING_PAYMENT order and local CheckoutAttempt, then open a Bachs
   * checkout session. The order number is left null until the payment lands.
   */
  async startCheckout(input: CheckoutInput): Promise<{
    order: Order;
    paymentUrl: string;
    paymentReference: string;
  }> {
    if (!Number.isInteger(input.quantity) || input.quantity < 1) {
      throw new BadRequestException("Enter a quantity");
    }

    const product = await db.product.findFirst({
      where: { slug: input.productSlug },
      include: {
        business: {
          select: {
            id: true,
            name: true,
            slug: true,
            currency: true,
            offersDelivery: true,
            offersPickup: true,
            deliveryFee: true,
          },
        },
        options: { where: { isActive: true }, orderBy: { position: "asc" } },
      },
    });

    if (!product?.isActive) {
      throw new BadRequestException(UNAVAILABLE);
    }

    const option = product.options.find(
      (candidate) => candidate.id === input.optionId && candidate.isActive,
    );
    if (!option) {
      throw new BadRequestException(UNAVAILABLE);
    }

    const business = product.business;
    const currency = business.currency.trim().toUpperCase();
    if (currency !== "NGN") {
      throw new BadRequestException("Only NGN checkouts are supported");
    }

    const config = readBachsConfig();
    const merchant = await db.merchantAccount.findUnique({
      where: {
        businessId_environment: {
          businessId: business.id,
          environment: config.environment,
        },
      },
    });
    const accountId = merchant?.accountId?.trim();
    if (!merchant || !accountId || !canCollect(merchant, config.mode)) {
      throw new BadRequestException(PAYMENT_SETUP);
    }

    const offered =
      input.fulfilment === "DELIVERY"
        ? business.offersDelivery
        : business.offersPickup;
    if (!offered) {
      throw new BadRequestException(NOT_OFFERED[input.fulfilment]);
    }

    // `||`: a blank address counts as none.
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    const deliveryAddress = input.deliveryAddress?.trim() || null;
    if (input.fulfilment === "DELIVERY" && !deliveryAddress) {
      throw new BadRequestException("Enter a delivery address");
    }

    // Resolve before the serializable insert, so a retry cannot create a
    // second customer for the same checkout.
    const customer = await customerService.resolve(db, {
      businessId: business.id,
      name: input.clientName,
      phone: input.clientPhone,
      email: input.clientEmail,
    });

    const unitPrice = new Prisma.Decimal(option.price ?? product.price).toDecimalPlaces(
      2,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    const subtotal = unitPrice
      .mul(input.quantity)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const deliveryFee =
      business.offersDelivery && input.fulfilment === "DELIVERY"
        ? new Prisma.Decimal(business.deliveryFee ?? 0).toDecimalPlaces(
            2,
            Prisma.Decimal.ROUND_HALF_UP,
          )
        : new Prisma.Decimal(0);
    const total = subtotal.plus(deliveryFee);
    const fee = feeFor(total, config.bps ?? 0);
    const digest = computeOrderDigest({
      merchantId: merchant.id,
      accountId,
      environment: merchant.environment,
      productId: product.id,
      optionId: option.id,
      quantity: input.quantity,
      fulfilment: input.fulfilment,
      deliveryAddress: input.fulfilment === "DELIVERY" ? deliveryAddress : null,
      gross: total,
      fee,
      currency: "NGN",
      clientName: input.clientName,
      clientPhone: input.clientPhone,
      clientEmail: input.clientEmail ?? null,
    });
    const requestKey = input.requestKey?.trim() || undefined;

    const loadWinner = async (
      client: Pick<Prisma.TransactionClient, "checkoutAttempt" | "order">,
      key: string,
    ): Promise<{ order: Order; attemptId: string } | null> => {
      const winner = await client.checkoutAttempt.findUnique({
        where: {
          merchantId_requestKey: {
            merchantId: merchant.id,
            requestKey: key,
          },
        },
      });
      if (!winner) return null;
      if (
        winner.kind !== "order" ||
        winner.digest !== digest ||
        winner.currency !== "NGN" ||
        !winner.gross.eq(total) ||
        !winner.fee.eq(fee)
      ) {
        throw new ConflictException(
          "Checkout request key was already used with different parameters",
        );
      }
      const existingOrder = await client.order.findUnique({
        where: { id: winner.targetId },
      });
      if (!existingOrder) {
        throw new ConflictException("Reserved order could not be loaded");
      }
      return { order: existingOrder, attemptId: winner.id };
    };

    // Check availability, create the hold, and reserve the checkout attempt in
    // one serializable transaction so two customers racing for the last item
    // can't both get through.
    const insert = () =>
      db.$transaction(
        async (tx) => {
          if (requestKey) {
            const existing = await loadWinner(tx, requestKey);
            if (existing) return existing;
          }

          const now = new Date();
          const available = await availableStock(tx, [option.id], now);
          const left = available.get(option.id);

          if (left !== null && left !== undefined && input.quantity > left) {
            throw new ConflictException(`Only ${left} left`);
          }

          const baseSlug = `${business.slug}-${Date.now().toString(36)}`;
          let slug = baseSlug;
          for (let attempts = 0; attempts < 10; attempts++) {
            const existing = await tx.order.findUnique({ where: { slug } });
            if (!existing) break;
            slug = `${baseSlug}-${Math.random().toString(36).substring(2, 7)}`;
          }

          const holdExpiresAt = holdExpiresFrom(now);
          const data: Prisma.OrderUncheckedCreateInput = {
            slug,
            businessId: business.id,
            customerId: customer?.id ?? null,
            orderNumber: null,
            status: "AWAITING_PAYMENT",
            source: "ONLINE",
            fulfilment: input.fulfilment,
            deliveryAddress:
              input.fulfilment === "DELIVERY" ? deliveryAddress : null,
            deliveryFee,
            subtotal,
            total,
            currency: "NGN",
            holdExpiresAt,
            clientName: input.clientName,
            clientPhone: input.clientPhone,
            clientEmail: input.clientEmail ?? null,
            lines: {
              create: [
                {
                  productOptionId: option.id,
                  name: optionLabel(product.name, option.name),
                  quantity: input.quantity,
                  unitPrice,
                  total: subtotal,
                },
              ],
            },
          };

          const created = await tx.order.create({ data });
          const attempt = await reserveAttempt(tx, {
            merchant,
            kind: "order",
            targetId: created.id,
            publicId: created.publicId,
            gross: total,
            fee,
            currency: "NGN",
            requestKey,
            digest,
            holdUntil: holdExpiresAt,
            now,
          });
          return { order: created, attemptId: attempt.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

    let reserved: { order: Order; attemptId: string };
    try {
      reserved = await insert();
    } catch (error) {
      if (requestKey && isUniqueConstraint(error)) {
        const winner = await loadWinner(db, requestKey);
        if (winner) {
          reserved = winner;
        } else {
          throw error;
        }
      } else if (isSerializationFailure(error)) {
        try {
          reserved = await insert();
        } catch (retryError) {
          if (requestKey && isUniqueConstraint(retryError)) {
            const winner = await loadWinner(db, requestKey);
            if (winner) {
              reserved = winner;
            } else {
              throw retryError;
            }
          } else if (isSerializationFailure(retryError)) {
            throw new ConflictException(RETRY_CONFLICT);
          } else {
            throw retryError;
          }
        }
      } else {
        throw error;
      }
    }

    const checkout = await openCheckout(reserved.attemptId);
    return {
      order: reserved.order,
      paymentUrl: checkout.paymentUrl,
      paymentReference: checkout.paymentReference,
    };
  }

  /**
   * The owner's order list, without unpaid checkouts. New and ready orders
   * queue oldest first, since they are what still needs doing; completed and
   * cancelled ones read newest first. With no status the two groups stay in
   * that order, so the list is stable from page to page.
   */
  async list(
    businessId: string,
    options: OrderListOptions,
  ): Promise<{ data: OrderSummary[]; total: number }> {
    const page = Math.max(1, options.page);
    const size = Math.max(1, options.size);
    const skip = (page - 1) * size;

    if (options.status) {
      const queue = ["NEW", "READY", "OPEN"].includes(options.status);
      const direction: Prisma.SortOrder = queue ? "asc" : "desc";
      const where: Prisma.OrderWhereInput = {
        businessId,
        status:
          options.status === "OPEN"
            ? { in: ["NEW", "READY"] }
            : options.status,
      };
      const [total, data] = await Promise.all([
        db.order.count({ where }),
        db.order.findMany({
          where,
          orderBy: [{ createdAt: direction }, { id: direction }],
          skip,
          take: size,
          include: orderSummaryInclude,
        }),
      ]);

      return { data, total };
    }

    const orders = await db.order.findMany({
      where: { businessId, status: { not: "AWAITING_PAYMENT" } },
      include: orderSummaryInclude,
    });

    // Prisma can't order by "these two statuses first, each oldest first, then
    // those two newest first", so make the one deterministic order in memory.
    const active = (status: OrderStatus) =>
      status === "NEW" || status === "READY";
    orders.sort((a, b) => {
      const aActive = active(a.status);
      const bActive = active(b.status);
      if (aActive !== bActive) return aActive ? -1 : 1;

      const byTime =
        a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
      return aActive ? byTime : -byTime;
    });

    return {
      data: orders.slice(skip, skip + size),
      total: orders.length,
    };
  }

  /** One order the business owns, with its lines, customer and documents. */
  async getBySlug(businessId: string, slug: string): Promise<OrderSummary> {
    const order = await db.order.findFirst({
      where: { slug, businessId },
      include: orderSummaryInclude,
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    return order;
  }

  /**
   * Move an order to ready, completed or cancelled. A cancellation puts the
   * stock back in the same transaction, so it can only happen once; the
   * customer hears about the change by email when they left an address.
   */
  async setStatus(
    businessId: string,
    slug: string,
    to: OrderStatusChange,
  ): Promise<OrderSummary> {
    const result = await withSerializable((tx) =>
      this.setStatusInTransaction(tx, businessId, slug, to),
    );
    for (const effect of result.effects) await this.finalizeStatus(effect.id);
    return result.order;
  }

  /** Status validation, guarded transition and stock return share the supplied transaction. */
  async setStatusInTransaction(
    tx: Prisma.TransactionClient,
    businessId: string,
    slug: string,
    to: OrderStatusChange,
  ): Promise<{ order: OrderSummary; effects: Effect[] }> {
    const order = await tx.order.findFirst({
      where: { slug, businessId },
      include: orderSummaryInclude,
    });
    if (!order) throw new NotFoundException("Order not found");
    if (!ALLOWED_TRANSITIONS[order.status].includes(to)) {
      throw new BadRequestException(
        `An order that is ${STATUS_WORD[order.status]} can't be marked ${STATUS_ACTION_WORD[to]}`,
      );
    }

    const now = new Date();
    const data: Prisma.OrderUpdateManyMutationInput = { status: to };
    if (to === "READY") data.readyAt = now;
    if (to === "COMPLETED") data.completedAt = now;
    if (to === "CANCELLED") data.cancelledAt = now;

    const moved = await tx.order.updateMany({
      where: { id: order.id, status: order.status },
      data,
    });
    if (moved.count === 0) {
      throw new ConflictException("This order just changed. Refresh to see where it is now.");
    }
    if (to === "CANCELLED") {
      await returnStock(
        tx,
        order.lines
          .filter((line) => line.productOptionId !== null)
          .map((line) => ({
            productOptionId: line.productOptionId!,
            quantity: line.quantity,
          })),
      );
    }
    const updated = await tx.order.findUniqueOrThrow({
      where: { id: order.id },
      include: orderSummaryInclude,
    });
    return {
      order: updated,
      effects: order.clientEmail ? [{ kind: "order_email", id: order.id }] : [],
    };
  }

  /** Reload committed state for best-effort customer email; never captures a transaction. */
  async finalizeStatus(id: string): Promise<void> {
    try {
      const order = await db.order.findUnique({
        where: { id },
        include: orderActionInclude,
      });
      if (!order?.clientEmail || !(order.status in EMAIL_KIND)) return;
      await emailService.sendOrderEmail({
        kind: EMAIL_KIND[order.status as OrderStatusChange],
        to: order.clientEmail,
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
        receiptUrl: order.receipt ? publicLink("receipt", order.receipt.publicId) : null,
        orderUrl: publicLink("order", order.publicId),
      });
    } catch {
      console.warn(`[Orders] Status email failed for ${id}`);
    }
  }

  /**
   * Switch an order the owner recorded (from an invoice or a receipt) between
   * delivery and pickup, while it is still to send out. The money is already
   * in, so the fee and total never change: a delivery added after payment is
   * the owner's call to charge for separately. An online order keeps what the
   * customer chose and paid for at checkout.
   */
  async setFulfilment(
    businessId: string,
    slug: string,
    input: OrderFulfilmentInput,
  ): Promise<OrderSummary> {
    const order = await db.order.findFirst({
      where: { slug, businessId },
      select: { id: true, status: true, source: true },
    });

    if (!order) {
      throw new NotFoundException("Order not found");
    }

    if (order.source === "ONLINE") {
      throw new BadRequestException(
        "An online order keeps the delivery or pickup the customer paid for",
      );
    }

    if (order.status !== "NEW" && order.status !== "READY") {
      throw new BadRequestException(
        `An order that is ${STATUS_WORD[order.status]} can't change how it is sent`,
      );
    }

    // `||`: a blank address counts as none.
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    const deliveryAddress = input.deliveryAddress?.trim() || null;
    if (input.fulfilment === "DELIVERY" && !deliveryAddress) {
      throw new BadRequestException("Enter a delivery address");
    }

    const data: Prisma.OrderUpdateInput = {
      fulfilment: input.fulfilment,
      deliveryAddress: input.fulfilment === "DELIVERY" ? deliveryAddress : null,
    };

    return db.order.update({
      where: { id: order.id },
      data,
      include: orderSummaryInclude,
    });
  }

  /**
   * A receipt that sold products is a sale that already happened: record it as
   * an order, take the stock and attach the payment to both. Picked up on the
   * spot it is COMPLETED straight away; a delivery starts NEW. Returns null
   * when the receipt has no product lines. Runs in the caller's transaction.
   */
  async createFromReceipt(
    client: Prisma.TransactionClient,
    receipt: ReceiptSale,
    sale: OrderFulfilmentInput,
  ): Promise<Order | null> {
    if (!receipt.lines.some((line) => line.productOptionId)) return null;

    // `||`: a blank address counts as none.
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
    const deliveryAddress = sale.deliveryAddress?.trim() || null;
    if (sale.fulfilment === "DELIVERY" && !deliveryAddress) {
      throw new BadRequestException("Enter a delivery address");
    }

    const order = await placePaidOrder(client, {
      businessId: receipt.businessId,
      customerId: receipt.customerId,
      source: "RECEIPT",
      status: sale.fulfilment === "PICKUP" ? "COMPLETED" : "NEW",
      fulfilment: sale.fulfilment,
      deliveryAddress,
      currency: receipt.currency,
      // `||`: a blank name falls back to "Customer".
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      clientName: receipt.name?.trim() || "Customer",
      clientPhone: receipt.phone,
      clientEmail: receipt.email,
      receiptId: receipt.id,
      lines: receipt.lines,
    });

    const payment = await client.payment.create({
      data: {
        businessId: receipt.businessId,
        orderId: order.id,
        customerId: receipt.customerId,
        amount: receipt.amountPaid,
        method: receipt.paymentMethod ?? "CASH",
        clientName: receipt.name,
        clientEmail: receipt.email,
        clientPhone: receipt.phone,
      },
    });

    await client.receipt.update({
      where: { id: receipt.id },
      data: { paymentId: payment.id },
    });

    return order;
  }

  /**
   * An invoice that lists products becomes an order when its first payment
   * lands: the stock is taken then, once. Idempotent on Order.invoiceId, so a
   * later part payment (or an online payment racing the owner's) finds the
   * order that is already there and changes nothing. Invoice orders start as
   * pickup, and the owner can add delivery afterwards. Returns null when the
   * invoice has no product lines. Runs in the caller's transaction.
   */
  async createFromInvoice(
    client: Prisma.TransactionClient,
    invoiceId: string,
  ): Promise<Order | null> {
    const existing = await client.order.findUnique({ where: { invoiceId } });
    if (existing) return existing;

    const invoice = await client.invoice.findUnique({
      where: { id: invoiceId },
      include: { lines: { orderBy: { position: "asc" } } },
    });
    if (!invoice) {
      throw new NotFoundException("Invoice not found");
    }

    const lines: ResolvedLine[] = invoice.lines.map((line) => ({
      serviceId: line.serviceId,
      productOptionId: line.productOptionId,
      name: line.name,
      description: line.description,
      quantity: line.quantity,
      unitPrice: Number(line.unitPrice),
      total: Number(line.total),
      position: line.position,
    }));
    if (!lines.some((line) => line.productOptionId)) return null;

    return placePaidOrder(client, {
      businessId: invoice.businessId,
      customerId: invoice.customerId,
      source: "INVOICE",
      status: "NEW",
      fulfilment: "PICKUP",
      deliveryAddress: null,
      currency: invoice.currency,
      clientName: invoice.clientName,
      clientPhone: invoice.clientPhone,
      clientEmail: invoice.clientEmail,
      invoiceId: invoice.id,
      lines,
    });
  }
}

export const orderService = new OrderService();
