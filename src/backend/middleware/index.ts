import { authService } from "@/backend/services/auth";
import { env } from "@/env";
import { SESSION_COOKIE } from "@/server/auth/shared";
import { logRequest, parseHttpError } from "@/utils";
import {
  ForbiddenException,
  HttpException,
  UnauthorizedException,
} from "@/utils/exceptions";
import { publicOrigin } from "@/utils/url";
import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { type z } from "zod";
import type {
  AuthRequest,
  MiddlewareFunction,
  MiddlewareResponse,
} from "./types";

/**
 *
 * @param handler (request: AuthRequest) => Promise<Response>
 *
 * @param middlewares MiddlewareFunction[]
 *
 * @returns
 */

type ZodSchema<T> = z.ZodType<T>;

const getExternalUrl = (url: string) => {
  const baseUrl = env.NEXT_PUBLIC_APP_URL ?? env.NEXTAUTH_URL;
  if (!baseUrl) return new URL(url).pathname;

  try {
    const parsedUrl = new URL(url);
    const parsedBase = new URL(baseUrl);
    return `${parsedBase.origin}${parsedUrl.pathname}`;
  } catch {
    return new URL(url).pathname;
  }
};

export const withMiddleware = <B = null, P = null, Q = null>(
  handler: (
    request: AuthRequest<B, P, Q>,
    context: { params: P | undefined },
  ) => Promise<Response>,
  middlewares: MiddlewareFunction<B, P, Q>[],
  /**
   * Turns a thrown error into the status and user-safe message this route
   * answers with. Defaults to the exception's `statusCode` and `message`.
   * A route with its own error vocabulary (the assistant's codes) passes one
   * rather than bypassing the wrapper. `body` adds fields to the error
   * envelope for clients that read the status from the body as well, and
   * `response` replaces the JSON envelope entirely for routes that answer
   * with a redirect (the OAuth routes).
   */
  errorFormatter: (
    error: unknown,
    request: AuthRequest<B, P, Q>,
  ) => {
    status: number;
    message: string;
    body?: Record<string, unknown>;
    response?: Response;
  } = (error) => ({
    status:
      error instanceof HttpException
        ? error.statusCode
        : ((error as { statusCode?: number } | null)?.statusCode ?? 500),
    message: parseHttpError(error) ?? "Internal server error",
  }),
) => {
  const executeRequest = async (
    req: Request,
    context: { params: Promise<Record<string, string>> },
  ) => {
    const request = req as AuthRequest<B, P, Q>;

    // Parse only when a body validator runs, after preceding middleware.
    let bodyParsed = false;
    const parseBody = async () => {
      if (bodyParsed) return;
      bodyParsed = true;
      try {
        const contentType =
          request.headers.get("content-type") ?? "application/json";

        if (contentType.includes("application/json")) {
          request.parsedBody = await request.json();
          request.files = {};
          request.rawFormData = undefined;
        } else if (contentType.includes("multipart/form-data")) {
          const formData = await request.formData();
          request.rawFormData = formData;
          const parsedBody: Record<string, unknown> = {};
          const files: Record<string, File> = {};

          for (const [key, value] of formData.entries()) {
            if (value instanceof File) {
              if (value.size > 0 && value.name) {
                files[key] = value;
              }
            } else {
              parsedBody[key] = value;
            }
          }

          request.parsedBody = { ...parsedBody, ...files };
          request.files = files;
        }
      } catch (_error) {
        // A body that will not parse is left absent; the validator refuses it.
      }
    };
    try {
      // Resolve and attach path parameters
      const resolvedParams = await (context?.params ?? Promise.resolve({}));
      request.parsedParams = resolvedParams;

      // Parse Query Parameters
      const searchParams =
        request.nextUrl?.searchParams || new URL(request.url).searchParams;
      request.parsedQuery = Object.fromEntries(searchParams);
    } catch (_error) {
      // A request with no URL to parse still reaches the handler, which
      // answers with its own error.
    }

    try {
      for (const middleware of middlewares) {
        if (middleware.needsParsedBody) await parseBody();
        const result = await middleware(request);
        if (!result.next) {
          return NextResponse.json(
            { message: result.message },
            { status: result.statusCode || 400 },
          );
        }
      }
    } catch (error) {
      Sentry.captureException(error, {
        tags: { type: "middleware_error" },
        extra: {
          url: getExternalUrl(request.url),
          method: request.method,
        },
        user: request.user
          ? { id: request.user.id, email: request.user.email ?? undefined }
          : undefined,
      });

      const formatted = errorFormatter(error, request);
      if (formatted.response) return formatted.response;
      const { status, message, body } = formatted;
      return NextResponse.json({ ...body, message }, { status });
    }

    try {
      return await handler(request, { params: request.params });
    } catch (error) {
      Sentry.captureException(error, {
        tags: { type: "handler_error" },
        extra: {
          url: getExternalUrl(request.url),
          method: request.method,
        },
        user: request.user
          ? { id: request.user.id, email: request.user.email ?? undefined }
          : undefined,
      });

      const formatted = errorFormatter(error, request);
      if (formatted.response) return formatted.response;
      const { status, message, body } = formatted;
      return NextResponse.json({ ...body, message }, { status });
    }
  };

  return async (
    req: Request,
    context: { params: Promise<Record<string, string>> },
  ) => {
    const startTime = Date.now();
    const method = req.method;
    const url = new URL(req.url).pathname;
    const response = await executeRequest(req, context);
    const duration = Date.now() - startTime;
    logRequest(
      method,
      url,
      response.status,
      duration,
      (req as AuthRequest<B, P, Q>).parsedBody,
    );
    return response;
  };
};

