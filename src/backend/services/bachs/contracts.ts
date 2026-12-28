import { z } from "zod";

export const BACHS_CHECKOUT_ORIGIN = "https://checkout.bachs.io" as const;
export const BACHS_CONNECT_ORIGIN = "https://connect.bachs.io" as const;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

/**
 * Builds a Zod string schema that enforces URL syntax, HTTPS, an exact match
 * against one of the approved origins (never arbitrary subdomains), and no
 * embedded username or password credentials.
 */
export function createBachsOriginUrlSchema(
  approvedOrigins: readonly string[],
): z.ZodType<string> {
  if (approvedOrigins.length === 0) {
    throw new Error("At least one approved Bachs origin is required");
  }

  const normalizedOrigins = new Set<string>();
  for (const origin of approvedOrigins) {
    const parsed = new URL(origin);
    if (
      parsed.protocol !== "https:" ||
      parsed.origin !== origin ||
      parsed.username ||
      parsed.password
    ) {
      throw new Error(`Invalid approved Bachs origin: "${origin}"`);
    }
    normalizedOrigins.add(parsed.origin);
  }

  return z
    .string()
    .url()
    .refine((value) => {
      try {
        const parsed = new URL(value);
        return (
          parsed.protocol === "https:" &&
          normalizedOrigins.has(parsed.origin) &&
          !parsed.username &&
          !parsed.password
        );
      } catch {
        return false;
      }
    }, "URL must use HTTPS on an approved Bachs origin without credentials");
}

export const checkoutUrl = createBachsOriginUrlSchema([BACHS_CHECKOUT_ORIGIN]);
export const connectUrl = createBachsOriginUrlSchema([BACHS_CONNECT_ORIGIN]);

/**
 * Encodes a provider identifier for safe interpolation into a fixed internal
 * Bachs API path segment, rejecting blank values, control characters, and
 * dot-segments that could alter path normalization.
 */
export function encodeBachsId(id: string, label = "provider ID"): string {
  const trimmed = id.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    throw new Error(`Invalid Bachs ${label}`);
  }
  return encodeURIComponent(trimmed);
}

/**
 * Builds a fixed internal Bachs API path with an encoded provider ID segment.
 */
export function buildBachsPath(
  prefix: string,
  id: string,
  suffix = "",
): string {
  if (!prefix.startsWith("/") || prefix.startsWith("//")) {
    throw new Error("Bachs path prefix must be a fixed root-relative path");
  }
  if (suffix.length > 0 && (!suffix.startsWith("/") || suffix.startsWith("//"))) {
    throw new Error("Bachs path suffix must start with a single slash");
  }
  const cleanPrefix = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return `${cleanPrefix}/${encodeBachsId(id)}${suffix}`;
}
