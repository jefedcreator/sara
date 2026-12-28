import {
  authMiddleware,
  bodyValidatorMiddleware,
  sameOriginMiddleware,
  withMiddleware,
} from "@/backend/middleware";
import {
  accountLink,
  openAccount,
  refreshAccount,
  type AccountLinkAction,
} from "@/backend/services/bachs/accounts";
import { BachsRequestError } from "@/backend/services/bachs/client";
import { readBachsConfig } from "@/backend/services/bachs/config";
import {
  normalizeMerchantState,
  toOwnerPaymentStatus,
  type OwnerPaymentStatus,
} from "@/backend/services/payments/readiness";
import {
  paymentSetupSchema,
  type SetupBody,
} from "@/backend/validators/payment-setup.validator";
import { db } from "@/server/db";
import type { ApiResponse } from "@/types";
import { parseHttpError } from "@/utils";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from "@/utils/exceptions";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function jsonNoStore<T>(body: ApiResponse<T>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: NO_STORE_HEADERS,
  });
}

function paymentsErrorFormatter(error: unknown): {
  status: number;
  message: string;
  response: Response;
} {
  let status = 500;
  let message = "Internal server error";

  if (error instanceof HttpException) {
    status = error.statusCode;
    message = error.message;
  } else if (error instanceof BachsRequestError) {
    status = error.retryable ? 503 : 502;
    message =
      "We could not reach our payment partner right now. Please try again in a moment.";
  } else {
    status = (error as { statusCode?: number } | null)?.statusCode ?? 500;
    message = parseHttpError(error) ?? "Internal server error";
  }

  return {
    status,
    message,
    response: NextResponse.json(
      { message },
      { status, headers: NO_STORE_HEADERS },
    ),
  };
}

function requireOwnedBusiness(request: {
  user: { id: string; business: { id: string; ownerId: string; currency: string } | null } | null;
}) {
  const user = request.user!;
  const business = user.business;
  if (!business) {
    throw new NotFoundException("Business not found for this user");
  }
  if (business.ownerId !== user.id) {
    throw new ForbiddenException("Business owner required");
  }
  return business;
}

function assertNgnCollectionSupported(currency: string) {
  if (currency.trim().toUpperCase() !== "NGN") {
    throw new BadRequestException(
      "Online payments are currently available for NGN businesses only. Contact support at /support for guidance on your business currency.",
    );
  }
}

function resumeActionForState(rawState: string): AccountLinkAction {
  const state = normalizeMerchantState(rawState);
  if (state === "CLOSED") {
    throw new ConflictException(
      "This payment account is closed. Contact support at /support for assistance.",
    );
  }
  if (state === "ACTIVE" || state === "RESTRICTED") {
    return "update";
  }
  return "onboarding";
}

function withNoStore<
  T extends (
    req: Request,
    context: { params: Promise<Record<string, string>> },
  ) => Promise<Response>,
>(handler: T): T {
  return (async (
    req: Request,
    context: { params: Promise<Record<string, string>> },
  ) => {
    const response = await handler(req, context);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }) as T;
}

/**
 * @description Returns the authenticated owner's current Bachs Connect payment
 *              readiness status without making any state changes.
 * @auth bearer
 */
export const GET = withNoStore(
  withMiddleware<null, null, null>(
    async (request) => {
      const business = requireOwnedBusiness(request);
      const config = readBachsConfig();

      const merchant = await db.merchantAccount.findUnique({
        where: {
          businessId_environment: {
            businessId: business.id,
            environment: config.environment,
          },
        },
      });

      const status = toOwnerPaymentStatus(merchant, config.mode);

      return jsonNoStore<OwnerPaymentStatus>({
        status: 200,
        message: "Payment status retrieved successfully",
        data: status,
      });
    },
    [authMiddleware],
    paymentsErrorFormatter,
  ),
);

/**
 * @body SetupBody
 * @description Runs an owner payment setup action (`start`, `resume`, `refresh`,
 *              or `dashboard`) against the authenticated owner's business.
 * @contentType application/json
 * @auth bearer
 */
export const POST = withNoStore(
  withMiddleware<SetupBody, null, null>(
    async (request) => {
      const business = requireOwnedBusiness(request);
      const payload = request.validatedData!;
      const config = readBachsConfig();

      if (payload.action === "start") {
        assertNgnCollectionSupported(business.currency);
        const merchant = await openAccount(business.id, payload);
        const url = await accountLink(merchant.id, "onboarding");
        return jsonNoStore<{ url: string }>({
          status: 200,
          message: "Payment setup link created",
          data: { url },
        });
      }

      const merchant = await db.merchantAccount.findUnique({
        where: {
          businessId_environment: {
            businessId: business.id,
            environment: config.environment,
          },
        },
      });

      if (payload.action === "refresh") {
        if (!merchant?.accountId) {
          return jsonNoStore<OwnerPaymentStatus>({
            status: 200,
            message: "Payment status retrieved successfully",
            data: toOwnerPaymentStatus(merchant, config.mode),
          });
        }
        const updated = await refreshAccount(merchant.id);
        return jsonNoStore<OwnerPaymentStatus>({
          status: 200,
          message: "Payment status refreshed",
          data: toOwnerPaymentStatus(updated, config.mode),
        });
      }

      if (!merchant?.accountId) {
        throw new NotFoundException("Payment setup has not been started yet");
      }

      if (payload.action === "resume") {
        assertNgnCollectionSupported(business.currency);
        const linkAction = resumeActionForState(merchant.state);
        const url = await accountLink(merchant.id, linkAction);
        return jsonNoStore<{ url: string }>({
          status: 200,
          message: "Payment setup link created",
          data: { url },
        });
      }

      // payload.action === "dashboard"
      const state = normalizeMerchantState(merchant.state);
      if (state !== "ACTIVE" || !merchant.payouts) {
        throw new ForbiddenException(
          "Payout dashboard is available once your payment account is active and payouts are enabled.",
        );
      }

      const url = await accountLink(merchant.id, "dashboard");
      return jsonNoStore<{ url: string }>({
        status: 200,
        message: "Payout dashboard link created",
        data: { url },
      });
    },
    [
      authMiddleware,
      sameOriginMiddleware,
      bodyValidatorMiddleware(paymentSetupSchema),
    ],
    paymentsErrorFormatter,
  ),
);
