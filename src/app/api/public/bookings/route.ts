import { bodyValidatorMiddleware, withMiddleware } from "@/backend/middleware";
import { bookingService } from "@/backend/services/booking";
import {
  publicBookingValidatorSchema,
  readIdempotencyKey,
} from "@/backend/validators/booking.validator";
import { InternalServerErrorException } from "@/utils/exceptions";
import { NextResponse } from "next/server";
import type { z } from "zod";
import type { ApiResponse } from "@/types";

export const runtime = "nodejs";

/**
 * @body PublicBookingValidatorSchema
 * @description Public (unauthenticated) booking creation + Bachs checkout start.
 *              Used by the customer-facing booking page.
 * @contentType application/json
 * @auth none
 */
export const POST = withMiddleware<
  z.output<typeof publicBookingValidatorSchema>,
  null,
  null
>(
  async (request) => {
    try {
      const data = request.validatedData!;
      const requestKey = readIdempotencyKey(request.headers);
      const result = await bookingService.createWithPayment({
        serviceSlug: data.serviceSlug,
        startTime: data.startTime,
        endTime: data.endTime,
        units: data.units,
        clientName: data.clientName,
        clientEmail: data.clientEmail,
        clientPhone: data.clientPhone,
        notes: data.notes,
        ...(requestKey ? { requestKey } : {}),
      });

      const response: ApiResponse<
        typeof result.booking & {
          paymentUrl: string;
          paymentReference: string;
        }
      > = {
        status: 201,
        message: "Booking created successfully. Complete payment to confirm.",
        data: {
          ...result.booking,
          paymentUrl: result.paymentUrl,
          paymentReference: result.paymentReference,
        },
      };
      return NextResponse.json(response, { status: 201 });
    } catch (error: any) {
      if (error.statusCode) throw error;
      throw new InternalServerErrorException(
        `An error occurred while creating the booking: ${error.message}`,
      );
    }
  },
  [bodyValidatorMiddleware(publicBookingValidatorSchema)],
);
