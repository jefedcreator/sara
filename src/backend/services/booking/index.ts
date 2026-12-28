import crypto from "node:crypto";
import { openCheckout } from "@/backend/services/bachs/checkout";
import { readBachsConfig } from "@/backend/services/bachs/config";
import { feeFor } from "@/backend/services/bachs/money";
import { customerService } from "@/backend/services/customer";
import { reserveAttempt } from "@/backend/services/payments/attempts";
import { canCollect } from "@/backend/services/payments/readiness";
import { db } from "@/server/db";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@/utils/exceptions";
import { Prisma, type Booking } from "@prisma/client";
import slugify from "slugify";

import { blockingBookingsWhere, holdExpiresFrom, isSerializationFailure } from "./conflicts";
import { bookingTerms } from "./terms";

export type CreateBookingInput = {
  serviceId?: string;
  serviceSlug?: string;
  /** When set (owner booking creation), verifies the service belongs to this business. */
  businessId?: string;
  startTime: Date;
  /** Slot services only; when given it must equal startTime + duration. */
  endTime?: Date;
  /** Nights (NIGHTLY) or days (DAILY). Ignored for slot services. */
  units?: number;
  clientName: string;
  clientEmail?: string | null;
  clientPhone?: string | null;
  notes?: string | null;
  requestKey?: string;
};

export type BookingWithPayment = {
  booking: Booking;
  paymentUrl: string;
  paymentReference: string;
};

const SLOT_TAKEN = "This time slot is already booked. Please select a different slot.";
const DATES_TAKEN = "Those dates were just taken. Pick different dates.";
const PAYMENT_SETUP =
  "This business has not set up payment processing. Please contact the service provider.";

const isUniqueConstraint = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === "P2002";

