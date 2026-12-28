import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  BachsRequestError,
  bachsDirectCheckoutRequest,
  bachsRequest,
} from "./client";
import {
  BACHS_CHECKOUT_ORIGIN,
  BACHS_CONNECT_ORIGIN,
  buildBachsPath,
  checkoutUrl,
  connectUrl,
  createBachsOriginUrlSchema,
  encodeBachsId,
} from "./contracts";

describe("Bachs contracts", () => {
  it("rejects a checkout URL on another host", () => {
    expect(
      checkoutUrl.safeParse("https://checkout.bachs.io.example.org/a").success,
    ).toBe(false);
    expect(checkoutUrl.safeParse("https://checkout.bachs.io/c/a").success).toBe(
      true,
    );
  });

  it("enforces HTTPS, exact approved origin, and no credentials on checkout and connect URLs", () => {
    expect(
      checkoutUrl.safeParse("http://checkout.bachs.io/c/session_1").success,
    ).toBe(false);
    expect(
      checkoutUrl.safeParse("https://sub.checkout.bachs.io/c/session_1").success,
    ).toBe(false);
    expect(
      checkoutUrl.safeParse("https://user:pass@checkout.bachs.io/c/session_1")
        .success,
    ).toBe(false);
    expect(
      checkoutUrl.safeParse("https://user@checkout.bachs.io/c/session_1")
        .success,
    ).toBe(false);
    expect(
      checkoutUrl.safeParse("https://checkout.bachs.io:8443/c/session_1")
        .success,
    ).toBe(false);

    expect(
      connectUrl.safeParse("https://connect.bachs.io/onboard/tok_123").success,
    ).toBe(true);
    expect(
      connectUrl.safeParse("https://connect.bachs.io.evil.test/onboard/tok_123")
        .success,
    ).toBe(false);
    expect(
      connectUrl.safeParse("https://dashboard.connect.bachs.io/onboard/tok_123")
        .success,
    ).toBe(false);
    expect(
      connectUrl.safeParse("https://user:secret@connect.bachs.io/onboard/tok")
        .success,
    ).toBe(false);

    const multiOrigin = createBachsOriginUrlSchema([
      BACHS_CHECKOUT_ORIGIN,
      BACHS_CONNECT_ORIGIN,
    ]);
    expect(
      multiOrigin.safeParse("https://checkout.bachs.io/c/1").success,
    ).toBe(true);
    expect(
      multiOrigin.safeParse("https://connect.bachs.io/d/1").success,
    ).toBe(true);
    expect(multiOrigin.safeParse("https://api.bachs.io/v1").success).toBe(
      false,
    );
  });

  it("encodes provider IDs safely for fixed internal paths", () => {
    expect(encodeBachsId("acct_123")).toBe("acct_123");
    expect(encodeBachsId("acct/123?foo=bar#baz")).toBe(
      "acct%2F123%3Ffoo%3Dbar%23baz",
    );
    expect(buildBachsPath("/v1/accounts", "acct_1/2", "/links")).toBe(
      "/v1/accounts/acct_1%2F2/links",
    );

    for (const bad of ["", "   ", ".", "..", "acct\n123"]) {
      expect(() => encodeBachsId(bad)).toThrow(/Invalid Bachs/);
    }
  });
});

