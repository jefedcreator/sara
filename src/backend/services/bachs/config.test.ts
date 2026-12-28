import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readBachsConfig,
  requireBachsApiConfig,
  requireBachsWebhookSecret,
} from "./config";

describe("readBachsConfig", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    for (const key of [
      "BACHS_ENV",
      "BACHS_CHECKOUT_MODE",
      "BACHS_API_KEY",
      "BACHS_WEBHOOK_SECRET",
      "BACHS_PLATFORM_FEE_BPS",
      "SKIP_ENV_VALIDATION",
    ]) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  it("permits builds without credentials when checkout mode is off", () => {
    expect(readBachsConfig({})).toEqual({
      environment: "sandbox",
      mode: "off",
      origin: "https://sandbox-api.bachs.io",
      apiKey: undefined,
      webhookSecret: undefined,
      bps: undefined,
    });
  });

  it("maps sandbox and live environments strictly to fixed Bachs API origins", () => {
    const sandbox = readBachsConfig({
      BACHS_ENV: "sandbox",
      BACHS_CHECKOUT_MODE: "pilot",
      BACHS_API_KEY: "sk_sandbox_test123",
      BACHS_WEBHOOK_SECRET: "whsec_sandbox_123",
      BACHS_PLATFORM_FEE_BPS: "150",
    });
    expect(sandbox).toEqual({
      environment: "sandbox",
      mode: "pilot",
      origin: "https://sandbox-api.bachs.io",
      apiKey: "sk_sandbox_test123",
      webhookSecret: "whsec_sandbox_123",
      bps: 150,
    });

    const live = readBachsConfig({
      BACHS_ENV: "live",
      BACHS_CHECKOUT_MODE: "all",
      BACHS_API_KEY: "sk_live_prod123",
      BACHS_WEBHOOK_SECRET: "whsec_live_123",
      BACHS_PLATFORM_FEE_BPS: "0",
    });
    expect(live).toEqual({
      environment: "live",
      mode: "all",
      origin: "https://api.bachs.io",
      apiKey: "sk_live_prod123",
      webhookSecret: "whsec_live_123",
      bps: 0,
    });
  });

  it("rejects unknown checkout modes and environments", () => {
    expect(() =>
      readBachsConfig({ BACHS_CHECKOUT_MODE: "enabled" }),
    ).toThrow(/BACHS_CHECKOUT_MODE/);
    expect(() =>
      readBachsConfig({ BACHS_ENV: "staging" }),
    ).toThrow(/BACHS_ENV/);
  });

  it("rejects missing keys and blank fee for pilot and all modes", () => {
    for (const mode of ["pilot", "all"] as const) {
      expect(() =>
        readBachsConfig({
          BACHS_ENV: "sandbox",
          BACHS_CHECKOUT_MODE: mode,
          BACHS_WEBHOOK_SECRET: "whsec_123",
          BACHS_PLATFORM_FEE_BPS: "100",
        }),
      ).toThrow(/BACHS_API_KEY/);

      expect(() =>
        readBachsConfig({
          BACHS_ENV: "sandbox",
          BACHS_CHECKOUT_MODE: mode,
          BACHS_API_KEY: "sk_sandbox_123",
          BACHS_WEBHOOK_SECRET: "   ",
          BACHS_PLATFORM_FEE_BPS: "100",
        }),
      ).toThrow(/BACHS_WEBHOOK_SECRET/);

      expect(() =>
        readBachsConfig({
          BACHS_ENV: "sandbox",
          BACHS_CHECKOUT_MODE: mode,
          BACHS_API_KEY: "sk_sandbox_123",
          BACHS_WEBHOOK_SECRET: "whsec_123",
          BACHS_PLATFORM_FEE_BPS: "",
        }),
      ).toThrow(/BACHS_PLATFORM_FEE_BPS/);
    }
  });

  it("rejects invalid fee basis points values", () => {
    for (const bad of ["-1", "1.5", "10000", "abc"]) {
      expect(() =>
        readBachsConfig({
          BACHS_ENV: "sandbox",
          BACHS_CHECKOUT_MODE: "off",
          BACHS_PLATFORM_FEE_BPS: bad,
        }),
      ).toThrow(/BACHS_PLATFORM_FEE_BPS/);
    }
  });

  it("validates API key prefixes against the environment origin", () => {
    expect(() =>
      readBachsConfig({
        BACHS_ENV: "sandbox",
        BACHS_CHECKOUT_MODE: "off",
        BACHS_API_KEY: "sk_live_wrong_env",
      }),
    ).toThrow(/sk_sandbox_/);

    expect(() =>
      readBachsConfig({
        BACHS_ENV: "live",
        BACHS_CHECKOUT_MODE: "off",
        BACHS_API_KEY: "sk_sandbox_wrong_env",
      }),
    ).toThrow(/sk_live_/);

    expect(() =>
      readBachsConfig({
        BACHS_ENV: "sandbox",
        BACHS_CHECKOUT_MODE: "off",
        BACHS_API_KEY: "pk_sandbox_not_secret",
      }),
    ).toThrow(/sk_sandbox_/);

    expect(() =>
      readBachsConfig({
        BACHS_ENV: "sandbox",
        BACHS_CHECKOUT_MODE: "off",
        BACHS_API_KEY: "sk_sandbox_",
      }),
    ).toThrow(/BACHS_API_KEY/);
  });

  it("requires API key and webhook secret independently even when checkout mode is off", () => {
    const apiOnlyEnv = {
      BACHS_ENV: "sandbox",
      BACHS_CHECKOUT_MODE: "off",
      BACHS_API_KEY: "sk_sandbox_refresh_only",
    };
    expect(requireBachsApiConfig(apiOnlyEnv)).toEqual({
      environment: "sandbox",
      origin: "https://sandbox-api.bachs.io",
      apiKey: "sk_sandbox_refresh_only",
    });
    expect(() => requireBachsWebhookSecret(apiOnlyEnv)).toThrow(
      /BACHS_WEBHOOK_SECRET/,
    );

    const webhookOnlyEnv = {
      BACHS_ENV: "live",
      BACHS_CHECKOUT_MODE: "off",
      BACHS_WEBHOOK_SECRET: "whsec_inbound_only",
    };
    expect(requireBachsWebhookSecret(webhookOnlyEnv)).toBe("whsec_inbound_only");
    expect(() => requireBachsApiConfig(webhookOnlyEnv)).toThrow(/BACHS_API_KEY/);
  });

  it("keeps outbound API config and inbound webhook verification independent in active modes", () => {
    expect(
      requireBachsWebhookSecret({
        BACHS_ENV: "sandbox",
        BACHS_CHECKOUT_MODE: "pilot",
        BACHS_WEBHOOK_SECRET: "whsec_only",
      }),
    ).toBe("whsec_only");

    expect(
      requireBachsApiConfig({
        BACHS_ENV: "live",
        BACHS_CHECKOUT_MODE: "all",
        BACHS_API_KEY: "sk_live_only",
      }),
    ).toEqual({
      environment: "live",
      origin: "https://api.bachs.io",
      apiKey: "sk_live_only",
    });
  });

  it("decouples requireBachsWebhookSecret and requireBachsApiConfig from unrelated malformed env vars", () => {
    expect(
      requireBachsWebhookSecret({
        BACHS_ENV: "sandbox",
        BACHS_WEBHOOK_SECRET: "whsec_valid_secret",
        BACHS_API_KEY: "sk_live_wrong_prefix",
        BACHS_PLATFORM_FEE_BPS: "not_a_number",
        BACHS_CHECKOUT_MODE: "invalid_mode",
      }),
    ).toBe("whsec_valid_secret");

    expect(
      requireBachsApiConfig({
        BACHS_ENV: "live",
        BACHS_API_KEY: "sk_live_valid_key",
        BACHS_PLATFORM_FEE_BPS: "not_a_number",
        BACHS_CHECKOUT_MODE: "invalid_mode",
      }),
    ).toEqual({
      environment: "live",
      origin: "https://api.bachs.io",
      apiKey: "sk_live_valid_key",
    });

    expect(() =>
      requireBachsWebhookSecret({
        BACHS_ENV: "staging",
        BACHS_WEBHOOK_SECRET: "whsec_valid_secret",
      }),
    ).toThrow(/BACHS_ENV/);

    expect(() =>
      requireBachsApiConfig({
        BACHS_ENV: "live",
        BACHS_API_KEY: "sk_sandbox_wrong_env",
      }),
    ).toThrow(/sk_live_/);
  });

  it("parses process.env again at use even when SKIP_ENV_VALIDATION is set", () => {
    process.env.SKIP_ENV_VALIDATION = "1";
    process.env.BACHS_ENV = "live";
    process.env.BACHS_CHECKOUT_MODE = "pilot";
    process.env.BACHS_API_KEY = "sk_sandbox_wrong";
    process.env.BACHS_WEBHOOK_SECRET = "whsec_123";
    process.env.BACHS_PLATFORM_FEE_BPS = "100";

    expect(() => readBachsConfig()).toThrow(/sk_live_/);
  });

  it("never exposes Bachs secrets as NEXT_PUBLIC_ variables in src/env.js", () => {
    const envFilePath = path.resolve(process.cwd(), "src/env.js");
    const envSource = fs.readFileSync(envFilePath, "utf8");
    expect(envSource).not.toMatch(/NEXT_PUBLIC_BACHS/);
    expect(envSource).toContain("BACHS_ENV");
    expect(envSource).toContain("BACHS_CHECKOUT_MODE");
    expect(envSource).toContain("BACHS_API_KEY");
    expect(envSource).toContain("BACHS_WEBHOOK_SECRET");
    expect(envSource).toContain("BACHS_PLATFORM_FEE_BPS");
  });
});
