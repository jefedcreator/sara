export type BachsEnvironment = "sandbox" | "live";
export type BachsCheckoutMode = "off" | "pilot" | "all";
export type BachsOrigin =
  | "https://sandbox-api.bachs.io"
  | "https://api.bachs.io";

export interface BachsConfig {
  environment: BachsEnvironment;
  mode: BachsCheckoutMode;
  origin: BachsOrigin;
  apiKey: string | undefined;
  webhookSecret: string | undefined;
  bps: number | undefined;
}

export interface BachsApiConfig {
  environment: BachsEnvironment;
  origin: BachsOrigin;
  apiKey: string;
}

export const BACHS_ORIGINS: Record<BachsEnvironment, BachsOrigin> = {
  sandbox: "https://sandbox-api.bachs.io",
  live: "https://api.bachs.io",
};

export const BACHS_KEY_PREFIXES: Record<BachsEnvironment, string> = {
  sandbox: "sk_sandbox_",
  live: "sk_live_",
};

function readOptionalTrimmed(
  source: Record<string, string | undefined>,
  key: string,
): string | undefined {
  const raw = source[key];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseEnvironment(
  source: Record<string, string | undefined>,
): BachsEnvironment {
  const raw = readOptionalTrimmed(source, "BACHS_ENV") ?? "sandbox";
  if (raw === "sandbox" || raw === "live") {
    return raw;
  }
  throw new Error(
    `Invalid BACHS_ENV "${raw}": expected "sandbox" or "live"`,
  );
}

function parseCheckoutMode(
  source: Record<string, string | undefined>,
): BachsCheckoutMode {
  const raw = readOptionalTrimmed(source, "BACHS_CHECKOUT_MODE") ?? "off";
  if (raw === "off" || raw === "pilot" || raw === "all") {
    return raw;
  }
  throw new Error(
    `Invalid BACHS_CHECKOUT_MODE "${raw}": expected "off", "pilot", or "all"`,
  );
}

function validateApiKey(
  apiKey: string,
  environment: BachsEnvironment,
  origin: BachsOrigin,
): string {
  const expectedPrefix = BACHS_KEY_PREFIXES[environment];
  if (!apiKey.startsWith(expectedPrefix)) {
    throw new Error(
      `Invalid BACHS_API_KEY: expected prefix "${expectedPrefix}" for ${environment} (${origin})`,
    );
  }
  if (apiKey.length <= expectedPrefix.length) {
    throw new Error(
      `Invalid BACHS_API_KEY: key must include token material after "${expectedPrefix}"`,
    );
  }
  return apiKey;
}

function parseOptionalBps(
  source: Record<string, string | undefined>,
): number | undefined {
  const raw = readOptionalTrimmed(source, "BACHS_PLATFORM_FEE_BPS");
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `Invalid BACHS_PLATFORM_FEE_BPS "${raw}": expected an integer between 0 and 9999`,
    );
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed >= 10000) {
    throw new Error(
      `Invalid BACHS_PLATFORM_FEE_BPS "${raw}": expected an integer between 0 and 9999`,
    );
  }
  return parsed;
}

function parseBaseBachsConfig(
  source: Record<string, string | undefined>,
): BachsConfig {
  const environment = parseEnvironment(source);
  const mode = parseCheckoutMode(source);
  const origin = BACHS_ORIGINS[environment];
  const rawApiKey = readOptionalTrimmed(source, "BACHS_API_KEY");
  const apiKey =
    rawApiKey !== undefined
      ? validateApiKey(rawApiKey, environment, origin)
      : undefined;
  const webhookSecret = readOptionalTrimmed(source, "BACHS_WEBHOOK_SECRET");
  const bps = parseOptionalBps(source);

  return {
    environment,
    mode,
    origin,
    apiKey,
    webhookSecret,
    bps,
  };
}

/**
 * Reads and validates Bachs Connect configuration directly from the runtime
 * environment on every call, even if build-time env validation was skipped.
 *
 * When `BACHS_CHECKOUT_MODE=off`, credentials and fee bps may be omitted so
 * builds succeed without secrets. When `pilot` or `all`, API key, webhook
 * secret, and fee bps (including explicit `0`) are all required.
 */
export function readBachsConfig(
  source: Record<string, string | undefined> = process.env,
): BachsConfig {
  const config = parseBaseBachsConfig(source);

  if (config.mode !== "off") {
    if (!config.apiKey) {
      throw new Error(
        `BACHS_API_KEY is required when BACHS_CHECKOUT_MODE="${config.mode}"`,
      );
    }
    if (!config.webhookSecret) {
      throw new Error(
        `BACHS_WEBHOOK_SECRET is required when BACHS_CHECKOUT_MODE="${config.mode}"`,
      );
    }
    if (config.bps === undefined) {
      throw new Error(
        `BACHS_PLATFORM_FEE_BPS is required when BACHS_CHECKOUT_MODE="${config.mode}" (use "0" for zero commission)`,
      );
    }
  }

  return config;
}

/**
 * Validates and returns the outbound Bachs API configuration (origin + API key).
 * Independent of inbound webhook verification and works even when checkout mode is `off`
 * (e.g. for connected-account refresh).
 */
export function requireBachsApiConfig(
  source: Record<string, string | undefined> = process.env,
): BachsApiConfig {
  const environment = parseEnvironment(source);
  const origin = BACHS_ORIGINS[environment];
  const rawApiKey = readOptionalTrimmed(source, "BACHS_API_KEY");
  if (!rawApiKey) {
    throw new Error(
      `BACHS_API_KEY is required for outbound Bachs API calls (${origin})`,
    );
  }
  const apiKey = validateApiKey(rawApiKey, environment, origin);
  return {
    environment,
    origin,
    apiKey,
  };
}

/**
 * Validates and returns the inbound Bachs webhook signing secret.
 * Independent of outbound API credentials and works even when checkout mode is `off`.
 */
export function requireBachsWebhookSecret(
  source: Record<string, string | undefined> = process.env,
): string {
  parseEnvironment(source);
  const webhookSecret = readOptionalTrimmed(source, "BACHS_WEBHOOK_SECRET");
  if (!webhookSecret) {
    throw new Error(
      "BACHS_WEBHOOK_SECRET is required for inbound Bachs webhook verification",
    );
  }
  return webhookSecret;
}
