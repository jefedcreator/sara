import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  authenticatedCookies,
  createMockRequest,
  mockAuthenticatedSession,
} from "@/backend/test-utils/mock-request";

vi.mock("@/server/db", () => ({
  db: {
    session: { findUnique: vi.fn(), delete: vi.fn() },
    business: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    merchantAccount: { count: vi.fn() },
    checkoutAttempt: { count: vi.fn() },
    payment: { count: vi.fn() },
    invoice: { count: vi.fn() },
    receipt: { count: vi.fn() },
    booking: { count: vi.fn() },
    order: { count: vi.fn() },
  },
}));

vi.mock("@/backend/services/atlas", () => ({
  atlasService: { geocode: vi.fn() },
}));

import { atlasService } from "@/backend/services/atlas";
import { db } from "@/server/db";

import { DELETE, GET, POST, PUT } from "./route";

const mockedDb = db as any;
const mockedAtlas = atlasService as any;

const USER = { id: "user_1", name: "Owner", email: "owner@example.com" };

const BUSINESS = {
  id: "biz_1",
  ownerId: USER.id,
  name: "Tobi Beauty",
  slug: "tobi-beauty",
  description: "Hair and nails",
  phone: "08031234567",
  email: "owner@example.com",
  address: "12 Admiralty Way, Lekki",
  city: "Lagos",
  state: "Lagos",
  country: "Nigeria",
  logoUrl: null,
  latitude: null,
  longitude: null,
  currency: "NGN",
  sells: "SERVICES",
  offersDelivery: false,
  deliveryFee: null,
  offersPickup: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
  // Sensitive fields that must never be returned to the client
  settlementBank: "044",
  settlementAccount: "0123456789",
  settlementAccountName: "Tobi Beauty Ltd",
  paystackSubaccountCode: "ACCT_secret_123",
  monoAccountId: "mono_secret_123",
  googleCalendarId: "primary",
  googleCalendarAccessToken: "ya29.secret_access",
  googleCalendarRefreshToken: "1//secret_refresh",
  googleCalendarTokenExpiry: new Date("2026-01-03T00:00:00Z"),
  googleCalendarConnectedAt: new Date("2026-01-01T00:00:00Z"),
};

const SECRET_KEYS = [
  "settlementBank",
  "settlementAccount",
  "settlementAccountName",
  "paystackSubaccountCode",
  "monoAccountId",
  "googleCalendarId",
  "googleCalendarAccessToken",
  "googleCalendarRefreshToken",
  "googleCalendarTokenExpiry",
  "googleCalendarConnectedAt",
];

function multipartRequest(form: FormData, origin = "http://localhost:3000") {
  const request = createMockRequest({
    method: "POST",
    url: "http://localhost:3000/api/business",
    cookies: authenticatedCookies(),
    headers: {
      "content-type": "multipart/form-data; boundary=test",
      origin,
    },
  });
  request.formData = async () => form;
  return request;
}

function buildForm() {
  const form = new FormData();
  form.set("name", "Tobi Beauty");
  form.set("address", "12 Admiralty Way, Lekki");
  form.set("country", "Nigeria");
  form.set("sells", "BOTH");
  form.set("offersDelivery", "true");
  form.set("deliveryFee", "3000");
  form.set("offersPickup", "true");
  return form;
}

function resetDeleteCounts() {
  mockedDb.merchantAccount.count.mockResolvedValue(0);
  mockedDb.checkoutAttempt.count.mockResolvedValue(0);
  mockedDb.payment.count.mockResolvedValue(0);
  mockedDb.invoice.count.mockResolvedValue(0);
  mockedDb.receipt.count.mockResolvedValue(0);
  mockedDb.booking.count.mockResolvedValue(0);
  mockedDb.order.count.mockResolvedValue(0);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthenticatedSession(mockedDb, { user: USER, business: BUSINESS });
  mockedDb.business.update.mockResolvedValue(BUSINESS);
  mockedDb.business.delete.mockResolvedValue(BUSINESS);
  resetDeleteCounts();
});

