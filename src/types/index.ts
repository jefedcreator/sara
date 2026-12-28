import type { Decimal } from "@prisma/client/runtime/library";
import type {
  Invoice,
  Service,
  Business,
  BusinessClosure,
  BusinessHours,
  Payment,
  Product,
  ProductOption,
  Receipt,
  InvoiceLine,
  ReceiptLine,
  Booking,
  BookingMode,
  Order,
  OrderLine,
  OrderStatus,
  Customer,
} from "@prisma/client";

export interface PaginationMeta {
  total: number;
  page: number;
  size: number;
  totalPages: number;
}

export interface ApiResponse<T = unknown> {
  status: number;
  message: string;
  data: T;
}

export interface ApiError {
  message: string;
}

export interface PaginatedApiResponse<T = unknown>
  extends ApiResponse<T>, PaginationMeta { }

/** The business as it rides along on invoices and receipts (no secrets). */
export type PublicBusiness = Pick<
  Business,
  | "id"
  | "ownerId"
  | "name"
  | "slug"
  | "email"
  | "phone"
  | "address"
  | "city"
  | "state"
  | "country"
  | "logoUrl"
  | "currency"
>;

export type InvoiceListItem = Invoice & {
  lines: (InvoiceLine & { service: Service | null })[];
  business: PublicBusiness;
  booking: {
    id: string;
    slug: string;
    clientName: string;
    startTime: Date;
  } | null;
  payments: Payment[];
  /** The order the invoice made on its first payment, when it lists products. */
  order: {
    id: string;
    slug: string;
    status: OrderStatus;
    orderNumber: string | null;
  } | null;
  _count: {
    payments: number;
  };
};

export type CreatedInvoice = Invoice & {
  business: Business;
  lines: (InvoiceLine & { service: Service | null })[];
};

export type ReceiptListItem = Receipt & {
  payment:
  | (Payment & {
    invoice?: {
      id: string;
      slug: string;
      invoiceNumber: string;
    } | null;
  })
  | null;
  business: PublicBusiness;
  lines: (ReceiptLine & { service: Service | null })[];
};

export type ServiceListItem = Service;

export interface TimeSlot {
  startTime: string; // ISO 8601
  endTime: string; // ISO 8601
  isAvailable: boolean;
}

export type ServiceDetail = Service & {
  slots: TimeSlot[];
  nights: NightDto[];
};

export type CreatedBooking = Booking & {
  paymentUrl: string;
  paymentReference: string;
}

export type IBooking = Booking & {
  business: Pick<Business, "ownerId">;
  service: Pick<Service, "id" | "name" | "price" | "duration" | "slug" | "image">;
};

// --- Client DTOs (JSON wire shapes) ---

export type ServiceDto = Service;

export type ProductOptionDto = ProductOption;

/** A product and its active options, ordered as the owner arranged them. */
export type ProductDto = Product & {
  options: ProductOptionDto[];
};

export type BusinessHoursDto = BusinessHours;

export type BusinessClosureDto = BusinessClosure;

export interface NightDto {
  date: string; // YYYY-MM-DD
  isAvailable: boolean;
}

/** GET /api/public/services/[slug] — what a customer may see. */
export interface PublicServiceDto {
  slug: string;
  name: string;
  description: string | null;
  image: string | null;
  price: string;
  duration: number;
  currency: string;
  businessName: string;
  bookingMode: BookingMode;
  checkInTime: string | null;
  checkOutTime: string | null;
  minUnits: number;
  maxUnits: number;
  /** Whether the business can currently collect online payments. */
  isPaymentReady: boolean;
  /** SLOT: the day's slots. DAILY: pickup times. NIGHTLY: empty. */
  slots: TimeSlot[];
  /** NIGHTLY: the requested window's nights. Otherwise empty. */
  nights: NightDto[];
}

/** POST /api/public/bookings body. */
export interface PublicBookingInput {
  serviceSlug: string;
  startTime: string;
  /** Slot services only. */
  endTime?: string;
  /** Stays and rentals: nights or days. */
  units?: number;
  clientName: string;
  clientEmail?: string;
  clientPhone?: string;
  notes?: string;
}

export type PublicBookingDto = Booking & {
  paymentUrl: string;
  paymentReference: string;
};

