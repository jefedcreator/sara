import type { AdminAnalyticsQuery } from "@/backend/admin/middleware";
import { analyticsHandler } from "@/backend/admin/handlers";
import { adminPreflight, adminRoute } from "@/backend/admin/kit/access";
import {
  adminAnalyticsQueryMiddleware,
  adminAuthMiddleware,
} from "@/backend/admin/middleware";
import { withMiddleware } from "@/backend/middleware";

/**
 * @queryParams adminAnalyticsQueryDoc
 * @description Admin analytics: Google Analytics visitors, page views and enquiries for the requested window. Answers 404 unless the admin API is switched on with ADMIN_API_TOKEN.
 * @auth bearer
 */
export const GET = adminRoute(
  withMiddleware<null, null, AdminAnalyticsQuery>(analyticsHandler, [
    adminAuthMiddleware,
    adminAnalyticsQueryMiddleware,
  ]),
);

/**
 * @description CORS preflight for the admin API. Needs no token.
 */
export const OPTIONS = withMiddleware<null, null, null>(
  async (request) => adminPreflight(request),
  [],
);