describe("GET /api/business", () => {
  it("returns a safe server projection without bank, OAuth or provider secrets", async () => {
    const request = createMockRequest({
      method: "GET",
      cookies: authenticatedCookies(),
    });

    const response = await GET(request, { params: Promise.resolve({}) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({
      id: "biz_1",
      name: "Tobi Beauty",
      slug: "tobi-beauty",
      currency: "NGN",
    });
    for (const secretKey of SECRET_KEYS) {
      expect(body.data).not.toHaveProperty(secretKey);
    }
  });
});

describe("PUT /api/business", () => {
  it("saves what you sell, delivery and pickup without overwriting currency or leaking secrets", async () => {
    const request = createMockRequest({
      method: "PUT",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: {
        sells: "BOTH",
        offersDelivery: true,
        deliveryFee: 3000,
        offersPickup: true,
      },
    });

    const response = await PUT(request, { params: Promise.resolve({}) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.message).toBe("Business updated successfully");
    expect(mockedDb.business.update).toHaveBeenCalledWith({
      where: { ownerId: USER.id },
      data: expect.objectContaining({
        sells: "BOTH",
        offersDelivery: true,
        deliveryFee: 3000,
        offersPickup: true,
      }),
      select: expect.objectContaining({
        id: true,
        name: true,
        currency: true,
      }),
    });
    const updateCall = mockedDb.business.update.mock.calls[0]![0];
    expect(updateCall.data).not.toHaveProperty("currency");
    for (const secretKey of SECRET_KEYS) {
      expect(body.data).not.toHaveProperty(secretKey);
    }
  });

  it("reuses the saved address when pickup is turned on", async () => {
    const request = createMockRequest({
      method: "PUT",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: { offersPickup: true },
    });

    const response = await PUT(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(200);
    expect(mockedDb.business.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerId: USER.id },
        data: expect.objectContaining({ offersPickup: true }),
      }),
    );
  });

  it("rejects cross-origin PUT requests with 403", async () => {
    const request = createMockRequest({
      method: "PUT",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: { offersPickup: true },
    });

    const response = await PUT(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(403);
    expect(mockedDb.business.update).not.toHaveBeenCalled();
  });

  it("refuses pickup without a business address", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, address: null },
    });

    const request = createMockRequest({
      method: "PUT",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: { offersPickup: true },
    });

    const response = await PUT(request, { params: Promise.resolve({}) });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.message).toBe("Add your business address for pickup");
    expect(mockedDb.business.update).not.toHaveBeenCalled();
  });

  it("refuses an emptied address while pickup is on", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, offersPickup: true },
    });

    const request = createMockRequest({
      method: "PUT",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: { address: "" },
    });

    const response = await PUT(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(400);
    expect(mockedDb.business.update).not.toHaveBeenCalled();
  });

  it("refuses a cleared fee while delivery stays on", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, offersDelivery: true, deliveryFee: 3000 },
    });

    const request = createMockRequest({
      method: "PUT",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: { deliveryFee: null },
    });

    const response = await PUT(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(400);
    expect(mockedDb.business.update).not.toHaveBeenCalled();
  });
});

