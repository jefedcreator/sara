import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type CheckoutAttempt, type MerchantAccount } from "@prisma/client";
import {
  authenticatedCookies,
  createMockRequest,
  mockAuthenticatedSession,
} from "@/backend/test-utils/mock-request";

vi.mock("@/server/db", () => {
  const db: any = {
    session: { findUnique: vi.fn(), delete: vi.fn() },
    service: { findUnique: vi.fn() },
    merchantAccount: { findUnique: vi.fn() },
    checkoutAttempt: { findUnique: vi.fn(), createMany: vi.fn() },
    booking: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    business: { findUnique: vi.fn() },
    customer: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  };
  db.$transaction = vi.fn(async (cb: (tx: typeof db) => unknown) => cb(db));
  return { db };
});

vi.mock("@/backend/services/bachs/checkout", () => ({
  openCheckout: vi.fn().mockResolvedValue({
    paymentUrl: "https://checkout.bachs.io/s/owner_bkg",
    paymentReference: "att_owner_1",
  }),
}));

vi.mock("@/backend/services/atlas", () => ({
  atlasService: { route: vi.fn() },
}));

import { openCheckout } from "@/backend/services/bachs/checkout";
import { db } from "@/server/db";
import { POST } from "./route";

const mockedDb = db as any;
const mockedOpenCheckout = vi.mocked(openCheckout);

const envKeys = [
  "BACHS_ENV",
  "BACHS_CHECKOUT_MODE",
  "BACHS_API_KEY",
  "BACHS_WEBHOOK_SECRET",
  "BACHS_PLATFORM_FEE_BPS",
] as const;
const savedEnv: Record<string, string | undefined> = {};

const BUSINESS = {
  id: "biz_1",
  ownerId: "user_1",
  name: "Acme Salon",
  currency: "NGN",
};
const USER = { id: "user_1", name: "Owner", email: "owner@example.com" };
const MERCHANT: MerchantAccount = {
  id: "merch_1",
  businessId: "biz_1",
  environment: "sandbox",
  accountId: "acct_bachs_1",
  setupDigest: "setup_1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  enrolled: true,
  card: true,
  transfer: true,
  payouts: true,
  bankReady: true,
  state: "ACTIVE",
  checkedAt: new Date("2026-01-01T00:00:00.000Z"),
  revision: 1,
};
const SERVICE = {
  id: "cservice0000000000000001",
  name: "Haircut",
  duration: 60,
  isActive: true,
  price: new Prisma.Decimal("5000.00"),
  businessId: "biz_1",
  bookingMode: "SLOT",
  checkInTime: null,
  checkOutTime: null,
  minUnits: 1,
  maxUnits: 30,
  business: BUSINESS,
};

const START = new Date(Date.now() + 24 * 60 * 60 * 1000);
const END = new Date(START.getTime() + 60 * 60 * 1000);

let attemptStore: Map<string, CheckoutAttempt>;

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of envKeys) savedEnv[k] = process.env[k];
  process.env.BACHS_ENV = "sandbox";
  process.env.BACHS_CHECKOUT_MODE = "pilot";
  process.env.BACHS_API_KEY = "sk_sandbox_test_key";
  process.env.BACHS_WEBHOOK_SECRET = "whsec_test";
  process.env.BACHS_PLATFORM_FEE_BPS = "150";

  attemptStore = new Map();
  mockAuthenticatedSession(mockedDb, { user: USER, business: BUSINESS });
  mockedDb.service.findUnique.mockResolvedValue(SERVICE);
  mockedDb.merchantAccount.findUnique.mockResolvedValue(MERCHANT);
  mockedDb.checkoutAttempt.findUnique.mockImplementation(async ({ where }: any) => {
    const key = where?.merchantId_requestKey;
    if (!key) return null;
    return attemptStore.get(`${key.merchantId}:${key.requestKey}`) ?? null;
  });
  mockedDb.checkoutAttempt.createMany.mockImplementation(async ({ data }: any) => {
    const row = data[0];
    const mapKey = `${row.merchantId}:${row.requestKey}`;
    if (attemptStore.has(mapKey)) return { count: 0 };
    attemptStore.set(mapKey, {
      id: "att_owner_1",
      checkoutId: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    });
    return { count: 1 };
  });
  mockedDb.booking.findFirst.mockResolvedValue(null);
  mockedDb.booking.findUnique.mockResolvedValue(null);
  mockedDb.booking.create.mockResolvedValue({
    id: "bkg_1",
    publicId: "bkg_pub_1",
    slug: "haircut-jane-123",
    businessId: BUSINESS.id,
    serviceId: SERVICE.id,
    startTime: START,
    endTime: END,
    status: "PENDING",
  });
  mockedDb.business.findUnique.mockResolvedValue({
    latitude: null,
    longitude: null,
  });
  mockedDb.customer.findMany.mockResolvedValue([]);
  mockedDb.customer.create.mockResolvedValue({ id: "cus_1" });
  mockedOpenCheckout.mockResolvedValue({
    paymentUrl: "https://checkout.bachs.io/s/owner_bkg",
    paymentReference: "att_owner_1",
  });
});

