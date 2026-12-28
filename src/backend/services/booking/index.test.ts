import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type CheckoutAttempt, type MerchantAccount } from "@prisma/client";

vi.mock("@/server/db", () => {
  const db: any = {
    service: { findUnique: vi.fn(), findFirst: vi.fn() },
    merchantAccount: { findUnique: vi.fn() },
    checkoutAttempt: { findUnique: vi.fn(), createMany: vi.fn() },
    booking: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
  };
  db.$transaction = vi.fn(async (cb: (tx: typeof db) => unknown) => cb(db));
  return { db };
});
vi.mock("@/backend/services/bachs/checkout", () => ({
  openCheckout: vi.fn().mockResolvedValue({
    paymentUrl: "https://checkout.bachs.io/s/bkg_session",
    paymentReference: "att_bkg_1",
  }),
}));
vi.mock("@/backend/services/customer", () => ({
  customerService: {
    resolve: vi.fn(),
    ownedBy: vi.fn(),
  },
}));

import { openCheckout } from "@/backend/services/bachs/checkout";
import { customerService } from "@/backend/services/customer";
import { db } from "@/server/db";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@/utils/exceptions";
import { addDays, todayIso } from "@/utils/format";
import { bookingService } from "./index";

const mockedDb = db as any;
const mockedCustomer = customerService as any;
const mockedOpenCheckout = vi.mocked(openCheckout);

const envKeys = [
  "BACHS_ENV",
  "BACHS_CHECKOUT_MODE",
  "BACHS_API_KEY",
  "BACHS_WEBHOOK_SECRET",
  "BACHS_PLATFORM_FEE_BPS",
] as const;
const savedEnv: Record<string, string | undefined> = {};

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
  id: "svc_1",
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
  business: { id: "biz_1", name: "Acme", currency: "NGN" },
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
  mockedCustomer.resolve.mockResolvedValue({ id: "cus_1" });
  mockedDb.service.findUnique.mockResolvedValue(SERVICE);
  mockedDb.service.findFirst.mockResolvedValue(SERVICE);
  mockedDb.merchantAccount.findUnique.mockResolvedValue(MERCHANT);
  mockedDb.booking.findFirst.mockResolvedValue(null);
  mockedDb.booking.findUnique.mockResolvedValue(null);
  mockedDb.booking.create.mockImplementation(async ({ data }: any) => ({
    id: "bkg_1",
    publicId: "bkg_pub_1",
    slug: data.slug,
    businessId: data.businessId,
    serviceId: data.serviceId,
    startTime: data.startTime,
    endTime: data.endTime,
    units: data.units,
    amount: data.amount,
    holdExpiresAt: data.holdExpiresAt,
    status: data.status,
  }));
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
      id: "att_bkg_1",
      checkoutId: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    });
    return { count: 1 };
  });
  mockedDb.$transaction.mockImplementation(async (cb: (tx: any) => unknown) =>
    cb(mockedDb),
  );
  mockedOpenCheckout.mockResolvedValue({
    paymentUrl: "https://checkout.bachs.io/s/bkg_session",
    paymentReference: "att_bkg_1",
  });
});

