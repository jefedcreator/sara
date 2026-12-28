import type { z } from "zod";
import { requireBachsApiConfig } from "./config";

export const DEFAULT_BACHS_TIMEOUT_MS = 10_000;

export type BachsRequestOutcome = "definitive" | "retryable" | "unknown";

export type BachsErrorCode =
  | "INVALID_REQUEST"
  | "NETWORK_ERROR"
  | "TIMEOUT"
  | "REDIRECT_DISALLOWED"
  | "HTTP_ERROR"
  | "INVALID_RESPONSE";

export interface RequestOptions {
  accountId?: string;
  key?: string;
  body?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface DirectCheckoutRequestOptions {
  accountId: string;
  key: string;
  body: Record<string, unknown>;
  timeoutMs?: number;
}

export class BachsRequestError extends Error {
  readonly code: BachsErrorCode;
  readonly retryable: boolean;
  readonly outcome: BachsRequestOutcome;
  readonly status?: number;
  readonly method: "GET" | "POST";

  constructor(params: {
    message: string;
    code: BachsErrorCode;
    retryable: boolean;
    outcome: BachsRequestOutcome;
    method: "GET" | "POST";
    status?: number;
  }) {
    super(params.message);
    this.name = "BachsRequestError";
    this.code = params.code;
    this.retryable = params.retryable;
    this.outcome = params.outcome;
    this.method = params.method;
    this.status = params.status;
  }
}

const CONTROL_OR_WHITESPACE_PATTERN = /[\u0000-\u0020\u007f]/;

function assertSafeBachsPath(
  path: string,
  origin: string,
  method: "GET" | "POST",
): string {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("://") ||
    path.includes("@") ||
    CONTROL_OR_WHITESPACE_PATTERN.test(path)
  ) {
    throw new BachsRequestError({
      message: "Bachs request path must be a fixed root-relative path",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method,
    });
  }

  const pathnameBeforeQuery = path.split(/[?#]/, 1)[0] ?? "";
  const segments = pathnameBeforeQuery.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new BachsRequestError({
      message: "Bachs request path must not contain dot segments",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method,
    });
  }

  let resolved: URL;
  try {
    resolved = new URL(path, origin);
  } catch {
    throw new BachsRequestError({
      message: "Bachs request path is not a valid URL path",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method,
    });
  }

  if (resolved.origin !== origin) {
    throw new BachsRequestError({
      message: "Bachs request path must not override the configured origin",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method,
    });
  }

  return origin + path;
}

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError";
}

function isRedirectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (/redirect/i.test(error.message)) return true;
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error && /redirect/i.test(cause.message);
}

/**
 * Executes a server-only REST request against the configured Bachs API origin.
 *
 * - A `body` selects `POST` and requires a non-empty `key` (`Idempotency-Key`).
 * - Disallows HTTP redirects (`redirect: "error"`).
 * - Decodes only 2xx responses against `schema`.
 * - Classifies errors without leaking raw provider bodies, tokens, credentials,
 *   or account details.
 */
export async function bachsRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> {
  const method: "GET" | "POST" = options.body !== undefined ? "POST" : "GET";
  const config = requireBachsApiConfig();
  const requestUrl = assertSafeBachsPath(path, config.origin, method);

  const trimmedKey = options.key?.trim();
  if (method === "POST" && !trimmedKey) {
    throw new BachsRequestError({
      message: "Idempotency key is required for Bachs POST requests",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method,
    });
  }

  const trimmedAccountId = options.accountId?.trim();
  if (options.accountId !== undefined && !trimmedAccountId) {
    throw new BachsRequestError({
      message: "Account ID must be non-empty when provided",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method,
    });
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_BACHS_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new BachsRequestError({
      message: "Request timeout must be a positive number",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method,
    });
  }

  const headers = new Headers({
    Authorization: "Bearer " + config.apiKey,
    "Content-Type": "application/json",
  });
  if (trimmedAccountId) headers.set("X-Account-Id", trimmedAccountId);
  if (trimmedKey) headers.set("Idempotency-Key", trimmedKey);

  let response: Response;
  try {
    response = await fetch(requestUrl, {
      method,
      headers,
      redirect: "error",
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new BachsRequestError({
        message: "Bachs API request timed out",
        code: "TIMEOUT",
        retryable: true,
        outcome: "unknown",
        method,
      });
    }
    if (isRedirectError(error)) {
      throw new BachsRequestError({
        message: "Bachs API redirect was rejected",
        code: "REDIRECT_DISALLOWED",
        retryable: false,
        outcome: "definitive",
        method,
      });
    }
    throw new BachsRequestError({
      message: "Bachs API network request failed",
      code: "NETWORK_ERROR",
      retryable: true,
      outcome: "unknown",
      method,
    });
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);

    if (response.status >= 300 && response.status < 400) {
      throw new BachsRequestError({
        message: "Bachs API redirect was rejected",
        code: "REDIRECT_DISALLOWED",
        retryable: false,
        outcome: "definitive",
        status: response.status,
        method,
      });
    }

    if (response.status === 429 || response.status === 408) {
      throw new BachsRequestError({
        message: `Bachs API request failed with status ${response.status}`,
        code: "HTTP_ERROR",
        retryable: true,
        outcome: "retryable",
        status: response.status,
        method,
      });
    }

    if (response.status >= 500) {
      throw new BachsRequestError({
        message: `Bachs API request failed with status ${response.status}`,
        code: "HTTP_ERROR",
        retryable: true,
        outcome: "unknown",
        status: response.status,
        method,
      });
    }

    throw new BachsRequestError({
      message: `Bachs API request failed with status ${response.status}`,
      code: "HTTP_ERROR",
      retryable: false,
      outcome: "definitive",
      status: response.status,
      method,
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new BachsRequestError({
      message: "Bachs API returned malformed JSON",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      status: response.status,
      method,
    });
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new BachsRequestError({
      message: "Bachs API response failed schema validation",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "unknown",
      status: response.status,
      method,
    });
  }

  return parsed.data;
}

/**
 * Executes a direct merchant checkout POST request against Bachs Connect.
 * Rejects missing or blank `accountId` locally even though the Bachs platform
 * API also supports charging the platform's own account when `X-Account-Id`
 * is omitted.
 */
export async function bachsDirectCheckoutRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  options: DirectCheckoutRequestOptions,
): Promise<T> {
  if (
    typeof options.accountId !== "string" ||
    options.accountId.trim().length === 0
  ) {
    throw new BachsRequestError({
      message: "Connected account ID is required for direct checkout requests",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method: "POST",
    });
  }

  if (options.body === undefined || options.body === null) {
    throw new BachsRequestError({
      message: "Request body is required for direct checkout requests",
      code: "INVALID_REQUEST",
      retryable: false,
      outcome: "definitive",
      method: "POST",
    });
  }

  return bachsRequest(path, schema, options);
}
