import { z } from "zod";
import {
  bodyValidatorMiddleware,
  queryValidatorMiddleware,
} from "@/backend/middleware";
import type {
  AuthRequest,
  MiddlewareResponse,
} from "@/backend/middleware/types";
import { adminEnabled, tokenMatches } from "./kit/access";
import { parseAnalyticsQuery } from "./kit/analytics";
import { forbidden, notFound } from "./kit/errors";
import { whereForKey } from "./kit/keys";
import { listQuerySchema, writeSchema } from "./kit/schema";
import type {
  AdminListQuery,
  AdminResource,
  AdminWriteBody,
} from "./kit/types";
import { resolvedAdmin } from "./registry";

// Run in this order: auth → resource → can → list query or body. Each one
// answers like Sara's own middleware: `next: false` with a status and a
// `{ message }` body, written by `withMiddleware`.

const proceed = (): MiddlewareResponse => ({
  message: "",
  statusCode: 200,
  next: true,
});

const stop = (statusCode: number, message: string): MiddlewareResponse => ({
  message,
  statusCode,
  next: false,
});

export const adminPathSchema = z.object({
  resource: z.string().optional(),
  key: z.string().optional(),
});
export type AdminPath = z.output<typeof adminPathSchema>;

const analyticsQuerySchema = z
  .record(z.string(), z.string())
  .transform((query, context) => {
    const result = parseAnalyticsQuery(new URLSearchParams(query));
    if ("error" in result) {
      context.addIssue({ code: "custom", message: result.error });
      return z.NEVER;
    }
    return result;
  });
export type AdminAnalyticsQuery = z.output<typeof analyticsQuerySchema>;

function resourceOf(params: AdminPath | undefined): AdminResource | undefined {
  return resolvedAdmin.byKey.get(params?.resource ?? "");
}

/** 404 `Not Found` when the admin is off, 401 `Unauthorized` on a bad token. */
export const adminAuthMiddleware = async (
  request: Pick<AuthRequest, "headers">,
): Promise<MiddlewareResponse> => {
  if (!adminEnabled()) return stop(404, "Not Found");
  if (!tokenMatches(request.headers.get("authorization"))) {
    return stop(401, "Unauthorized");
  }
  return proceed();
};

/** 404 for an unknown resource, or for a `:key` that can't name a record. */
export const adminResourceMiddleware = async (
  request: Pick<AuthRequest<null, AdminPath>, "params">,
): Promise<MiddlewareResponse> => {
  const resource = resourceOf(request.params);
  if (!resource) return stop(404, "Not Found");
  const key = request.params?.key;
  if (key !== undefined && whereForKey(resource, key) === null) {
    return stop(404, notFound(resource).message);
  }
  return proceed();
};

/** 403 `<Label> can't be created here` (or changed, deleted). */
export const adminCanMiddleware =
  (action: "create" | "update" | "delete") =>
  async (
    request: Pick<AuthRequest<null, AdminPath>, "params">,
  ): Promise<MiddlewareResponse> => {
    const resource = resourceOf(request.params);
    if (!resource) return stop(404, "Not Found");
    if (!resource.can[action]) {
      return stop(403, forbidden(resource, action).message);
    }
    return proceed();
  };

export const adminListQueryMiddleware = async (
  request: Pick<
    AuthRequest<null, AdminPath, AdminListQuery>,
    "params" | "parsedQuery" | "query"
  >,
): Promise<MiddlewareResponse> => {
  const resource = resourceOf(request.params);
  if (!resource) return stop(404, "Not Found");
  return queryValidatorMiddleware(listQuerySchema(resource))(request);
};

export const adminAnalyticsQueryMiddleware = async (
  request: Pick<
    AuthRequest<null, null, AdminAnalyticsQuery>,
    "url" | "parsedQuery" | "query"
  >,
): Promise<MiddlewareResponse> => {
  const query = request.parsedQuery ?? {};
  const result = analyticsQuerySchema.safeParse(query);
  if (!result.success) {
    return stop(
      422,
      "Invalid query parameter: " + (result.error.issues[0]?.message ?? "days"),
    );
  }
  // The raw string record collapses duplicates. Keep the stricter analytics contract.
  if (new URL(request.url).searchParams.getAll("days").length !== 1) {
    return stop(422, "Invalid query parameter: days");
  }
  request.query = result.data;
  return proceed();
};

export const adminBodyMiddleware = (mode: "create" | "update") =>
  Object.assign(
    async (
      request: Pick<
        AuthRequest<AdminWriteBody, AdminPath>,
        "params" | "parsedBody" | "validatedData" | "files"
      >,
    ): Promise<MiddlewareResponse> => {
      const resource = resourceOf(request.params);
      if (!resource) return stop(404, "Not Found");

      const body = request.parsedBody;
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return stop(422, "Request body must be a JSON object");
      }
      return bodyValidatorMiddleware(writeSchema(resource, mode))(request);
    },
    { needsParsedBody: true as const },
  );
