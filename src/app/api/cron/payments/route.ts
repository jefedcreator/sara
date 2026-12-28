import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { withMiddleware } from "@/backend/middleware";
import {
  runPaymentBatch,
  type PaymentBatchResult,
} from "@/backend/services/payments/worker";
import { env } from "@/env";
import type { ApiResponse } from "@/types";
import {
  InternalServerErrorException,
  UnauthorizedException,
} from "@/utils/exceptions";

export const runtime = "nodejs";

function verifyCronBearer(
  authHeader: string | null,
  expectedSecret: string,
): boolean {
  if (!authHeader) return false;
  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) return false;

  const provided = authHeader.slice(prefix.length);
  if (provided.length === 0) return false;

  const providedHash = crypto.createHash("sha256").update(provided).digest();
  const expectedHash = crypto
    .createHash("sha256")
    .update(expectedSecret)
    .digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

/**
 * @description Recovers due Bachs payment events and retries post-payment side
 *              effects in bounded batches. Fails closed unless `CRON_SECRET`
 *              is configured and presented as a Bearer token. Returns aggregate
 *              counts only.
 * @auth none — Authorization: Bearer <CRON_SECRET>
 */
export const POST = withMiddleware<null, null, null>(async (request) => {
  try {
    const secret = env.CRON_SECRET?.trim();
    if (!secret) {
      throw new InternalServerErrorException("CRON_SECRET is not configured");
    }

    if (!verifyCronBearer(request.headers.get("authorization"), secret)) {
      throw new UnauthorizedException("Invalid or missing cron secret");
    }

    const result = await runPaymentBatch(new Date());

    const response: ApiResponse<PaymentBatchResult> = {
      status: 200,
      message: "Payment recovery batch complete",
      data: {
        processed: result.processed,
        review: result.review,
      },
    };

    return NextResponse.json(response);
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof (error as { statusCode?: unknown }).statusCode === "number"
    ) {
      throw error;
    }
    throw new InternalServerErrorException(
      "An error occurred while running the payment recovery batch",
    );
  }
}, []);