describe("bachsRequest", () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.BACHS_ENV = "sandbox";
    process.env.BACHS_CHECKOUT_MODE = "off";
    process.env.BACHS_API_KEY = "sk_sandbox_secret_key_999";
    delete process.env.BACHS_WEBHOOK_SECRET;
    delete process.env.BACHS_PLATFORM_FEE_BPS;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    for (const key of [
      "BACHS_ENV",
      "BACHS_CHECKOUT_MODE",
      "BACHS_API_KEY",
      "BACHS_WEBHOOK_SECRET",
      "BACHS_PLATFORM_FEE_BPS",
    ]) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  it("sends exact headers on GET, works when checkout mode is off, and validates 2xx responses", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ id: "acct_123", chargesEnabled: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({
      id: z.string(),
      chargesEnabled: z.boolean(),
    });

    const result = await bachsRequest("/v1/accounts/acct_123", schema);
    expect(result).toEqual({ id: "acct_123", chargesEnabled: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://sandbox-api.bachs.io/v1/accounts/acct_123");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.body).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);

    const headers = init.headers as Headers;
    expect(Array.from(headers.entries()).sort()).toEqual([
      ["authorization", "Bearer sk_sandbox_secret_key_999"],
      ["content-type", "application/json"],
    ]);
  });

  it("sends POST with JSON body, X-Account-Id, and Idempotency-Key", async () => {
    process.env.BACHS_ENV = "live";
    process.env.BACHS_API_KEY = "sk_live_prod_key_777";

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: "cs_live_1",
          url: "https://checkout.bachs.io/c/cs_live_1",
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({
      id: z.string(),
      url: checkoutUrl,
    });

    const body = { amount: "5000.00", currency: "NGN" };
    const result = await bachsRequest("/v1/checkout/sessions", schema, {
      accountId: "acct_merchant_1",
      key: "idem_checkout_1",
      body,
    });

    expect(result).toEqual({
      id: "cs_live_1",
      url: "https://checkout.bachs.io/c/cs_live_1",
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.bachs.io/v1/checkout/sessions");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.cache).toBe("no-store");
    expect(init.body).toBe(JSON.stringify(body));

    const headers = init.headers as Headers;
    expect(Array.from(headers.entries()).sort()).toEqual([
      ["authorization", "Bearer sk_live_prod_key_777"],
      ["content-type", "application/json"],
      ["idempotency-key", "idem_checkout_1"],
      ["x-account-id", "acct_merchant_1"],
    ]);
  });

  it("requires an Idempotency-Key for every POST before calling fetch", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({ id: z.string() });

    for (const key of [undefined, "", "   "]) {
      await expect(
        bachsRequest("/v1/accounts", schema, {
          key,
          body: { businessName: "Acme" },
        }),
      ).rejects.toMatchObject({
        name: "BachsRequestError",
        code: "INVALID_REQUEST",
        retryable: false,
        outcome: "definitive",
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects direct checkout locally when accountId is missing, even though platform API allows omitting it", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({ id: z.string(), url: checkoutUrl });

    for (const badAccountId of ["", "   ", undefined as unknown as string]) {
      await expect(
        bachsDirectCheckoutRequest("/v1/checkout/sessions", schema, {
          accountId: badAccountId,
          key: "idem_checkout_missing_acct",
          body: { amount: "2500.00", currency: "NGN" },
        }),
      ).rejects.toMatchObject({
        name: "BachsRequestError",
        code: "INVALID_REQUEST",
        retryable: false,
        outcome: "definitive",
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends direct checkout requests when accountId, key, and body are provided", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: "cs_test_1",
          url: "https://checkout.bachs.io/c/cs_test_1",
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const schema = z.object({ id: z.string(), url: checkoutUrl });
    const res = await bachsDirectCheckoutRequest(
      "/v1/checkout/sessions",
      schema,
      {
        accountId: "acct_merchant_42",
        key: "idem_checkout_42",
        body: { amount: "1000.00", currency: "NGN" },
      },
    );

    expect(res.id).toBe("cs_test_1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get("X-Account-Id")).toBe("acct_merchant_42");
    expect(headers.get("Idempotency-Key")).toBe("idem_checkout_42");
  });

  it("rejects non-relative or origin-escaping paths before calling fetch", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const schema = z.object({ ok: z.boolean() });

    for (const badPath of [
      "https://evil.example/v1/accounts",
      "//evil.example/v1/accounts",
      "v1/accounts",
      "/v1/../admin",
      "/v1/accounts@evil.example",
    ]) {
      await expect(bachsRequest(badPath, schema)).rejects.toMatchObject({
        code: "INVALID_REQUEST",
        retryable: false,
        outcome: "definitive",
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("classifies timeout as retryable with unknown outcome", async () => {
    const timeoutErr = new DOMException("The operation was aborted", "TimeoutError");
    globalThis.fetch = vi.fn(async () => {
      throw timeoutErr;
    }) as unknown as typeof fetch;

    await expect(
      bachsRequest("/v1/checkout/sessions", z.object({ id: z.string() }), {
        accountId: "acct_1",
        key: "idem_timeout",
        body: { amount: "100.00" },
      }),
    ).rejects.toMatchObject({
      name: "BachsRequestError",
      code: "TIMEOUT",
      retryable: true,
      outcome: "unknown",
    });
  });

  it("classifies network errors as retryable with unknown outcome and rejects redirects definitively", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;

    await expect(
      bachsRequest("/v1/accounts/acct_1", z.object({ id: z.string() })),
    ).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      retryable: true,
      outcome: "unknown",
    });

    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("unexpected redirect");
    }) as unknown as typeof fetch;

    await expect(
      bachsRequest("/v1/accounts/acct_1", z.object({ id: z.string() })),
    ).rejects.toMatchObject({
      code: "REDIRECT_DISALLOWED",
      retryable: false,
      outcome: "definitive",
    });
  });

  it("classifies 401, 429, and 500 with safe retry semantics and leaks no secrets or provider bodies", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const consoleWarnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const consoleLogSpy = vi
      .spyOn(console, "log")
      .mockImplementation(() => undefined);

    const sensitiveBody = JSON.stringify({
      error: "secret_provider_detail_do_not_log",
      token: "tok_super_secret_url_token",
      account: "acct_sensitive_999",
    });

    const cases = [
      {
        status: 401,
        retryable: false,
        outcome: "definitive",
      },
      {
        status: 429,
        retryable: true,
        outcome: "retryable",
      },
      {
        status: 500,
        retryable: true,
        outcome: "unknown",
      },
    ] as const;

    for (const testCase of cases) {
      globalThis.fetch = vi.fn(async () =>
        new Response(sensitiveBody, {
          status: testCase.status,
          headers: { "Content-Type": "application/json" },
        }),
      ) as unknown as typeof fetch;

      let caught: unknown;
      try {
        await bachsRequest(
          "/v1/checkout/sessions",
          z.object({ id: z.string() }),
          {
            accountId: "acct_sensitive_999",
            key: "idem_secret_key_888",
            body: { amount: "5000.00", secretNote: "body_secret_777" },
          },
        );
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(BachsRequestError);
      const err = caught as BachsRequestError;
      expect(err.code).toBe("HTTP_ERROR");
      expect(err.status).toBe(testCase.status);
      expect(err.retryable).toBe(testCase.retryable);
      expect(err.outcome).toBe(testCase.outcome);

      const serialized = JSON.stringify({
        message: err.message,
        code: err.code,
        status: err.status,
        method: err.method,
        cause: err.cause,
      });
      for (const secret of [
        "sk_sandbox_secret_key_999",
        "secret_provider_detail_do_not_log",
        "tok_super_secret_url_token",
        "acct_sensitive_999",
        "idem_secret_key_888",
        "body_secret_777",
      ]) {
        expect(serialized).not.toContain(secret);
      }
    }

    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(consoleWarnSpy).not.toHaveBeenCalled();
    expect(consoleLogSpy).not.toHaveBeenCalled();
  });

  it("classifies malformed JSON and schema-invalid 2xx responses as unknown without leaking payload tokens", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response("not-json-secret-token-xyz", { status: 200 }),
    ) as unknown as typeof fetch;

    let jsonErr: unknown;
    try {
      await bachsRequest("/v1/accounts/acct_1", z.object({ id: z.string() }));
    } catch (error) {
      jsonErr = error;
    }

    expect(jsonErr).toBeInstanceOf(BachsRequestError);
    expect(jsonErr).toMatchObject({
      code: "INVALID_RESPONSE",
      status: 200,
      retryable: false,
      outcome: "unknown",
    });
    expect((jsonErr as BachsRequestError).message).not.toContain(
      "not-json-secret-token-xyz",
    );

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: "cs_1",
          url: "https://checkout.bachs.io.evil.example/c/tok_leak_123",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    let schemaErr: unknown;
    try {
      await bachsRequest(
        "/v1/checkout/sessions",
        z.object({ id: z.string(), url: checkoutUrl }),
        {
          accountId: "acct_1",
          key: "idem_schema",
          body: { amount: "100.00" },
        },
      );
    } catch (error) {
      schemaErr = error;
    }

    expect(schemaErr).toBeInstanceOf(BachsRequestError);
    expect(schemaErr).toMatchObject({
      code: "INVALID_RESPONSE",
      status: 200,
      retryable: false,
      outcome: "unknown",
    });
    expect((schemaErr as BachsRequestError).message).not.toContain(
      "tok_leak_123",
    );
  });
});
