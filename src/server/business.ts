import type { Business } from "@prisma/client";
import { cache } from "react";
import { readBachsConfig } from "@/backend/services/bachs/config";
import {
  canCollect,
  toOwnerPaymentStatus,
  type OwnerPaymentStatus,
} from "@/backend/services/payments/readiness";
import type { BusinessProfileDto } from "@/types";
import type { CheckoutAttemptSummary } from "@/utils/payment-status";

import { db } from "@/server/db";

/**
 * The business as the client may see it. Bank details, provider account codes
 * and Google tokens stay on the server; the client gets yes/no flags instead.
 */
export function toBusinessProfile(
  business: Business,
  isPaymentReady: boolean,
): BusinessProfileDto {
  return {
    id: business.id,
    name: business.name,
    slug: business.slug,
    description: business.description,
    phone: business.phone,
    email: business.email,
    address: business.address,
    city: business.city,
    state: business.state,
    currency: business.currency,
    sells: business.sells,
    offersDelivery: business.offersDelivery,
    deliveryFee:
      business.deliveryFee === null ? null : Number(business.deliveryFee),
    offersPickup: business.offersPickup,
    isPaymentReady,
    calendarConnectedAt:
      business.googleCalendarRefreshToken && business.googleCalendarConnectedAt
        ? business.googleCalendarConnectedAt.toISOString()
        : null,
  };
}

/**
 * Reads the configured MerchantAccount row once per request for a business.
 * Falls back safely to mode "off" if Bachs configuration is absent or invalid.
 */
export const getMerchantAccount = cache(async (businessId: string) => {
  let config;
  try {
    config = readBachsConfig();
  } catch {
    return {
      merchant: null,
      mode: "off" as const,
      platformFeeBps: undefined,
    };
  }

  const merchant = await db.merchantAccount.findUnique({
    where: {
      businessId_environment: {
        businessId,
        environment: config.environment,
      },
    },
  });

  return {
    merchant,
    mode: config.mode,
    platformFeeBps: config.bps,
  };
});

export const getOwnerPaymentStatus = cache(
  async (
    businessId: string,
  ): Promise<{ status: OwnerPaymentStatus; platformFeeBps: number | undefined }> => {
    const { merchant, mode, platformFeeBps } = await getMerchantAccount(businessId);
    return {
      status: toOwnerPaymentStatus(merchant, mode),
      platformFeeBps,
    };
  },
);

/**
 * Whether a business can currently collect online payments via the configured
 * Bachs environment and rollout mode. Never throws on missing env config.
 */
export const getBusinessPaymentReady = cache(
  async (businessId: string): Promise<boolean> => {
    const { merchant, mode } = await getMerchantAccount(businessId);
    return canCollect(merchant, mode);
  },
);

/** Reads the latest checkout attempt for a booking, order, or invoice. */
export async function getLatestCheckoutAttempt(
  kind: "booking" | "order" | "invoice",
  targetId: string,
): Promise<CheckoutAttemptSummary | null> {
  const attempt = await db.checkoutAttempt.findFirst({
    where: { kind, targetId },
    orderBy: { createdAt: "desc" },
    select: {
      state: true,
      expiresAt: true,
      holdUntil: true,
    },
  });
  if (!attempt) return null;
  return {
    state: attempt.state,
    expiresAt: attempt.expiresAt?.toISOString() ?? null,
    holdUntil: attempt.holdUntil?.toISOString() ?? null,
  };
}

export function getPlatformFeeBps(): number | undefined {
  try {
    return readBachsConfig().bps;
  } catch {
    return undefined;
  }
}

export const getServices = cache(async (businessId: string) => {
  const services = await db.service.findMany({
    where: { businessId },
    orderBy: { createdAt: "desc" },
  });
  return services;
});

export const getProducts = cache(async (businessId: string) => {
  const products = await db.product.findMany({
    where: { businessId },
    orderBy: { createdAt: "desc" },
    include: {
      options: {
        where: { isActive: true },
        orderBy: { position: "asc" },
      },
    },
  });
  return products;
});

export const getBusinessHours = cache(async (businessId: string) => {
  const days = await db.businessHours.findMany({
    where: { businessId },
    orderBy: { dayOfWeek: "asc" },
  });
  return days;
});

export const getClosures = cache(async (businessId: string) => {
  const closures = await db.businessClosure.findMany({
    where: { businessId },
    orderBy: { date: "asc" },
  });
  return closures;
});
