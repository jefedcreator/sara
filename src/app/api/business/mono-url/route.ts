import { withMiddleware } from "@/backend/middleware";
import type { ApiResponse } from "@/types";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * @description Retired legacy Mono Connect URL endpoint. Replaced by Bachs
 *              Connect onboarding (`POST /api/business/payments`) and slated
 *              for removal in Task 15.
 * @auth none
 */
export const GET = withMiddleware<null, null, null>(async () => {
  const response: ApiResponse<null> = {
    status: 410,
    message:
      "Mono bank linking has been retired. Set up payments with Bachs Connect in Settings.",
    data: null,
  };

  return NextResponse.json(response, { status: 410 });
}, []);