afterEach(() => {
  for (const k of envKeys) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("POST /api/bookings overlap check", () => {
  it("scopes the overlap check by businessId, not serviceId, and forwards UUID Idempotency-Key", async () => {
    const key = "11111111-1111-4111-8111-111111111111";
    const request = createMockRequest({
      method: "POST",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "idempotency-key": key,
      },
      body: {
        serviceId: SERVICE.id,
        startTime: START.toISOString(),
        endTime: END.toISOString(),
        clientName: "Jane Doe",
      },
    });

    const response = await POST(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.data.paymentUrl).toBe("https://checkout.bachs.io/s/owner_bkg");
    expect(json.data.paymentReference).toBe("att_owner_1");
    expect(mockedDb.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ businessId: BUSINESS.id }),
      }),
    );
    const calledWhere = mockedDb.booking.findFirst.mock.calls[0]![0].where;
    expect(calledWhere).not.toHaveProperty("serviceId");
    expect(
      mockedDb.checkoutAttempt.createMany.mock.calls[0]![0].data[0].requestKey,
    ).toBe(key);
  });

  it("rejects the booking when an overlapping booking exists on the business (any service)", async () => {
    mockedDb.booking.findFirst.mockResolvedValue({ id: "existing_bkg" });

    const request = createMockRequest({
      method: "POST",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: {
        serviceId: SERVICE.id,
        startTime: START.toISOString(),
        endTime: END.toISOString(),
        clientName: "Jane Doe",
      },
    });

    const response = await POST(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(409);
    expect(mockedDb.booking.create).not.toHaveBeenCalled();
  });

  it("rejects a service owned by another business with 403", async () => {
    mockedDb.service.findUnique.mockResolvedValue({
      ...SERVICE,
      businessId: "biz_other",
      business: { ...BUSINESS, id: "biz_other" },
    });

    const request = createMockRequest({
      method: "POST",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: {
        serviceId: SERVICE.id,
        startTime: START.toISOString(),
        endTime: END.toISOString(),
        clientName: "Jane Doe",
      },
    });

    const response = await POST(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(403);
    expect(mockedDb.booking.create).not.toHaveBeenCalled();
  });

  it("rejects an invalid non-UUID Idempotency-Key header with 400", async () => {
    const request = createMockRequest({
      method: "POST",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "idempotency-key": "not-a-uuid",
      },
      body: {
        serviceId: SERVICE.id,
        startTime: START.toISOString(),
        endTime: END.toISOString(),
        clientName: "Jane Doe",
      },
    });

    const response = await POST(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(400);
    expect(mockedDb.booking.create).not.toHaveBeenCalled();
  });

  it("rejects cross-origin cookie writes with 403", async () => {
    const request = createMockRequest({
      method: "POST",
      cookies: authenticatedCookies(),
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: {
        serviceId: SERVICE.id,
        startTime: START.toISOString(),
        endTime: END.toISOString(),
        clientName: "Jane Doe",
      },
    });

    const response = await POST(request, { params: Promise.resolve({}) });

    expect(response.status).toBe(403);
    expect(mockedDb.booking.create).not.toHaveBeenCalled();
  });
});