function computeBookingDigest(input: {
  merchantId: string;
  accountId: string;
  environment: string;
  serviceId: string;
  startTime: Date;
  endTime: Date;
  units: number;
  gross: Prisma.Decimal;
  fee: Prisma.Decimal;
  currency: string;
  clientName: string;
  clientEmail: string | null;
  clientPhone: string | null;
  notes: string | null;
}): string {
  const canonical = JSON.stringify({
    merchantId: input.merchantId,
    accountId: input.accountId,
    environment: input.environment,
    kind: "booking",
    serviceId: input.serviceId,
    startTime: input.startTime.toISOString(),
    endTime: input.endTime.toISOString(),
    units: input.units,
    gross: input.gross.toFixed(2),
    fee: input.fee.toFixed(2),
    currency: input.currency,
    clientName: input.clientName,
    clientEmail: input.clientEmail,
    clientPhone: input.clientPhone,
    notes: input.notes,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

class BookingService {
  async createWithPayment(input: CreateBookingInput): Promise<BookingWithPayment> {
    if (!input.serviceId && !input.serviceSlug) {
      throw new BadRequestException("A serviceId or serviceSlug is required");
    }

    const businessSelect = {
      business: { select: { id: true, name: true, currency: true } },
    } as const;

    const service = input.serviceId
      ? await db.service.findUnique({ where: { id: input.serviceId }, include: businessSelect })
      : await db.service.findFirst({ where: { slug: input.serviceSlug }, include: businessSelect });

    if (!service) throw new NotFoundException("Service not found");
    if (input.businessId && service.businessId !== input.businessId) {
      throw new ForbiddenException("You do not have permission to book this service");
    }
    if (!service.isActive) {
      throw new BadRequestException("This service is currently unavailable for booking");
    }

    const currency = service.business.currency.trim().toUpperCase();
    if (currency !== "NGN") {
      throw new BadRequestException("Only NGN checkouts are supported");
    }

    const config = readBachsConfig();
    const merchant = await db.merchantAccount.findUnique({
      where: {
        businessId_environment: {
          businessId: service.business.id,
          environment: config.environment,
        },
      },
    });
    const accountId = merchant?.accountId?.trim();
    if (!merchant || !accountId || !canCollect(merchant, config.mode)) {
      throw new BadRequestException(PAYMENT_SETUP);
    }

    const terms = bookingTerms(service, input.startTime, input.units ?? 1);
    if (service.bookingMode === "SLOT" && input.endTime && input.endTime.getTime() !== terms.endTime.getTime()) {
      const slotMinutes = (input.endTime.getTime() - input.startTime.getTime()) / (60 * 1000);
      throw new BadRequestException(
        `Slot duration (${slotMinutes} min) does not match service duration (${service.duration} min)`,
      );
    }

    const gross = terms.amount.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    const fee = feeFor(gross, config.bps ?? 0);
    const digest = computeBookingDigest({
      merchantId: merchant.id,
      accountId,
      environment: merchant.environment,
      serviceId: service.id,
      startTime: input.startTime,
      endTime: terms.endTime,
      units: terms.units,
      gross,
      fee,
      currency: "NGN",
      clientName: input.clientName,
      clientEmail: input.clientEmail ?? null,
      clientPhone: input.clientPhone ?? null,
      notes: input.notes ?? null,
    });

    const range = { start: input.startTime, end: terms.endTime };
    const takenMessage = service.bookingMode === "SLOT" ? SLOT_TAKEN : DATES_TAKEN;
    const requestKey = input.requestKey?.trim() ?? undefined;

    // Resolve before the serializable insert, so a retry cannot create a
    // second customer for the same booking.
    const customer = await customerService.resolve(db, {
      businessId: service.business.id,
      name: input.clientName,
      phone: input.clientPhone,
      email: input.clientEmail,
    });

    const loadWinner = async (
      client: Pick<Prisma.TransactionClient, "checkoutAttempt" | "booking">,
      key: string,
    ): Promise<{ booking: Booking; attemptId: string } | null> => {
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
        winner.kind !== "booking" ||
        winner.digest !== digest ||
        winner.currency !== "NGN" ||
        !winner.gross.eq(gross) ||
        !winner.fee.eq(fee)
      ) {
        throw new ConflictException(
          "Checkout request key was already used with different parameters",
        );
      }
      const existingBooking = await client.booking.findUnique({
        where: { id: winner.targetId },
      });
      if (!existingBooking) {
        throw new ConflictException("Reserved booking could not be loaded");
      }
      return { booking: existingBooking, attemptId: winner.id };
    };

    // Check, create the hold, and reserve the checkout attempt in one
    // serializable transaction so two customers paying for the same time at
    // the same moment can't both get through.
    const insert = () =>
      db.$transaction(
        async (tx) => {
          if (requestKey) {
            const existing = await loadWinner(tx, requestKey);
            if (existing) return existing;
          }

          const now = new Date();
          const overlapping = await tx.booking.findFirst({
            where: blockingBookingsWhere(service, range, { now }),
            select: { id: true },
          });
          if (overlapping) throw new ConflictException(takenMessage);

          let slug = slugify(`${service.name}-${input.clientName}-${Date.now()}`, { lower: true, strict: true });
          for (let attempts = 0; attempts < 10; attempts++) {
            const existing = await tx.booking.findUnique({ where: { slug } });
            if (!existing) break;
            slug = `${slug}-${Math.random().toString(36).substring(2, 7)}`;
          }

          const holdExpiresAt = holdExpiresFrom(now);
          const data: Prisma.BookingUncheckedCreateInput = {
            slug,
            businessId: service.business.id,
            serviceId: service.id,
            customerId: customer?.id ?? null,
            startTime: input.startTime,
            endTime: terms.endTime,
            units: terms.units,
            amount: gross,
            holdExpiresAt,
            clientName: input.clientName,
            clientEmail: input.clientEmail ?? null,
            clientPhone: input.clientPhone ?? null,
            notes: input.notes ?? null,
            status: "PENDING",
          };
          const created = await tx.booking.create({ data });
          const attempt = await reserveAttempt(tx, {
            merchant,
            kind: "booking",
            targetId: created.id,
            publicId: created.publicId,
            gross,
            fee,
            currency: "NGN",
            requestKey,
            digest,
            holdUntil: holdExpiresAt,
            now,
          });
          return { booking: created, attemptId: attempt.id };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

    let reserved: { booking: Booking; attemptId: string };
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
            throw new ConflictException(takenMessage);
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
      booking: reserved.booking,
      paymentUrl: checkout.paymentUrl,
      paymentReference: checkout.paymentReference,
    };
  }
}

export const bookingService = new BookingService();
