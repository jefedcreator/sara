import type { AdminAnalyticsQuery } from "@/backend/admin/middleware";
import { searchConsoleHandler } from "@/backend/admin/handlers";
import { adminPreflight, adminRoute } from "@/backend/admin/kit/access";
import {
  adminAnalyticsQueryMiddleware,
  adminAuthMiddleware,
} from "@/backend/admin/middleware";
import { withMiddleware } from "@/backend/middleware";

/**
 * @queryParams adminSearchConsoleQueryDoc
 * @description Admin Search Console: clicks, impressions, click-through rate, average position, daily clicks and the top searches and pages for the requested window. Answers 404 unless the admin API is switched on with ADMIN_API_TOKEN.
 * @auth bearer
 */
export const GET = adminRoute(
  withMiddleware<null, null, AdminAnalyticsQuery>(searchConsoleHandler, [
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