describe("POST /api/business", () => {
  it("creates an NGN business without monoCode, bank calls, or leaked secrets and returns 201", async () => {
    mockAuthenticatedSession(mockedDb, { user: USER, business: null });
    mockedAtlas.geocode.mockResolvedValue([]);
    mockedDb.business.findUnique.mockResolvedValue(null);
    mockedDb.business.create.mockResolvedValue({
      ...BUSINESS,
      currency: "NGN",
      sells: "BOTH",
      offersDelivery: true,
      deliveryFee: 3000,
      offersPickup: true,
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);

    const response = await POST(multipartRequest(buildForm()), {
      params: Promise.resolve({}),
    });
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.status).toBe(201);
    expect(body.data).toMatchObject({
      currency: "NGN",
      sells: "BOTH",
      offersDelivery: true,
      deliveryFee: 3000,
      offersPickup: true,
    });
    for (const secretKey of SECRET_KEYS) {
      expect(body.data).not.toHaveProperty(secretKey);
    }
    expect(mockedDb.business.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        currency: "NGN",
        slug: "tobi-beauty",
        ownerId: USER.id,
        sells: "BOTH",
        offersDelivery: true,
        deliveryFee: 3000,
        offersPickup: true,
      }),
      select: expect.objectContaining({
        id: true,
        currency: true,
      }),
    });

    // No financial console output like monoCode / accountDetails
    for (const call of logSpy.mock.calls) {
      const joined = call.map(String).join(" ");
      expect(joined).not.toMatch(/monoCode|monoAccountId|accountDetails/i);
    }
    logSpy.mockRestore();
  });

  it("rejects legacy monoCode in the creation body", async () => {
    mockAuthenticatedSession(mockedDb, { user: USER, business: null });
    const form = buildForm();
    form.set("monoCode", "code_legacy");

    const response = await POST(multipartRequest(form), {
      params: Promise.resolve({}),
    });

    expect(response.status).toBe(422);
    expect(mockedDb.business.create).not.toHaveBeenCalled();
  });

  it("rejects cross-origin POST requests with 403", async () => {
    mockAuthenticatedSession(mockedDb, { user: USER, business: null });
    const response = await POST(
      multipartRequest(buildForm(), "https://evil.example"),
      { params: Promise.resolve({}) },
    );

    expect(response.status).toBe(403);
    expect(mockedDb.business.create).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/business", () => {
  it("deletes an unused business with no payment accounts or retained history", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, paystackSubaccountCode: null },
    });

    const request = createMockRequest({
      method: "DELETE",
      cookies: authenticatedCookies(),
      headers: { origin: "http://localhost:3000" },
    });

    const response = await DELETE(request, { params: Promise.resolve({}) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.message).toBe("Business deleted successfully");
    expect(mockedDb.business.delete).toHaveBeenCalledWith({
      where: { ownerId: USER.id },
    });
  });

  it("rejects cross-origin DELETE requests with 403", async () => {
    mockAuthenticatedSession(mockedDb, {
      user: USER,
      business: { ...BUSINESS, paystackSubaccountCode: null },
    });

    const request = createMockRequest({
      method: "DELETE",
      cookies: authenticatedCookies(),
      headers: { origin: "https://evil.example" },
    });

    const response = await DELETE(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(403);
    expect(mockedDb.business.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["active merchant account", () => mockedDb.merchantAccount.count.mockResolvedValue(1)],
    ["outstanding checkout attempt", () => mockedDb.checkoutAttempt.count.mockResolvedValue(1)],
    ["retained payment", () => mockedDb.payment.count.mockResolvedValue(1)],
    ["retained invoice", () => mockedDb.invoice.count.mockResolvedValue(1)],
    ["retained receipt", () => mockedDb.receipt.count.mockResolvedValue(1)],
    ["retained booking", () => mockedDb.booking.count.mockResolvedValue(1)],
    ["retained order", () => mockedDb.order.count.mockResolvedValue(1)],
  ])(
    "blocks deletion with 409 and support instructions when %s exists",
    async (_label, setupProtected) => {
      mockAuthenticatedSession(mockedDb, {
        user: USER,
        business: { ...BUSINESS, paystackSubaccountCode: null },
      });
      setupProtected();

      const request = createMockRequest({
        method: "DELETE",
        cookies: authenticatedCookies(),
        headers: { origin: "http://localhost:3000" },
      });

      const response = await DELETE(request, { params: Promise.resolve({}) });
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.message).toMatch(/support/i);
      expect(mockedDb.business.delete).not.toHaveBeenCalled();
    },
  );

  it("blocks deletion when legacy paystackSubaccountCode is present", async () => {
    const request = createMockRequest({
      method: "DELETE",
      cookies: authenticatedCookies(),
      headers: { origin: "http://localhost:3000" },
    });

    const response = await DELETE(request, { params: Promise.resolve({}) });
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.message).toMatch(/support/i);
    expect(mockedDb.business.delete).not.toHaveBeenCalled();
  });
});
