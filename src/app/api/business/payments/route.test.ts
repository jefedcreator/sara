import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  authenticatedCookies,
  createMockRequest,
  mockAuthenticatedSession,
} from "@/backend/test-utils/mock-request";
import { paymentSetupSchema } from "@/backend/validators/payment-setup.validator";

vi.mock("@/server/db", () => ({
  db: {
    session: { findUnique: vi.fn(), delete: vi.fn() },
    merchantAccount: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/backend/services/bachs/accounts", () => ({
  openAccount: vi.fn(),
  refreshAccount: vi.fn(),
  accountLink: vi.fn(),
}));

vi.mock("@/backend/services/bachs/config", () => ({
  readBachsConfig: vi.fn(),
}));

import {
  accountLink,
  openAccount,
  refreshAccount,
} from "@/backend/services/bachs/accounts";
import { BachsRequestError } from "@/backend/services/bachs/client";
import { readBachsConfig } from "@/backend/services/bachs/config";
import { db } from "@/server/db";

import { GET, POST } from "./route";

const mockedDb = db as any;
const mockedOpenAccount = vi.mocked(openAccount);
const mockedRefreshAccount = vi.mocked(refreshAccount);
const mockedAccountLink = vi.mocked(accountLink);
const mockedReadConfig = vi.mocked(readBachsConfig);

const USER = { id: "user_1", name: "Tobi Adeyemi", email: "tobi@example.com" };
const BUSINESS = {
  id: "biz_1",
  ownerId: USER.id,
  name: "Tobi Beauty",
  slug: "tobi-beauty",
  currency: "NGN",
};

const MERCHANT = {
  id: "merch_1",
  businessId: BUSINESS.id,
  environment: "sandbox",
  accountId: "acct_bachs_123",
  setupDigest: "secret_digest_hex",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
  enrolled: true,
  card: true,
  transfer: true,
  payouts: true,
  bankReady: true,
  state: "ACTIVE",
  checkedAt: new Date("2026-01-02T00:00:00Z"),
  revision: 2,
};

function makePostRequest(
  body: unknown,
  options?: {
    authenticated?: boolean;
    origin?: string | null;
    secFetchSite?: string;
  },
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options?.origin !== null) {
    headers.origin = options?.origin ?? "http://localhost:3000";
  }
  if (options?.secFetchSite) {
    headers["sec-fetch-site"] = options.secFetchSite;
  }
  return createMockRequest({
    method: "POST",
    url: "http://localhost:3000/api/business/payments",
    cookies: options?.authenticated === false ? {} : authenticatedCookies(),
    headers,
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthenticatedSession(mockedDb, { user: USER, business: BUSINESS });
  mockedReadConfig.mockReturnValue({
    environment: "sandbox",
    mode: "all",
    origin: "https://sandbox-api.bachs.io",
    apiKey: "sk_sandbox_test",
    webhookSecret: "whsec_test",
    bps: 150,
  });
  mockedDb.merchantAccount.findUnique.mockResolvedValue(null);
});

describe("paymentSetupSchema strict validation", () => {
  it("rejects an attempt to select another merchant", () => {
    expect(
      paymentSetupSchema.safeParse({
        action: "dashboard",
        accountId: "acct_other",
      }).success,
    ).toBe(false);
    expect(
      paymentSetupSchema.safeParse({
        action: "refresh",
        businessId: "biz_other",
      }).success,
    ).toBe(false);
    expect(
      paymentSetupSchema.safeParse({
        action: "resume",
        merchantId: "merch_other",
      }).success,
    ).toBe(false);
  });
});

describe("GET /api/business/payments", () => {
  it("returns 401 when unauthenticated", async () => {
    mockedDb.session.findUnique.mockResolvedValue(null);
    const request = createMockRequest({
      method: "GET",
      url: "http://localhost:3000/api/business/payments",
    });

    const response = await GET(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 404 when the user has no business", async () => {
    mockAuthenticatedSession(mockedDb, { user: USER, business: null });
    const request = createMockRequest({
      method: "GET",
      url: "http://localhost:3000/api/business/payments",
      cookies: authenticatedCookies(),
    });

    const response = await GET(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 403 on cross-owner mismatch", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, ownerId: "other_user" },
    });
    const request = createMockRequest({
      method: "GET",
      url: "http://localhost:3000/api/business/payments",
      cookies: authenticatedCookies(),
    });

    const response = await GET(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns owner-safe status with no-store and makes no state changes", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue(MERCHANT);
    const request = createMockRequest({
      method: "GET",
      url: "http://localhost:3000/api/business/payments",
      cookies: authenticatedCookies(),
    });

    const response = await GET(request, { params: Promise.resolve({}) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.data).toMatchObject({
      connected: true,
      state: "ACTIVE",
      enrolled: true,
      card: true,
      transfer: true,
      payouts: true,
      bankReady: true,
      canCollect: true,
    });
    expect(body.data).not.toHaveProperty("accountId");
    expect(body.data).not.toHaveProperty("setupDigest");
    expect(mockedOpenAccount).not.toHaveBeenCalled();
    expect(mockedRefreshAccount).not.toHaveBeenCalled();
    expect(mockedAccountLink).not.toHaveBeenCalled();
  });
});

describe("POST /api/business/payments", () => {
  it("returns 401 when unauthenticated", async () => {
    mockedDb.session.findUnique.mockResolvedValue(null);
    const response = await POST(
      makePostRequest({ action: "refresh" }, { authenticated: false }),
      { params: Promise.resolve({}) },
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects cross-origin and missing-origin cookie POST requests with 403", async () => {
    const crossOrigin = await POST(
      makePostRequest({ action: "refresh" }, { origin: "https://evil.example" }),
      { params: Promise.resolve({}) },
    );
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get("cache-control")).toBe("no-store");

    const missingOrigin = await POST(
      makePostRequest({ action: "refresh" }, { origin: null }),
      { params: Promise.resolve({}) },
    );
    expect(missingOrigin.status).toBe(403);

    const crossSiteFetch = await POST(
      makePostRequest(
        { action: "refresh" },
        { origin: "http://localhost:3000", secFetchSite: "cross-site" },
      ),
      { params: Promise.resolve({}) },
    );
    expect(crossSiteFetch.status).toBe(403);
  });

  it("returns 422 with no-store on missing body or extra cross-merchant fields", async () => {
    const emptyRes = await POST(makePostRequest(undefined), {
      params: Promise.resolve({}),
    });
    expect(emptyRes.status).toBe(422);
    expect(emptyRes.headers.get("cache-control")).toBe("no-store");

    const extraFieldRes = await POST(
      makePostRequest({ action: "dashboard", accountId: "acct_other" }),
      { params: Promise.resolve({}) },
    );
    expect(extraFieldRes.status).toBe(422);
    expect(extraFieldRes.headers.get("cache-control")).toBe("no-store");
    expect(mockedAccountLink).not.toHaveBeenCalled();
  });

  it("returns 404 when the user has no business", async () => {
    mockAuthenticatedSession(mockedDb, { user: USER, business: null });
    const response = await POST(makePostRequest({ action: "refresh" }), {
      params: Promise.resolve({}),
    });

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 403 on cross-owner mismatch", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, ownerId: "other_user" },
    });
    const response = await POST(makePostRequest({ action: "refresh" }), {
      params: Promise.resolve({}),
    });

    expect(response.status).toBe(403);
  });

  it("starts verification by opening the account and returning an onboarding link", async () => {
    mockedOpenAccount.mockResolvedValue({ ...MERCHANT, state: "NEW" });
    mockedAccountLink.mockResolvedValue("https://connect.bachs.io/onboard/1");

    const response = await POST(
      makePostRequest({
        action: "start",
        entity: "individual",
        displayName: "Tobi Beauty",
        firstName: "Tobi",
        lastName: "Adeyemi",
        email: "tobi@example.com",
      }),
      { params: Promise.resolve({}) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.data).toEqual({ url: "https://connect.bachs.io/onboard/1" });
    expect(mockedOpenAccount).toHaveBeenCalledWith(BUSINESS.id, {
      action: "start",
      entity: "individual",
      displayName: "Tobi Beauty",
      firstName: "Tobi",
      lastName: "Adeyemi",
      email: "tobi@example.com",
    });
    expect(mockedAccountLink).toHaveBeenCalledWith(MERCHANT.id, "onboarding");
  });

  it("blocks starting online collection for non-NGN businesses with owner guidance", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, currency: "USD" },
    });

    const response = await POST(
      makePostRequest({
        action: "start",
        entity: "individual",
        displayName: "Tobi Beauty",
        firstName: "Tobi",
        lastName: "Adeyemi",
        email: "tobi@example.com",
      }),
      { params: Promise.resolve({}) },
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.message).toMatch(/NGN/i);
    expect(mockedOpenAccount).not.toHaveBeenCalled();
  });

  it("resumes with onboarding for ACTION_REQUIRED and update for ACTIVE/RESTRICTED", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      ...MERCHANT,
      state: "ACTION_REQUIRED",
    });
    mockedAccountLink.mockResolvedValue("https://connect.bachs.io/onboard/2");

    const onboardRes = await POST(makePostRequest({ action: "resume" }), {
      params: Promise.resolve({}),
    });
    expect(onboardRes.status).toBe(200);
    expect(mockedAccountLink).toHaveBeenCalledWith(MERCHANT.id, "onboarding");

    mockedAccountLink.mockClear();
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      ...MERCHANT,
      state: "ACTIVE",
      payouts: false,
    });
    mockedAccountLink.mockResolvedValue("https://connect.bachs.io/update/2");

    const updateRes = await POST(makePostRequest({ action: "resume" }), {
      params: Promise.resolve({}),
    });
    expect(updateRes.status).toBe(200);
    expect(mockedAccountLink).toHaveBeenCalledWith(MERCHANT.id, "update");
  });

  it("refreshes status via Bachs when connected and returns safe projection", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue(MERCHANT);
    mockedRefreshAccount.mockResolvedValue(MERCHANT);

    const response = await POST(makePostRequest({ action: "refresh" }), {
      params: Promise.resolve({}),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mockedRefreshAccount).toHaveBeenCalledWith(MERCHANT.id);
    expect(body.data.canCollect).toBe(true);
    expect(body.data).not.toHaveProperty("accountId");
    expect(body.data).not.toHaveProperty("setupDigest");
  });

  it("requires enabled access for dashboard and returns login link when enabled", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      ...MERCHANT,
      state: "VERIFYING",
      payouts: false,
    });

    const denied = await POST(makePostRequest({ action: "dashboard" }), {
      params: Promise.resolve({}),
    });
    expect(denied.status).toBe(403);
    expect(mockedAccountLink).not.toHaveBeenCalled();

    mockedDb.merchantAccount.findUnique.mockResolvedValue(MERCHANT);
    mockedAccountLink.mockResolvedValue("https://connect.bachs.io/dashboard/1");

    const allowed = await POST(makePostRequest({ action: "dashboard" }), {
      params: Promise.resolve({}),
    });
    const body = await allowed.json();

    expect(allowed.status).toBe(200);
    expect(body.data).toEqual({ url: "https://connect.bachs.io/dashboard/1" });
    expect(mockedAccountLink).toHaveBeenCalledWith(MERCHANT.id, "dashboard");
  });

  it("maps BachsRequestError to a safe 503/502 without leaking provider details", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue(MERCHANT);
    mockedRefreshAccount.mockRejectedValue(
      new BachsRequestError({
        message: "secret provider payload",
        code: "HTTP_ERROR",
        retryable: true,
        outcome: "retryable",
        method: "GET",
        status: 503,
      }),
    );

    const response = await POST(makePostRequest({ action: "refresh" }), {
      params: Promise.resolve({}),
    });
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.message).not.toContain("secret provider payload");
  });
});
