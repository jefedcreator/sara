import { openCheckout } from "@/backend/services/bachs/checkout";
import { readBachsConfig } from "@/backend/services/bachs/config";
import { feeFor } from "@/backend/services/bachs/money";
import { isSerializationFailure } from "@/backend/services/booking/conflicts";
import { emailReceipt } from "@/backend/services/email/documents";
import { formatMoney } from "@/backend/services/messaging/engine/amount";
import { ownerNotifier } from "@/backend/services/messaging/notify";
import { orderService } from "@/backend/services/order";
import {
  computeAttemptDigest,
  reserveAttempt,
} from "@/backend/services/payments/attempts";
import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  queuePaymentEffects,
} from "@/backend/services/payments/collect";
import { canCollect } from "@/backend/services/payments/readiness";
import type { SuccessfulPaymentData } from "@/backend/services/paystack";
import { receiptService } from "@/backend/services/receipt";
import { db } from "@/server/db";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@/utils/exceptions";
import { Prisma, type CheckoutAttempt } from "@prisma/client";

const NOT_PAYABLE = "This invoice can't be paid online";
const PAYMENT_SETUP =
  "This business has not set up payment processing. Please contact the service provider.";
const ACTIVE_ATTEMPT_CONFLICT =
  "An active checkout attempt already exists for this item";

/** Only an invoice that has been sent and still owes money can be paid. */
const PAYABLE_STATUSES = ["SENT", "PARTIALLY_PAID", "OVERDUE"];

const isUniqueConstraint = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "P2002";

/** The only relation a duplicate reference needs to send the customer back. */
type ExistingPayment = {
  invoice: { publicId: string } | null;
};