/**
 * Validates path parameters using a Zod schema.
 * @param schema Zod schema to validate params against (e.g. z.object({ id: mongoIdValidator }))
 */
export const pathParamValidatorMiddleware =
  <P>(schema: ZodSchema<P>) =>
  async (
    request: Pick<AuthRequest<null, P>, "parsedParams" | "params">,
  ): Promise<MiddlewareResponse> => {
    const result = schema.safeParse(request.parsedParams ?? {});

    if (result.success) {
      request.params = result.data;
      return {
        message: "",
        statusCode: 200,
        next: true,
      };
    } else {
      const firstError = result.error.issues[0];
      const errorPath = firstError?.path.join(".");
      const errorMessage = firstError?.message;

      return {
        message: errorPath
          ? `${errorPath}: ${errorMessage}`
          : (errorMessage ?? ""),
        statusCode: 422,
        next: false,
      };
    }
  };

export const authMiddleware = async <B, P, Q>(
  request: AuthRequest<B, P, Q>,
): Promise<MiddlewareResponse> => {
  // The Auth.js session JWT (cookie, or Bearer for non-browser clients),
  // then the live `Session` row it names.
  const session = await authService
    .sessionFromRequest(request)
    .catch((error) => {
      console.error("Auth error:", error);
      return null;
    });
  if (!session) throw new UnauthorizedException("Unauthorized");

  request.user = { ...session.user, session };

  return {
    message: "",
    statusCode: 200,
    next: true,
  };
};

export const optionalAuthMiddleware = async <B, P, Q>(
  request: AuthRequest<B, P, Q>,
): Promise<MiddlewareResponse> => {
  const session = await authService
    .sessionFromRequest(request)
    .catch((error) => {
      console.error("Optional Auth error:", error);
      return null;
    });
  request.user = session ? { ...session.user, session } : null;

  return {
    message: "",
    statusCode: 200,
    next: true,
  };
};

/**
 * Enforces same-origin on state-changing routes. Browser cookie sessions must
 * send a matching `Origin` header, and any request carrying a cross-site
 * `Sec-Fetch-Site` or mismatched `Origin` is rejected with 403.
 */
export const sameOriginMiddleware = async <B, P, Q>(
  request: AuthRequest<B, P, Q>,
): Promise<MiddlewareResponse> => {
  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite === "cross-site") {
    throw new ForbiddenException("Same-origin request required");
  }

  const origin = request.headers.get("origin")?.trim() ?? null;
  const hasSessionCookie = Boolean(request.cookies.get(SESSION_COOKIE)?.value);

  const allowedOrigins = new Set<string>([
    new URL(request.url).origin,
    publicOrigin(request),
  ]);

  if (hasSessionCookie) {
    if (!origin || !allowedOrigins.has(origin)) {
      throw new ForbiddenException("Same-origin request required");
    }
  } else if (origin && !allowedOrigins.has(origin)) {
    throw new ForbiddenException("Same-origin request required");
  }

  return {
    message: "",
    statusCode: 200,
    next: true,
  };
};

/**
 *
 * @param request AuthRequest
 *
 * @returns
 */
export const queryValidatorMiddleware =
  <Q>(schema: ZodSchema<Q>) =>
  async (
    request: Pick<AuthRequest<null, null, Q>, "parsedQuery" | "query">,
  ): Promise<MiddlewareResponse> => {
    try {
      const result = schema.safeParse(request.parsedQuery ?? {});

      if (!result.success) {
        const errorPath = result.error.issues[0]?.message;

        return {
          message: errorPath
            ? `Invalid query parameter: ${errorPath}`
            : "Invalid query parameters",
          statusCode: 422,
          next: false,
        };
      }

      request.query = result.data;
    } catch (error) {
      console.error(error);
      return {
        message: "Error parsing query parameters",
        statusCode: 400,
        next: false,
      };
    }

    return {
      message: "",
      statusCode: 200,
      next: true,
    };
  };

/**
 *
 * @param request AuthRequest
 *
 * @returns
 */

export const bodyValidatorMiddleware = <B>(schema: ZodSchema<B>) =>
  Object.assign(
    async (
      request: Pick<AuthRequest<B>, "parsedBody" | "validatedData" | "files">,
    ): Promise<MiddlewareResponse> => {
      // Validate the parsed body alone. Merging `request.files` in would hand a
      // multipart schema a key per uploaded file, which a strict schema rejects
      // for every upload that isn't declared on it. A schema that wants a file
      // declares it (`z.instanceof(File).optional()`); `withMiddleware` has
      // already put the files on the body for `multipart/form-data`.
      const body = request.parsedBody ?? {};
      const result = schema.safeParse(body);

      if (result.success) {
        request.validatedData = result.data;

        return {
          message: "",
          statusCode: 200,
          next: true,
        };
      } else {
        const firstError = result.error.issues[0];
        const errorPath = firstError?.path.join(".");
        const errorMessage = firstError?.message;

        return {
          message: errorPath
            ? `${errorPath}: ${errorMessage}`
            : (errorMessage ?? "Validation failed"),
          statusCode: 422,
          next: false,
        };
      }
    },
    { needsParsedBody: true as const },
  );
