import { z } from "zod";
import { BadRequestException } from "@/utils/exceptions";
import { baseQueryValidatorSchema, dateValidator } from "./index.validator";

const cuidValidator = z.string().cuid("id must be a valid cuid");

const idempotencyKeyHeaderSchema = z
  .string()
  .trim()
  .uuid("Idempotency-Key must be a valid UUID");

/**
 * Reads and validates the optional `Idempotency-Key` request header as a UUID.
 * Returns `undefined` when omitted so legacy clients remain compatible.
 */
export function readIdempotencyKey(headers: Headers): string | undefined {
  const raw = headers.get("idempotency-key");
  if (raw === null) return undefined;
  const parsed = idempotencyKeyHeaderSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException("Idempotency-Key must be a valid UUID");
  }
  return parsed.data;
}

export const bookingValidatorSchema = z
  .object({
    serviceId: cuidValidator,
    startTime: dateValidator("startTime"),
    endTime: dateValidator("endTime").optional(),
    units: z.coerce
      .number()
      .int()
      .min(1, "units must be at least 1")
      .max(90, "units cannot exceed 90")
      .optional(),

    // Client Details
    clientName: z
      .string()
      .min(1, "clientName cannot be empty")
      .max(255, "clientName cannot exceed 255 characters"),
    clientEmail: z
      .string()
      .email("clientEmail must be a valid email")
      .optional(),
    clientPhone: z
      .string()
      .max(20, "clientPhone cannot exceed 20 characters")
      .optional(),

    notes: z
      .string()
      .max(1000, "notes cannot exceed 1000 characters")
      .optional(),

    // Client geolocation (optional — used for Atlas routing)
    clientLat: z.coerce
      .number()
      .min(-90, "clientLat must be ≥ -90")
      .max(90, "clientLat must be ≤ 90")
      .optional(),
    clientLong: z.coerce
      .number()
      .min(-180, "clientLong must be ≥ -180")
      .max(180, "clientLong must be ≤ 180")
      .optional(),
  })
  .strict();

export const bookingQueryValidatorSchema = baseQueryValidatorSchema
  .partial()
  .extend({
    status: z
      .enum(["PENDING", "CONFIRMED", "COMPLETED", "CANCELLED"], {
        message:
          "status must be one of: PENDING, CONFIRMED, COMPLETED, CANCELLED",
      })
      .optional(),
    serviceId: z.string().optional(),
    sortBy: z
      .enum(
        ["startTime", "createdAt", "updatedAt", "status"],
        "sortBy must be one of: startTime, createdAt, updatedAt, status",
      )
      .default("createdAt")
      .optional(),
  })
  .strict();

export const updateBookingValidatorSchema = z
  .object({
    status: z
      .enum(["PENDING", "CONFIRMED", "COMPLETED", "CANCELLED"], {
        message:
          "status must be one of: PENDING, CONFIRMED, COMPLETED, CANCELLED",
      })
      .optional(),
    startTime: dateValidator("startTime").optional(),
    endTime: dateValidator("endTime").optional(),
    clientName: z
      .string()
      .min(1, "clientName cannot be empty")
      .max(255, "clientName cannot exceed 255 characters")
      .optional(),
    clientEmail: z
      .string()
      .email("clientEmail must be a valid email")
      .optional(),
    clientPhone: z
      .string()
      .max(20, "clientPhone cannot exceed 20 characters")
      .optional(),
    notes: z
      .string()
      .max(1000, "notes cannot exceed 1000 characters")
      .optional(),
  })
  .strict();

export type BookingValidatorSchema = z.output<typeof bookingValidatorSchema>;
export type UpdateBookingValidatorSchema = z.output<
  typeof updateBookingValidatorSchema
>;
export type BookingQueryValidatorSchema = z.output<
  typeof bookingQueryValidatorSchema
>;

/**
 * The customer's details on the public booking page. Email is required here
 * (though optional in the API) because confirmations and reminders go to it;
 * phone and notes are optional. Empty inputs arrive as "" from the form and
 * are dropped before sending.
 */
export const bookingDetailsFormSchema = z
  .object({
    clientName: z
      .string()
      .trim()
      .min(1, "Enter your name")
      .max(255, "Keep your name under 255 characters"),
    clientEmail: z
      .string()
      .trim()
      .min(1, "Enter your email so we can send your confirmation")
      .email("Enter a valid email, like ada@example.com"),
    clientPhone: z
      .string()
      .trim()
      .max(20, "Keep the number under 20 characters")
      .refine((v) => v === "" || /^\+?[\d\s-]{7,19}$/.test(v), {
        message: "Enter a valid phone number, like 0803 123 4567",
      }),
    notes: z.string().trim().max(1000, "Keep notes under 1,000 characters"),
  })
  .strict();

export type BookingDetailsFormSchema = z.output<typeof bookingDetailsFormSchema>;

/**
 * `POST /api/public/bookings` — the customer-facing booking page's payload.
 * A slot booking sends `startTime`; stays and rentals send `units` and the
 * server works out the end. Email is optional here; the form above requires
 * it because confirmations go to it.
 */
export const publicBookingValidatorSchema = z
  .object({
    serviceSlug: z.string().min(1, "serviceSlug is required"),
    startTime: z.coerce.date(),
    // Slot services only; stays and rentals send units and the server works out the end.
    endTime: z.coerce.date().optional(),
    units: z.coerce.number().int().min(1).max(90).optional(),
    clientName: z.string().min(1, "clientName is required").max(255),
    clientEmail: z.string().email("clientEmail must be a valid email").optional(),
    clientPhone: z.string().max(20).optional(),
    notes: z.string().max(1000).optional(),
  })
  .strict();

export type PublicBookingValidatorSchema = z.output<
  typeof publicBookingValidatorSchema
>;
