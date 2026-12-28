import { z } from "zod";
import {
  pathParamValidatorMiddleware,
  withMiddleware,
} from "@/backend/middleware";
import { invoicePayments } from "@/backend/services/invoice/payment";
import { readIdempotencyKey } from "@/backend/validators/booking.validator";
import {
  HttpException,
  InternalServerErrorException,
  NotFoundException,
} from "@/utils/exceptions";
import { NextResponse } from "next/server";
import type { ApiResponse } from "@/types";

const routePathSchema = z.object({ publicId: z.string() });

export const runtime = "nodejs";

/**
 * @pathParams publicId
 * @description Public (unauthenticated) payment start for an invoice, from the
 *              Pay button on the customer's invoice page. Charges the whole
 *              remaining balance through Bachs.
 */
export const POST = withMiddleware<
  null,
  z.output<typeof routePathSchema>,
  null
>(
  async (request, { params }) => {
    try {
      const { publicId } = params!;
      if (!publicId) throw new NotFoundException("Invoice not found");

      const requestKey = readIdempotencyKey(request.headers);
      const result = requestKey
        ? await invoicePayments.start(publicId, requestKey)
        : await invoicePayments.start(publicId);

      const response: ApiResponse<{ paymentUrl: string }> = {
        status: 200,
        message: "Complete payment to settle this invoice.",
        data: { paymentUrl: result.paymentUrl },
      };

      return NextResponse.json(response);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      // A public route: never show a customer what broke inside.
      throw new InternalServerErrorException("Internal server error");
    }
  },
  [pathParamValidatorMiddleware(routePathSchema)],
);