/** POST /api/public/orders body. */
export interface PublicOrderInput {
  productSlug: string;
  optionId: string;
  quantity: number;
  fulfilment: "DELIVERY" | "PICKUP";
  deliveryAddress?: string | null;
  clientName: string;
  clientPhone: string;
  clientEmail?: string | null;
}

export type PublicOrderDto = Order & {
  paymentUrl: string;
  paymentReference: string;
};

/** Where to send a customer to pay an invoice's remaining balance. */
export type PublicInvoicePaymentDto = { paymentUrl: string };

/** What the business sells. */
export type Sells = "SERVICES" | "PRODUCTS" | "BOTH";

/**
 * The owner's business with everything secret stripped: bank numbers,
 * provider account codes and Google tokens never reach the client. Flags say
 * whether each piece of setup is done.
 */
export interface BusinessProfileDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  currency: string;
  sells: Sells;
  offersDelivery: boolean;
  deliveryFee: number | null;
  offersPickup: boolean;
  isPaymentReady: boolean;
  calendarConnectedAt: string | null;
}


/** GET /api/dashboard — the owner's day. */
export interface DashboardData {
  currency: string;
  summary: {
    todayRevenue: number;
    weekRevenue: number;
    unpaidCount: number;
    unpaidTotal: number;
  };
  todayBookings: {
    slug: string;
    kind: "SLOT" | "CHECK_IN" | "CHECK_OUT" | "PICKUP" | "RETURN";
    at: string;
    units: number;
    startTime: string;
    endTime: string;
    status: "PENDING" | "CONFIRMED";
    clientName: string;
    serviceName: string;
  }[];
  unpaidInvoices: {
    slug: string;
    invoiceNumber: string;
    clientName: string;
    outstanding: number;
    currency: string;
    url: string | null;
  }[];
  revenueByItem: ItemRevenue[];
  /** New and Ready orders, oldest first. */
  ordersToSendOut: {
    slug: string;
    orderNumber: string;
    clientName: string;
    status: "NEW" | "READY";
    fulfilment: "DELIVERY" | "PICKUP";
    total: number;
  }[];
  /** Product options with three or fewer left. */
  runningLow: { productSlug: string; label: string; stock: number }[];
}

/** What one service or product has earned. `count` is bookings or units sold. */
export interface ItemRevenue {
  kind: "SERVICE" | "PRODUCT";
  id: string;
  name: string;
  slug: string;
  totalRevenue: number;
  count: number;
}

/** A page of a list endpoint, envelope removed. */
export interface Page<T> {
  data: T[];
  total: number;
  page: number;
  size: number;
  totalPages: number;
}

/** GET /api/bookings row. */
export type BookingDto = Booking & {
  service: { id: string; name: string; slug: string; price: Decimal; duration: number; bookingMode: BookingMode };
};

export type InvoiceDto = InvoiceListItem;

export type ReceiptDto = ReceiptListItem;

/** GET /api/orders row and GET /api/orders/[slug]. */
export type OrderDto = Order & {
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

/** GET /api/services/[slug]?date= — the owner's view of a day's slots. */
export type ServiceSlotsDto = ServiceDetail;

/** A saved customer, as the edit and merge endpoints return one. */
export type CustomerDto = Customer;

/** GET /api/customers row. */
export type CustomerListItem = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  spent: number;
  owes: number;
  lastActivityAt: string | null;
};

/** One row on a customer's page. */
export type TimelineEntry = {
  kind: "booking" | "invoice" | "receipt" | "order";
  id: string;
  label: string;
  amount: number;
  status: string;
  at: string;
  href: string | null;
};

/** GET /api/customers/[id]. */
export type CustomerDetail = CustomerListItem & {
  address: string | null;
  notes: string | null;
  createdAt: string;
  timeline: TimelineEntry[];
};

// --- Assistant wire types ---

export type { OwnerBusiness } from "@/backend/selects";
export type { OwnerPaymentStatus } from "@/backend/services/payments/readiness";

export type {
  ActionResult,
  ApprovalReply,
  AssistantChannel,
  AssistantReply,
  DraftDto,
  DraftStatus,
  ResourceKind,
} from "./assistant";
