import { withMiddleware } from "@/backend/middleware";
import { requireBachsWebhookSecret } from "@/backend/services/bachs/config";
import {
  BachsEventPersistenceError,
  BachsInvalidJsonError,
  ingest,
} from "@/backend/services/bachs/events";
import {
  BACHS_SIGNATURE_V2_HEADER,
  verifyDelivery,
} from "@/backend/services/bachs/signature";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Inbound Bachs Connect V2 webhook receiver.
 *
 * Reads the raw request bytes once with no body parser middleware, verifies
 * `X-Bachs-Signature-V2` before parsing JSON, and durably persists allowlisted
 * sanitized event facts into `PaymentEvent`.
 */
export const POST = withMiddleware<null, null, null>(async (request) => {
  const raw = Buffer.from(await request.arrayBuffer());
  const signature = request.headers.get(BACHS_SIGNATURE_V2_HEADER);

  let secret: string;
  try {
    secret = requireBachsWebhookSecret();
  } catch {
    return NextResponse.json(
      { message: "Webhook verification unavailable" },
      { status: 503 },
    );
  }

  const now = Math.floor(Date.now() / 1000);
  if (!signature || !verifyDelivery(raw, signature, secret, now)) {
    return NextResponse.json(
      { message: "Invalid webhook signature" },
      { status: 401 },
    );
  }

  try {
    await ingest(raw);
  } catch (error) {
    if (error instanceof BachsInvalidJsonError) {
      return NextResponse.json(
        { message: "Invalid webhook payload" },
        { status: 400 },
      );
    }
    if (error instanceof BachsEventPersistenceError) {
      return NextResponse.json(
        { message: "Temporary persistence failure" },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { message: "Temporary persistence failure" },
      { status: 503 },
    );
  }

  return NextResponse.json({ received: true }, { status: 200 });
}, []);