afterEach(() => {
  for (const k of envKeys) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("bookingService.createWithPayment", () => {
  it.each(["booking/index", "order/index", "invoice/payment"])(
    "removes old initiation from %s",
    (file) => {
      const source = readFileSync(`src/backend/services/${file}.ts`, "utf8");
      expect(source).not.toMatch(
        /paystackService\.initializeTransaction|paystackSubaccountCode/,
      );
      expect(source).toContain("openCheckout(");
    },
  );

  it("creates a PENDING booking, reserves a Bachs attempt in the hold transaction, and opens checkout after commit", async () => {
    const events: string[] = [];
    mockedDb.$transaction.mockImplementationOnce(async (cb: (tx: any) => unknown) => {
      events.push("tx:start");
      const out = await cb(mockedDb);
      events.push("tx:commit");
      return out;
    });
    mockedOpenCheckout.mockImplementationOnce(async (attemptId) => {
      events.push(`openCheckout:${attemptId}`);
      return {
        paymentUrl: "https://checkout.bachs.io/s/bkg_session",
        paymentReference: attemptId,
      };
    });

    const result = await bookingService.createWithPayment({
      serviceSlug: "haircut",
      startTime: START,
      endTime: END,
      clientName: "Ada",
      requestKey: "11111111-1111-4111-8111-111111111111",
    });

    expect(result.paymentUrl).toBe("https://checkout.bachs.io/s/bkg_session");
    expect(result.paymentReference).toBe("att_bkg_1");
    expect(events).toEqual(["tx:start", "tx:commit", "openCheckout:att_bkg_1"]);

    const reserved = mockedDb.checkoutAttempt.createMany.mock.calls[0][0].data[0];
    expect(reserved.merchantId).toBe("merch_1");
    expect(reserved.accountId).toBe("acct_bachs_1");
    expect(reserved.kind).toBe("booking");
    expect(reserved.targetId).toBe("bkg_1");
    expect(reserved.publicId).toBe("bkg_pub_1");
    expect(reserved.gross.toFixed(2)).toBe("5000.00");
    expect(reserved.fee.toFixed(2)).toBe("75.00");
    expect(reserved.currency).toBe("NGN");
    expect(reserved.requestKey).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("creates the booking with the resolved customerId", async () => {
    await bookingService.createWithPayment({
      serviceSlug: "haircut",
      startTime: START,
      endTime: END,
      clientName: "Ada",
      clientPhone: "08035550142",
    });

    expect(mockedCustomer.resolve).toHaveBeenCalledWith(mockedDb, {
      businessId: "biz_1",
      name: "Ada",
      phone: "08035550142",
      email: undefined,
    });
    expect(mockedDb.booking.create.mock.calls[0][0].data.customerId).toBe("cus_1");
  });

  it("rejects an overlapping slot", async () => {
    mockedDb.booking.findFirst.mockResolvedValue({ id: "existing" });
    await expect(
      bookingService.createWithPayment({
        serviceSlug: "haircut",
        startTime: START,
        endTime: END,
        clientName: "Ada",
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("rejects a disabled merchant before writing any hold", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      ...MERCHANT,
      state: "RESTRICTED",
    });
    await expect(
      bookingService.createWithPayment({
        serviceSlug: "haircut",
        startTime: START,
        endTime: END,
        clientName: "Ada",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
    expect(mockedDb.booking.create).not.toHaveBeenCalled();
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("rejects service not owned by the authenticated business", async () => {
    await expect(
      bookingService.createWithPayment({
        serviceId: "svc_1",
        businessId: "biz_other",
        startTime: START,
        endTime: END,
        clientName: "Ada",
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
  });

  it("stores units, amount and a 30-minute hold", async () => {
    const before = Date.now();
    await bookingService.createWithPayment({
      serviceSlug: "haircut",
      startTime: START,
      endTime: END,
      clientName: "Ada",
    });
    const data = mockedDb.booking.create.mock.calls[0][0].data;
    expect(data.units).toBe(1);
    expect(data.amount.toFixed(2)).toBe("5000.00");
    expect(data.holdExpiresAt.getTime()).toBeGreaterThanOrEqual(before + 30 * 60 * 1000);
  });

  it("charges price × nights for a stay and works out check-out itself", async () => {
    mockedDb.service.findFirst.mockResolvedValue({
      ...SERVICE,
      name: "Lekki 2-bed 4B",
      bookingMode: "NIGHTLY",
      price: new Prisma.Decimal("85000.00"),
      duration: 1440,
      checkInTime: "14:00",
      checkOutTime: "12:00",
    });
    const checkIn = addDays(todayIso(), 3);
    await bookingService.createWithPayment({
      serviceSlug: "lekki-4b",
      startTime: new Date(`${checkIn}T14:00:00.000Z`),
      units: 3,
      clientName: "Bisi",
    });
    const data = mockedDb.booking.create.mock.calls[0][0].data;
    expect(data.endTime).toEqual(new Date(`${addDays(checkIn, 3)}T12:00:00.000Z`));
    expect(data.units).toBe(3);
    expect(data.amount.toFixed(2)).toBe("255000.00");
    const reserved = mockedDb.checkoutAttempt.createMany.mock.calls[0][0].data[0];
    expect(reserved.gross.toFixed(2)).toBe("255000.00");
  });

  it("checks a stay against the same apartment only", async () => {
    mockedDb.service.findFirst.mockResolvedValue({
      ...SERVICE,
      bookingMode: "NIGHTLY",
      price: new Prisma.Decimal("85000.00"),
      duration: 1440,
      checkInTime: "14:00",
      checkOutTime: "12:00",
    });
    const checkIn = addDays(todayIso(), 3);
    await bookingService.createWithPayment({
      serviceSlug: "lekki-4b",
      startTime: new Date(`${checkIn}T14:00:00.000Z`),
      units: 2,
      clientName: "Bisi",
    });
    const where = mockedDb.booking.findFirst.mock.calls[0][0].where;
    expect(where.serviceId).toBe("svc_1");
    expect(where).not.toHaveProperty("businessId");
  });

  it("rejects a slot end time that doesn't match the duration", async () => {
    await expect(
      bookingService.createWithPayment({
        serviceSlug: "haircut",
        startTime: START,
        endTime: new Date(START.getTime() + 30 * 60 * 1000),
        clientName: "Ada",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("recovers a concurrent duplicate requestKey by loading the winner and comparing the digest", async () => {
    const key = "22222222-2222-4222-8222-222222222222";
    const first = await bookingService.createWithPayment({
      serviceSlug: "haircut",
      startTime: START,
      endTime: END,
      clientName: "Ada",
      requestKey: key,
    });

    mockedDb.booking.findUnique.mockImplementation(async ({ where }: any) =>
      where?.id === "bkg_1" ? first.booking : null,
    );
    mockedDb.$transaction.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );

    const replay = await bookingService.createWithPayment({
      serviceSlug: "haircut",
      startTime: START,
      endTime: END,
      clientName: "Ada",
      requestKey: key,
    });
    expect(replay.booking.id).toBe("bkg_1");
    expect(replay.paymentReference).toBe("att_bkg_1");

    // Reusing the same key with changed parameters must be rejected (409).
    await expect(
      bookingService.createWithPayment({
        serviceSlug: "haircut",
        startTime: START,
        endTime: END,
        clientName: "Different Client",
        requestKey: key,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("cannot permanently reserve time when checkout fails with an outage", async () => {
    mockedOpenCheckout.mockRejectedValueOnce(new Error("Bachs outage"));

    await expect(
      bookingService.createWithPayment({
        serviceSlug: "haircut",
        startTime: START,
        endTime: END,
        clientName: "Ada",
      }),
    ).rejects.toThrow("Bachs outage");

    const createdData = mockedDb.booking.create.mock.calls[0][0].data;
    expect(createdData.status).toBe("PENDING");
    expect(createdData.holdExpiresAt).toBeInstanceOf(Date);
    expect(createdData.holdExpiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 31 * 60 * 1000,
    );
  });

  it("retries once on a serialization failure, then reports the time as taken", async () => {
    mockedDb.$transaction
      .mockRejectedValueOnce({ code: "P2034" })
      .mockRejectedValueOnce({ code: "P2034" });
    await expect(
      bookingService.createWithPayment({
        serviceSlug: "haircut",
        startTime: START,
        endTime: END,
        clientName: "Ada",
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(mockedDb.$transaction).toHaveBeenCalledTimes(2);
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });
});