class InvoicePayments {
  /**
   * Start a Bachs checkout for an invoice's remaining balance. Reads the
   * invoice and reserves a local `CheckoutAttempt` inside one serializable
   * transaction, then opens the hosted checkout session after commit.
   */
  async start(
    publicId: string,
    requestKey?: string,
  ): Promise<{ paymentUrl: string }> {
    const config = readBachsConfig();
    const normalizedRequestKey = requestKey?.trim() || undefined;

    let lastReservation:
      | {
          merchantId: string;
          digest: string;
          gross: Prisma.Decimal;
          fee: Prisma.Decimal;
          targetId: string;
          publicId: string;
        }
      | undefined;

    const reserve = () =>
      db.$transaction(
        async (tx) => {
          const invoice = await tx.invoice.findUnique({
            where: { publicId },
            select: {
              id: true,
              publicId: true,
              businessId: true,
              status: true,
              currency: true,
              total: true,
              amountPaid: true,
            },
          });
          if (!invoice) throw new NotFoundException("Invoice not found");

          const total = new Prisma.Decimal(invoice.total);
          const amountPaid = new Prisma.Decimal(invoice.amountPaid);
          const balance = total
            .minus(amountPaid)
            .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

          if (!PAYABLE_STATUSES.includes(invoice.status) || balance.lte(0)) {
            throw new BadRequestException(NOT_PAYABLE);
          }

          const currency = invoice.currency.trim().toUpperCase();
          if (currency !== "NGN") {
            throw new BadRequestException("Only NGN checkouts are supported");
          }

          const merchant = await tx.merchantAccount.findUnique({
            where: {
              businessId_environment: {
                businessId: invoice.businessId,
                environment: config.environment,
              },
            },
          });
          const accountId = merchant?.accountId?.trim();
          if (!merchant || !accountId || !canCollect(merchant, config.mode)) {
            throw new BadRequestException(PAYMENT_SETUP);
          }

          const fee = feeFor(balance, config.bps ?? 0);
          const digest = computeAttemptDigest({
            merchantId: merchant.id,
            accountId,
            environment: merchant.environment,
            kind: "invoice",
            targetId: invoice.id,
            publicId: invoice.publicId,
            gross: balance,
            fee,
            currency: "NGN",
          });

          lastReservation = {
            merchantId: merchant.id,
            digest,
            gross: balance,
            fee,
            targetId: invoice.id,
            publicId: invoice.publicId,
          };

          const pending = await tx.checkoutAttempt.findFirst({
            where: {
              kind: "invoice",
              targetId: invoice.id,
              state: { in: ["CREATING", "OPEN", "UNKNOWN"] },
            },
            select: { id: true, requestKey: true },
          });
          if (
            pending &&
            (!normalizedRequestKey ||
              pending.requestKey !== normalizedRequestKey)
          ) {
            throw new ConflictException(ACTIVE_ATTEMPT_CONFLICT);
          }

          const attempt = await reserveAttempt(tx, {
            merchant,
            kind: "invoice",
            targetId: invoice.id,
            publicId: invoice.publicId,
            gross: balance,
            fee,
            currency: "NGN",
            requestKey: normalizedRequestKey,
            digest,
          });

          return { attemptId: attempt.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

    const recoverDuplicateKey = async (): Promise<string | null> => {
      if (!normalizedRequestKey || !lastReservation) return null;
      const winner = await db.checkoutAttempt.findUnique({
        where: {
          merchantId_requestKey: {
            merchantId: lastReservation.merchantId,
            requestKey: normalizedRequestKey,
          },
        },
      });
      if (!winner) return null;
      if (
        winner.kind !== "invoice" ||
        winner.targetId !== lastReservation.targetId ||
        winner.publicId !== lastReservation.publicId ||
        winner.digest !== lastReservation.digest ||
        winner.currency !== "NGN" ||
        !winner.gross.eq(lastReservation.gross) ||
        !winner.fee.eq(lastReservation.fee)
      ) {
        throw new ConflictException(
          "Checkout request key was already used with different parameters",
        );
      }
      return winner.id;
    };

    let attemptId: string;
    try {
      ({ attemptId } = await reserve());
    } catch (error) {
      if (normalizedRequestKey && isUniqueConstraint(error)) {
        const winnerId = await recoverDuplicateKey();
        if (winnerId) {
          attemptId = winnerId;
        } else {
          throw error;
        }
      } else if (isSerializationFailure(error)) {
        try {
          ({ attemptId } = await reserve());
        } catch (retryError) {
          if (normalizedRequestKey && isUniqueConstraint(retryError)) {
            const winnerId = await recoverDuplicateKey();
            if (winnerId) {
              attemptId = winnerId;
            } else {
              throw retryError;
            }
          } else if (isSerializationFailure(retryError)) {
            throw new ConflictException(ACTIVE_ATTEMPT_CONFLICT);
          } else {
            throw retryError;
          }
        }
      } else {
        throw error;
      }
    }

    const checkout = await openCheckout(attemptId);
    return { paymentUrl: checkout.paymentUrl };
  }

  /**
   * Record a paid invoice charge.
   *
   * The reference is the idempotency key: a webhook and a callback
   * verification for the same charge produce one Payment, one receipt and one
   * alert. The Payment and the invoice's new balance, status and `paidAt`
   * commit in one serializable transaction, and a lost race on the unique
   * reference lands on the winner's result instead of recording twice.
   *
   * The order (for invoices that list products), receipt, owner alert and
   * receipt email follow and are best effort: a failure there must not lose
   * the payment.
   */
  async process(
    data: SuccessfulPaymentData,
  ): Promise<{ invoice: { publicId: string } } | null> {
    const { reference, amount, metadata } = data;

    if (reference.trim().toLowerCase().startsWith("bachs:")) {
      return null;
    }

    const existing: ExistingPayment | null = await db.payment.findUnique({
      where: { reference },
      select: { invoice: { select: { publicId: true } } },
    });
    if (existing) {
      console.log(
        `[Paystack Webhook] Duplicate event — payment with reference ${reference} already exists. Skipping.`,
      );
      return existing.invoice ? { invoice: existing.invoice } : null;
    }

    const invoiceId =
      typeof metadata?.invoiceId === "string" ? metadata.invoiceId : undefined;
    if (!invoiceId) {
      console.warn(
        `[Paystack Webhook] charge.success missing an invoice in metadata. Reference: ${reference}`,
      );
      return null;
    }

    const invoice = await db.invoice.findUnique({
      where: { id: invoiceId },
      include: {
        business: { select: { id: true, name: true, email: true } },
      },
    });
    if (!invoice) {
      console.warn(
        `[Paystack Webhook] Invoice ${invoiceId} not found. Reference: ${reference}`,
      );
      return null;
    }

    const businessId = metadata?.businessId;
    if (typeof businessId !== "string" || businessId !== invoice.businessId) {
      console.warn(
        `[Paystack Webhook] Business mismatch — invoice ${invoiceId} belongs to ${invoice.businessId}, but metadata says ${String(businessId)}. Reference: ${reference}`,
      );
      return null;
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      console.warn(
        `[Paystack Webhook] Invalid amount ${amount} for invoice ${invoiceId}. Reference: ${reference}`,
      );
      return null;
    }

    const paid = amount / 100;

    const record = () =>
      db.$transaction(
        async (tx) => {
          // Read the balance inside the transaction so two part payments
          // landing together add up instead of overwriting each other.
          const fresh = await tx.invoice.findUnique({
            where: { id: invoice.id },
            select: { total: true, amountPaid: true, status: true },
          });
          const total = Number(fresh?.total ?? invoice.total);
          const amountPaid =
            Math.round(
              (Number(fresh?.amountPaid ?? invoice.amountPaid) + paid) * 100,
            ) / 100;
          const status = fresh?.status ?? invoice.status;
          const settled = amountPaid >= total;

          const payment = await tx.payment.create({
            data: {
              businessId: invoice.businessId,
              invoiceId: invoice.id,
              customerId: invoice.customerId,
              amount: paid,
              method: "PAYSTACK",
              reference,
              clientName: invoice.clientName,
              clientEmail: invoice.clientEmail,
              clientPhone: invoice.clientPhone,
            },
          });

          await tx.invoice.update({
            where: { id: invoice.id },
            data: {
              amountPaid,
              // A void invoice keeps its status; the money is still recorded.
              ...(status === "VOID"
                ? {}
                : {
                    status: settled ? "PAID" : "PARTIALLY_PAID",
                    ...(settled ? { paidAt: new Date() } : {}),
                  }),
            },
          });

          return payment;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

    let payment: Awaited<ReturnType<typeof record>>;
    try {
      payment = await record();
    } catch (error) {
      // A webhook and the callback verification can race: both pass the check
      // above, one wins the unique reference, the other lands here.
      if (isUniqueConstraint(error)) {
        const winner: ExistingPayment | null = await db.payment.findUnique({
          where: { reference },
          select: { invoice: { select: { publicId: true } } },
        });
        if (winner) return winner.invoice ? { invoice: winner.invoice } : null;
      }

      if (!isSerializationFailure(error) && !isUniqueConstraint(error)) {
        throw error;
      }

      try {
        payment = await record();
      } catch (retryError) {
        if (!isUniqueConstraint(retryError)) throw retryError;
        const winner: ExistingPayment | null = await db.payment.findUnique({
          where: { reference },
          select: { invoice: { select: { publicId: true } } },
        });
        if (winner) return winner.invoice ? { invoice: winner.invoice } : null;
        throw retryError;
      }
    }

    // Best effort: the first money against an invoice that lists products
    // makes the order and takes the stock. It is idempotent, so a later part
    // payment finds the order already there. It runs in its own transaction so
    // the stock it takes is rolled back if the order can't be written.
    try {
      await db.$transaction((tx) =>
        orderService.createFromInvoice(tx, invoice.id),
      );
    } catch (error) {
      console.warn("[Paystack Webhook] Invoice order creation failed:", error);
    }

    // Best effort: the automatic receipt; it copies the invoice's lines.
    try {
      const receipt = await receiptService.create({
        businessId: invoice.businessId,
        customerId: invoice.customerId,
        paymentId: payment.id,
        name: invoice.clientName,
        email: invoice.clientEmail,
        phone: invoice.clientPhone,
        currency: invoice.currency,
        subtotal: paid,
        taxAmount: 0,
        discount: 0,
        total: paid,
        amountPaid: paid,
        paymentMethod: "PAYSTACK",
      });
      await emailReceipt(receipt, invoice.business);
    } catch (error) {
      console.warn("[Paystack Webhook] Receipt creation failed:", error);
    }

    // Best effort: alert the owner on their linked chat channel(s).
    try {
      await ownerNotifier.notify(
        invoice.businessId,
        `💳 ${invoice.invoiceNumber} paid · ${invoice.clientName} · ${formatMoney(paid, invoice.currency)}`,
      );
    } catch (error) {
      console.warn("[Paystack Webhook] Owner notification failed:", error);
    }

    return { invoice: { publicId: invoice.publicId } };
  }
}

export const invoicePayments = new InvoicePayments();

/**
 * Applies a verified Bachs collection to an invoice inside the caller's
 * serializable transaction.
 *
 * - Re-reads invoice status and outstanding balance inside `tx`.
 * - For a valid unchanged remaining balance: increments `amountPaid`, updates
 *   `status`/`paidAt`, calls `orderService.createFromInvoice(tx, invoice.id)`
 *   once for product lines, issues a receipt in `tx` with `paymentId` and
 *   `paymentMethod: "BACHS"`, and queues post-commit effects.
 * - On void, changed balance, or competing manual payment: preserves payment
 *   evidence and flags `REVIEW` without modifying the invoice or stock.
 */
export async function applyInvoice(
  tx: Prisma.TransactionClient,
  attempt: CheckoutAttempt,
  reference: string,
): Promise<"PAID" | "REVIEW"> {
  const [merchant, invoice] = await Promise.all([
    tx.merchantAccount.findUnique({
      where: { id: attempt.merchantId },
      select: { id: true, businessId: true },
    }),
    tx.invoice.findUnique({
      where: { id: attempt.targetId },
      select: {
        id: true,
        publicId: true,
        businessId: true,
        customerId: true,
        invoiceNumber: true,
        status: true,
        currency: true,
        clientName: true,
        clientEmail: true,
        clientPhone: true,
        total: true,
        amountPaid: true,
      },
    }),
  ]);

  if (!merchant || !invoice || invoice.businessId !== merchant.businessId) {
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

  const total = new Prisma.Decimal(invoice.total);
  const currentPaid = new Prisma.Decimal(invoice.amountPaid);
  const remaining = total
    .minus(currentPaid)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

  const isPayable = PAYABLE_STATUSES.includes(invoice.status);
  const currencyMatches = invoice.currency.trim().toUpperCase() === "NGN";
  const balanceMatches = remaining.gt(0) && remaining.eq(attempt.gross);

  const payment = await tx.payment.create({
    data: {
      businessId: invoice.businessId,
      invoiceId: invoice.id,
      customerId: invoice.customerId,
      amount: attempt.gross,
      method: "BACHS",
      reference,
      clientName: invoice.clientName,
      clientEmail: invoice.clientEmail,
      clientPhone: invoice.clientPhone,
    },
  });

  if (!isPayable || !currencyMatches || !balanceMatches) {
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

  const newAmountPaid = currentPaid
    .plus(attempt.gross)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const settled = newAmountPaid.gte(total);

  await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      amountPaid: newAmountPaid,
      status: settled ? "PAID" : "PARTIALLY_PAID",
      ...(settled ? { paidAt: new Date() } : {}),
    },
  });

  await orderService.createFromInvoice(tx, invoice.id);

  const paidNumber = Number(attempt.gross);
  const receipt = await receiptService.createInTransaction(tx, {
    businessId: invoice.businessId,
    customerId: invoice.customerId,
    paymentId: payment.id,
    name: invoice.clientName,
    email: invoice.clientEmail,
    phone: invoice.clientPhone,
    currency: invoice.currency,
    subtotal: paidNumber,
    taxAmount: 0,
    discount: 0,
    total: paidNumber,
    amountPaid: paidNumber,
    paymentMethod: "BACHS",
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
      kind: PAYMENT_EFFECT_KIND.INVOICE_PAID_ALERT,
      recipientRole: PAYMENT_EFFECT_ROLE.OWNER,
      resourceId: payment.id,
    },
    {
      subjectId: payment.id,
      kind: PAYMENT_EFFECT_KIND.INVOICE_PAID_EMAIL,
      recipientRole: PAYMENT_EFFECT_ROLE.CUSTOMER,
      resourceId: payment.id,
    },
  ]);

  return "PAID";
}
