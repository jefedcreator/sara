import type { Business, Prisma } from "@prisma/client";

/**
 * The business fields safe to send back with an invoice or receipt. Never
 * `business: true`: that row also holds Google Calendar tokens, the Paystack
 * subaccount and bank details.
 */
export const publicBusinessSelect = {
  id: true,
  ownerId: true,
  name: true,
  slug: true,
  email: true,
  phone: true,
  address: true,
  city: true,
  state: true,
  country: true,
  logoUrl: true,
  currency: true,
} satisfies Prisma.BusinessSelect;

/**
 * The business fields safe to send back to the authenticated owner from
 * `/api/business`. Explicitly excludes bank settlement numbers, provider
 * subaccount/account IDs, and Google Calendar OAuth tokens.
 */
export const ownerBusinessSelect = {
  id: true,
  ownerId: true,
  name: true,
  slug: true,
  description: true,
  phone: true,
  email: true,
  address: true,
  city: true,
  state: true,
  country: true,
  logoUrl: true,
  latitude: true,
  longitude: true,
  currency: true,
  sells: true,
  offersDelivery: true,
  deliveryFee: true,
  offersPickup: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BusinessSelect;

export type OwnerBusiness = Prisma.BusinessGetPayload<{
  select: typeof ownerBusinessSelect;
}>;

/** Projects a Business row into the owner-safe API representation. */
export function toOwnerBusiness(
  business: Pick<Business, keyof typeof ownerBusinessSelect>,
): OwnerBusiness {
  return {
    id: business.id,
    ownerId: business.ownerId,
    name: business.name,
    slug: business.slug,
    description: business.description,
    phone: business.phone,
    email: business.email,
    address: business.address,
    city: business.city,
    state: business.state,
    country: business.country,
    logoUrl: business.logoUrl,
    latitude: business.latitude,
    longitude: business.longitude,
    currency: business.currency,
    sells: business.sells,
    offersDelivery: business.offersDelivery,
    deliveryFee: business.deliveryFee,
    offersPickup: business.offersPickup,
    createdAt: business.createdAt,
    updatedAt: business.updatedAt,
  };
}

/** The order an invoice made when it was first paid, as a list row shows it. */
export const invoiceOrderSelect = {
  id: true,
  slug: true,
  status: true,
  orderNumber: true,
} satisfies Prisma.OrderSelect;

/** What an invoice list row carries (GET /api/invoices and the invoices page). */
export const invoiceListInclude = {
  business: { select: publicBusinessSelect },
  payments: true,
  lines: { include: { service: true }, orderBy: { position: "asc" } },
  booking: {
    select: { id: true, slug: true, clientName: true, startTime: true },
  },
  order: { select: invoiceOrderSelect },
  _count: { select: { payments: true } },
} satisfies Prisma.InvoiceInclude;

/** What a receipt list row carries (GET /api/receipts and the receipts page). */
export const receiptListInclude = {
  payment: {
    include: {
      invoice: { select: { id: true, slug: true, invoiceNumber: true } },
    },
  },
  business: { select: publicBusinessSelect },
  lines: { include: { service: true }, orderBy: { position: "asc" } },
} satisfies Prisma.ReceiptInclude;

/** What a booking list row carries (GET /api/bookings and the bookings page). */
export const bookingListInclude = {
  service: {
    select: { id: true, name: true, slug: true, price: true, duration: true, bookingMode: true },
  },
} satisfies Prisma.BookingInclude;
