import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type CheckoutAttempt, type MerchantAccount } from "@prisma/client";

vi.mock("@/server/db", () => {
  const db: any = {
    product: { findFirst: vi.fn() },
    productOption: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    merchantAccount: { findUnique: vi.fn() },
    checkoutAttempt: { findUnique: vi.fn(), createMany: vi.fn() },
    order: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    orderLine: { groupBy: vi.fn() },
    business: { findUnique: vi.fn() },
    payment: { create: vi.fn() },
    receipt: { update: vi.fn() },
    invoice: { findUnique: vi.fn() },
  };
  db.$transaction = vi.fn(async (cb: (tx: typeof db) => unknown) => cb(db));
  return { db };
});
vi.mock("@/backend/services/bachs/checkout", () => ({
  openCheckout: vi.fn().mockResolvedValue({
    paymentUrl: "https://checkout.bachs.io/s/ord_session",
    paymentReference: "att_ord_1",
  }),
}));
vi.mock("@/backend/services/customer", () => ({
  customerService: {
    resolve: vi.fn(),
    ownedBy: vi.fn(),
  },
}));
vi.mock("@/backend/services/email", () => ({
  emailService: {
    sendOrderEmail: vi.fn().mockResolvedValue({ success: true }),
  },
}));

import { openCheckout } from "@/backend/services/bachs/checkout";
import { customerService } from "@/backend/services/customer";
import { emailService } from "@/backend/services/email";
import { mockShelf } from "@/backend/test-utils/shelf";
import { db } from "@/server/db";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@/utils/exceptions";
import {
  nextOrderNumber,
  orderService,
  type CheckoutInput,
  type OrderStatusChange,
} from "./index";

const mockedDb = db as any;
const mockedCustomer = customerService as any;
const mockedEmail = emailService as any;
const mockedOpenCheckout = vi.mocked(openCheckout);

const envKeys = [
  "BACHS_ENV",
  "BACHS_CHECKOUT_MODE",
  "BACHS_API_KEY",
  "BACHS_WEBHOOK_SECRET",
  "BACHS_PLATFORM_FEE_BPS",
] as const;
const savedEnv: Record<string, string | undefined> = {};

let shelf: ReturnType<typeof mockShelf>;
let attemptStore: Map<string, CheckoutAttempt>;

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

const BUSINESS = {
  id: "biz_1",
  name: "Tobi Hair",
  slug: "tobi-hair",
  currency: "NGN",
  offersDelivery: true,
  offersPickup: true,
  deliveryFee: 3000,
};

const OPTION = {
  id: "opt_1",
  productId: "prd_1",
  name: '20"',
  price: null as number | null,
  stock: 10,
  position: 0,
  isActive: true,
};

const PRODUCT = {
  id: "prd_1",
  slug: "frontal-wig",
  businessId: "biz_1",
  name: "Frontal wig",
  price: 45000,
  isActive: true,
  business: BUSINESS,
  options: [OPTION],
};

const INPUT: CheckoutInput = {
  productSlug: "frontal-wig",
  optionId: "opt_1",
  quantity: 2,
  fulfilment: "DELIVERY",
  deliveryAddress: "12 Admiralty Way",
  clientName: "Tolu Adeyemi",
  clientPhone: "08035550142",
  clientEmail: "tolu@example.com",
};

const checkout = (patch: Partial<CheckoutInput> = {}) =>
  orderService.startCheckout({ ...INPUT, ...patch });

/** A paid order as the owner's list, page and actions receive it. */
function makeOrder(patch: Record<string, unknown> = {}): any {
  return {
    id: "ord_1",
    slug: "tobi-hair-abc",
    publicId: "ord_pub",
    businessId: "biz_1",
    customerId: "cus_1",
    orderNumber: "ORD-1022",
    status: "NEW",
    source: "ONLINE",
    fulfilment: "DELIVERY",
    deliveryAddress: "12 Admiralty Way",
    deliveryFee: 3000,
    subtotal: 90000,
    total: 93000,
    currency: "NGN",
    holdExpiresAt: null,
    oversold: false,
    invoiceId: null,
    receiptId: "rcp_1",
    clientName: "Tolu Adeyemi",
    clientPhone: "08035550142",
    clientEmail: "tolu@example.com",
    notes: null,
    paidAt: new Date("2026-10-01T00:00:00.000Z"),
    readyAt: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    updatedAt: new Date("2026-10-01T00:00:00.000Z"),
    lines: [
      {
        id: "line_1",
        orderId: "ord_1",
        productOptionId: "opt_1",
        name: 'Frontal wig — 20"',
        quantity: 2,
        unitPrice: 45000,
        total: 90000,
      },
    ],
    customer: {
      id: "cus_1",
      name: "Tolu Adeyemi",
      phone: "+2348035550142",
      email: "tolu@example.com",
    },
    invoice: null,
    receipt: {
      id: "rcp_1",
      publicId: "rcp_pub",
      receiptNumber: "RCP-2210",
    },
    business: {
      id: "biz_1",
      name: "Tobi Hair",
      email: "hello@tobi.test",
      address: "1 Allen Avenue",
      deliveryFee: 3000,
    },
    ...patch,
  };
}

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
  mockedDb.product.findFirst.mockResolvedValue(PRODUCT);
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
      id: "att_ord_1",
      checkoutId: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...row,
    });
    return { count: 1 };
  });
  shelf = mockShelf(mockedDb.productOption, [
    { id: "opt_1", stock: 10, product: { tracksStock: true } },
  ]);
  // A status change moves the order from where it was read, then reads it back.
  let moved: Record<string, unknown> = {};
  mockedDb.order.updateMany.mockImplementation(async ({ data }: any) => {
    moved = data;
    return { count: 1 };
  });
  mockedDb.order.findUniqueOrThrow.mockImplementation(async () => ({
    ...makeOrder(),
    ...moved,
  }));
  mockedDb.orderLine.groupBy.mockResolvedValue([]);
  mockedDb.business.findUnique.mockResolvedValue({ slug: "tobi-hair" });
  mockedDb.payment.create.mockResolvedValue({ id: "pay_1" });
  mockedDb.receipt.update.mockResolvedValue({});
  mockedDb.order.findFirst.mockResolvedValue(null);
  mockedDb.order.findUnique.mockResolvedValue(null);
  mockedDb.order.findMany.mockResolvedValue([]);
  mockedDb.order.count.mockResolvedValue(0);
  mockedDb.order.update.mockImplementation(async ({ data }: any) => ({
    ...makeOrder(),
    ...data,
  }));
  mockedDb.order.create.mockImplementation(async ({ data }: any) => ({
    id: "ord_1",
    publicId: "pub_1",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...data,
  }));
  mockedDb.$transaction.mockImplementation(async (cb: (tx: any) => unknown) =>
    cb(mockedDb),
  );
  mockedEmail.sendOrderEmail.mockResolvedValue({ success: true });
  mockedOpenCheckout.mockResolvedValue({
    paymentUrl: "https://checkout.bachs.io/s/ord_session",
    paymentReference: "att_ord_1",
  });
});

afterEach(() => {
  for (const k of envKeys) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe("orderService.startCheckout", () => {
  it("holds the stock for 30 minutes, reserves a Bachs attempt, and charges quantity × price + delivery fee", async () => {
    const before = Date.now();
    const result = await checkout();
    const after = Date.now();

    const data = mockedDb.order.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      status: "AWAITING_PAYMENT",
      source: "ONLINE",
      orderNumber: null,
      fulfilment: "DELIVERY",
      deliveryAddress: "12 Admiralty Way",
      currency: "NGN",
      clientName: "Tolu Adeyemi",
      clientPhone: "08035550142",
      clientEmail: "tolu@example.com",
      customerId: "cus_1",
    });
    expect(Number(data.subtotal)).toBe(90000);
    expect(Number(data.deliveryFee)).toBe(3000);
    expect(Number(data.total)).toBe(93000);
    expect(data.holdExpiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 30 * 60 * 1000,
    );
    expect(data.holdExpiresAt.getTime()).toBeLessThanOrEqual(
      after + 30 * 60 * 1000,
    );
    expect(data.lines.create[0]).toMatchObject({
      productOptionId: "opt_1",
      name: 'Frontal wig — 20"',
      quantity: 2,
    });
    expect(Number(data.lines.create[0].unitPrice)).toBe(45000);
    expect(Number(data.lines.create[0].total)).toBe(90000);

    expect(mockedDb.$transaction.mock.calls[0][1]).toEqual({
      isolationLevel: "Serializable",
    });

    expect(mockedCustomer.resolve).toHaveBeenCalledWith(mockedDb, {
      businessId: "biz_1",
      name: "Tolu Adeyemi",
      phone: "08035550142",
      email: "tolu@example.com",
    });

    const reserved = mockedDb.checkoutAttempt.createMany.mock.calls[0][0].data[0];
    expect(reserved.merchantId).toBe("merch_1");
    expect(reserved.accountId).toBe("acct_bachs_1");
    expect(reserved.kind).toBe("order");
    expect(reserved.targetId).toBe("ord_1");
    expect(reserved.publicId).toBe("pub_1");
    expect(reserved.gross.toFixed(2)).toBe("93000.00");
    expect(reserved.currency).toBe("NGN");

    expect(result.paymentUrl).toBe("https://checkout.bachs.io/s/ord_session");
    expect(result.paymentReference).toBe("att_ord_1");
    expect(mockedOpenCheckout).toHaveBeenCalledWith("att_ord_1");
  });

  it("calculates 2 × NGN 5,000 + NGN 800 delivery as 10800.00", async () => {
    mockedDb.product.findFirst.mockResolvedValue({
      ...PRODUCT,
      price: new Prisma.Decimal("5000.00"),
      business: { ...BUSINESS, deliveryFee: new Prisma.Decimal("800.00") },
      options: [{ ...OPTION, price: null }],
    });

    await checkout({ quantity: 2, fulfilment: "DELIVERY" });

    const reserved = mockedDb.checkoutAttempt.createMany.mock.calls[0][0].data[0];
    expect(reserved.gross.toFixed(2)).toBe("10800.00");
    expect(reserved.merchantId).toBe("merch_1");
    expect(reserved.publicId).toBe("pub_1");
  });

  it("uses the option's own price when it has one", async () => {
    mockedDb.product.findFirst.mockResolvedValue({
      ...PRODUCT,
      options: [{ ...OPTION, price: 50000 }],
    });

    await checkout();

    const data = mockedDb.order.create.mock.calls[0][0].data;
    expect(Number(data.subtotal)).toBe(100000);
    expect(Number(data.total)).toBe(103000);
    expect(Number(data.lines.create[0].unitPrice)).toBe(50000);
  });

  it("does not charge a delivery fee on pickup", async () => {
    await checkout({ fulfilment: "PICKUP", deliveryAddress: "ignored" });

    const data = mockedDb.order.create.mock.calls[0][0].data;
    expect(Number(data.deliveryFee)).toBe(0);
    expect(Number(data.total)).toBe(90000);
    expect(data.deliveryAddress).toBeNull();
  });

  it("refuses more than is available", async () => {
    mockedDb.productOption.findMany.mockResolvedValue([
      { id: "opt_1", stock: 4, product: { tracksStock: true } },
    ]);

    await expect(checkout({ quantity: 5 })).rejects.toThrow("Only 4 left");
    expect(mockedDb.order.create).not.toHaveBeenCalled();
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("lets an untracked option sell any quantity", async () => {
    mockedDb.productOption.findMany.mockResolvedValue([
      { id: "opt_1", stock: 0, product: { tracksStock: false } },
    ]);

    await checkout({ quantity: 50 });

    expect(mockedDb.order.create).toHaveBeenCalledTimes(1);
  });

  it("allows checkout without a client email", async () => {
    await checkout({ clientEmail: null });

    expect(mockedOpenCheckout).toHaveBeenCalledWith("att_ord_1");
    expect(mockedDb.order.create.mock.calls[0][0].data.clientEmail).toBeNull();
  });

  it("refuses a paused product", async () => {
    mockedDb.product.findFirst.mockResolvedValue({
      ...PRODUCT,
      isActive: false,
    });

    await expect(checkout()).rejects.toThrow(
      "This product is no longer available",
    );
    expect(mockedDb.order.create).not.toHaveBeenCalled();
  });

  it("refuses an option that was removed", async () => {
    mockedDb.product.findFirst.mockResolvedValue({ ...PRODUCT, options: [] });

    await expect(checkout()).rejects.toBeInstanceOf(BadRequestException);
    await expect(checkout()).rejects.toThrow(
      "This product is no longer available",
    );
    expect(mockedDb.order.create).not.toHaveBeenCalled();
  });

  it("refuses a missing product", async () => {
    mockedDb.product.findFirst.mockResolvedValue(null);

    await expect(checkout()).rejects.toThrow(
      "This product is no longer available",
    );
  });

  it("refuses delivery without an address", async () => {
    await expect(checkout({ deliveryAddress: null })).rejects.toThrow(
      "Enter a delivery address",
    );
    await expect(checkout({ deliveryAddress: "   " })).rejects.toThrow(
      "Enter a delivery address",
    );
    expect(mockedCustomer.resolve).not.toHaveBeenCalled();
  });

  it("refuses a fulfilment the business doesn't offer", async () => {
    mockedDb.product.findFirst.mockResolvedValue({
      ...PRODUCT,
      business: { ...BUSINESS, offersDelivery: false },
    });

    await expect(checkout()).rejects.toThrow(
      "This business doesn't offer delivery",
    );
    expect(mockedDb.order.create).not.toHaveBeenCalled();
  });

  it("refuses pickup when only delivery is offered", async () => {
    mockedDb.product.findFirst.mockResolvedValue({
      ...PRODUCT,
      business: { ...BUSINESS, offersPickup: false },
    });

    await expect(checkout({ fulfilment: "PICKUP" })).rejects.toThrow(
      "This business doesn't offer pickup",
    );
  });

  it("refuses when the merchant is disabled before any hold is written", async () => {
    mockedDb.merchantAccount.findUnique.mockResolvedValue({
      ...MERCHANT,
      state: "RESTRICTED",
    });

    await expect(checkout()).rejects.toThrow(
      "This business has not set up payment processing. Please contact the service provider.",
    );
    expect(mockedDb.$transaction).not.toHaveBeenCalled();
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });

  it("recovers a concurrent duplicate requestKey by loading the winner and comparing the digest", async () => {
    const key = "33333333-3333-4333-8333-333333333333";
    const first = await checkout({ requestKey: key });

    mockedDb.order.findUnique.mockImplementation(async ({ where }: any) =>
      where?.id === "ord_1" ? first.order : null,
    );
    mockedDb.$transaction.mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );

    const replay = await checkout({ requestKey: key });
    expect(replay.order.id).toBe("ord_1");
    expect(replay.paymentReference).toBe("att_ord_1");

    await expect(
      checkout({ requestKey: key, quantity: 3 }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("cannot permanently reserve stock when checkout fails with an outage", async () => {
    mockedOpenCheckout.mockRejectedValueOnce(new Error("Bachs outage"));

    await expect(checkout()).rejects.toThrow("Bachs outage");

    const createdData = mockedDb.order.create.mock.calls[0][0].data;
    expect(createdData.status).toBe("AWAITING_PAYMENT");
    expect(createdData.holdExpiresAt).toBeInstanceOf(Date);
    expect(createdData.holdExpiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 31 * 60 * 1000,
    );
    expect(shelf.stockOf("opt_1")).toBe(10);
  });

  it("retries once on a serialization failure", async () => {
    mockedDb.$transaction.mockRejectedValueOnce({ code: "P2034" });

    const result = await checkout();

    expect(mockedDb.$transaction).toHaveBeenCalledTimes(2);
    expect(result.order.id).toBe("ord_1");
    expect(mockedOpenCheckout).toHaveBeenCalledTimes(1);
  });

  it("reports a conflict when the retry also loses the race", async () => {
    mockedDb.$transaction
      .mockRejectedValueOnce({ code: "P2034" })
      .mockRejectedValueOnce({ code: "P2034" });

    await expect(checkout()).rejects.toBeInstanceOf(ConflictException);
    expect(mockedDb.$transaction).toHaveBeenCalledTimes(2);
    expect(mockedOpenCheckout).not.toHaveBeenCalled();
  });
});

describe("nextOrderNumber", () => {
  it("starts at ORD-1001", async () => {
    mockedDb.order.findFirst.mockResolvedValue(null);

    await expect(nextOrderNumber(mockedDb, "biz_1")).resolves.toBe("ORD-1001");
  });

  it("follows the newest numbered order", async () => {
    mockedDb.order.findFirst.mockResolvedValue({ orderNumber: "ORD-1042" });

    await expect(nextOrderNumber(mockedDb, "biz_1")).resolves.toBe("ORD-1043");
    expect(mockedDb.order.findFirst).toHaveBeenCalledWith({
      where: { businessId: "biz_1", orderNumber: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { orderNumber: true },
    });
  });
});

describe("orderService.list", () => {
  it("lists orders without awaiting-payment ones, active ones first", async () => {
    mockedDb.order.findMany.mockResolvedValue([
      makeOrder({
        id: "ord_done_old",
        status: "COMPLETED",
        createdAt: new Date("2026-10-01T00:00:00.000Z"),
      }),
      makeOrder({
        id: "ord_active_new",
        status: "NEW",
        createdAt: new Date("2026-10-05T00:00:00.000Z"),
      }),
      makeOrder({
        id: "ord_active_old",
        status: "READY",
        createdAt: new Date("2026-10-02T00:00:00.000Z"),
      }),
      makeOrder({
        id: "ord_done_new",
        status: "CANCELLED",
        createdAt: new Date("2026-10-06T00:00:00.000Z"),
      }),
    ]);

    const result = await orderService.list("biz_1", { page: 1, size: 10 });

    expect(mockedDb.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: "biz_1", status: { not: "AWAITING_PAYMENT" } },
      }),
    );
    expect(result.data.map((order) => order.id)).toEqual([
      "ord_active_old",
      "ord_active_new",
      "ord_done_new",
      "ord_done_old",
    ]);
    expect(result.total).toBe(4);
  });

  it("filters by status and pages with a count", async () => {
    mockedDb.order.count.mockResolvedValue(3);
    mockedDb.order.findMany.mockResolvedValue([makeOrder({ status: "READY" })]);

    const result = await orderService.list("biz_1", {
      status: "READY",
      page: 2,
      size: 1,
    });

    expect(mockedDb.order.count).toHaveBeenCalledWith({
      where: { businessId: "biz_1", status: "READY" },
    });
    expect(mockedDb.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 1,
        take: 1,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    );
    expect(result.total).toBe(3);
  });

  it("lists the open queue (new and ready) oldest first", async () => {
    mockedDb.order.count.mockResolvedValue(0);
    mockedDb.order.findMany.mockResolvedValue([]);

    await orderService.list("biz_1", { status: "OPEN", page: 1, size: 10 });

    expect(mockedDb.order.count).toHaveBeenCalledWith({
      where: { businessId: "biz_1", status: { in: ["NEW", "READY"] } },
    });
    expect(mockedDb.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    );
  });

  it("reads completed orders newest first", async () => {
    mockedDb.order.findMany.mockResolvedValue([]);

    await orderService.list("biz_1", {
      status: "COMPLETED",
      page: 1,
      size: 10,
    });

    expect(mockedDb.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
    );
  });
});

describe("orderService.getBySlug", () => {
  it("returns an order the business owns", async () => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder());

    const order = await orderService.getBySlug("biz_1", "tobi-hair-abc");

    expect(order.id).toBe("ord_1");
    expect(mockedDb.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { slug: "tobi-hair-abc", businessId: "biz_1" },
      }),
    );
  });

  it("returns 404 for another business's order", async () => {
    mockedDb.order.findFirst.mockResolvedValue(null);

    await expect(
      orderService.getBySlug("biz_1", "someone-else"),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe("orderService.setStatus", () => {
  it.each([
    ["NEW", "READY"],
    ["NEW", "COMPLETED"],
    ["READY", "COMPLETED"],
    ["NEW", "CANCELLED"],
    ["READY", "CANCELLED"],
  ] as const)("allows %s → %s", async (from, to) => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder({ status: from }));

    const result = await orderService.setStatus(
      "biz_1",
      "tobi-hair-abc",
      to as OrderStatusChange,
    );

    expect(result.status).toBe(to);
    expect(mockedDb.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ord_1", status: from },
        data: expect.objectContaining({ status: to }),
      }),
    );
  });

  it("refuses when the order moved on before the change landed, and returns no stock", async () => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder({ status: "READY" }));
    // Another tab cancelled it between the read and the write.
    mockedDb.order.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      orderService.setStatus("biz_1", "tobi-hair-abc", "CANCELLED"),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(shelf.stockOf("opt_1")).toBe(10);
    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["COMPLETED", "READY"],
    ["CANCELLED", "READY"],
    ["AWAITING_PAYMENT", "READY"],
  ] as const)("refuses %s → %s", async (from, to) => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder({ status: from }));

    await expect(
      orderService.setStatus(
        "biz_1",
        "tobi-hair-abc",
        to as OrderStatusChange,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(mockedDb.order.updateMany).not.toHaveBeenCalled();
    expect(mockedDb.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "Serializable", timeout: 5000,
    });
    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
  });

  it("sets readyAt, completedAt and cancelledAt as the order moves", async () => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder());

    await orderService.setStatus("biz_1", "tobi-hair-abc", "READY");
    expect(mockedDb.order.updateMany.mock.calls[0][0].data).toMatchObject({
      status: "READY",
      readyAt: expect.any(Date),
    });

    mockedDb.order.findFirst.mockResolvedValue(makeOrder({ status: "READY" }));
    await orderService.setStatus("biz_1", "tobi-hair-abc", "COMPLETED");
    expect(mockedDb.order.updateMany.mock.calls[1][0].data).toMatchObject({
      status: "COMPLETED",
      completedAt: expect.any(Date),
    });

    mockedDb.order.findFirst.mockResolvedValue(makeOrder());
    await orderService.setStatus("biz_1", "tobi-hair-abc", "CANCELLED");
    expect(mockedDb.order.updateMany.mock.calls[2][0].data).toMatchObject({
      status: "CANCELLED",
      cancelledAt: expect.any(Date),
    });
  });

  it("puts stock back when an order is cancelled", async () => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder({ status: "READY" }));

    await orderService.setStatus("biz_1", "tobi-hair-abc", "CANCELLED");

    expect(shelf.stockOf("opt_1")).toBe(12);
  });

  it("only returns stock once, because a cancelled order can't be cancelled again", async () => {
    mockedDb.order.findFirst.mockResolvedValue(
      makeOrder({ status: "CANCELLED" }),
    );

    await expect(
      orderService.setStatus("biz_1", "tobi-hair-abc", "CANCELLED"),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(shelf.stockOf("opt_1")).toBe(10);
  });

  it.each([
    ["READY", "ready"],
    ["COMPLETED", "completed"],
    ["CANCELLED", "cancelled"],
  ] as const)("emails the customer when the order is %s", async (to, kind) => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder());
    // Delivery reloads the committed order after the status transaction.
    mockedDb.order.findUnique.mockResolvedValue(makeOrder({ status: to }));

    await orderService.setStatus(
      "biz_1",
      "tobi-hair-abc",
      to as OrderStatusChange,
    );

    expect(mockedEmail.sendOrderEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        kind,
        to: "tolu@example.com",
        orderNumber: "ORD-1022",
        lines: [
          { name: 'Frontal wig — 20"', quantity: 2, total: 90000 },
        ],
        total: 93000,
        currency: "NGN",
        fulfilment: "DELIVERY",
        deliveryAddress: "12 Admiralty Way",
        pickupAddress: "1 Allen Avenue",
        receiptUrl: expect.stringContaining("/receipts/rcp_pub"),
        orderUrl: expect.stringContaining("/orders/ord_pub"),
      }),
    );
  });

  it("sends no email when the customer left no address", async () => {
    mockedDb.order.findFirst.mockResolvedValue(
      makeOrder({ clientEmail: null }),
    );

    await orderService.setStatus("biz_1", "tobi-hair-abc", "READY");

    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
  });
});

describe("orderService.setStatusInTransaction", () => {
  it("transitions order status in the transaction, returns stock on cancel, and yields order_email effect", async () => {
    mockedDb.order.findFirst.mockResolvedValue(makeOrder({ status: "READY" }));

    const result = await orderService.setStatusInTransaction(
      mockedDb,
      "biz_1",
      "tobi-hair-abc",
      "CANCELLED",
    );

    expect(result.order.status).toBe("CANCELLED");
    expect(result.effects).toEqual([{ kind: "order_email", id: "ord_1" }]);
    expect(shelf.stockOf("opt_1")).toBe(12);
    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
  });

  it("yields empty effects when customer has no email", async () => {
    mockedDb.order.findFirst.mockResolvedValue(
      makeOrder({ status: "NEW", clientEmail: null }),
    );

    const result = await orderService.setStatusInTransaction(
      mockedDb,
      "biz_1",
      "tobi-hair-abc",
      "READY",
    );

    expect(result.order.status).toBe("READY");
    expect(result.effects).toEqual([]);
    expect(mockedEmail.sendOrderEmail).not.toHaveBeenCalled();
  });

  it("rejects invalid status transitions in transaction", async () => {
    mockedDb.order.findFirst.mockResolvedValue(
      makeOrder({ status: "CANCELLED" }),
    );

    await expect(
      orderService.setStatusInTransaction(
        mockedDb,
        "biz_1",
        "tobi-hair-abc",
        "READY",
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe("orderService.setFulfilment", () => {
  const invoiceOrder = (patch: Record<string, unknown> = {}) =>
    makeOrder({
      source: "INVOICE",
      status: "NEW",
      fulfilment: "PICKUP",
      deliveryAddress: null,
      deliveryFee: 0,
      total: 90000,
      ...patch,
    });

  it("switches an invoice order to delivery without touching the money already paid", async () => {
    mockedDb.order.findFirst.mockResolvedValue(invoiceOrder());

    await orderService.setFulfilment("biz_1", "tobi-hair-abc", {
      fulfilment: "DELIVERY",
      deliveryAddress: "  4 Ozumba Mbadiwe Avenue  ",
    });

    expect(mockedDb.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ord_1" },
        data: {
          fulfilment: "DELIVERY",
          deliveryAddress: "4 Ozumba Mbadiwe Avenue",
        },
      }),
    );
  });

  it("clears the address on pickup", async () => {
    mockedDb.order.findFirst.mockResolvedValue(
      invoiceOrder({ fulfilment: "DELIVERY", deliveryAddress: "12 Admiralty Way" }),
    );

    await orderService.setFulfilment("biz_1", "tobi-hair-abc", {
      fulfilment: "PICKUP",
      deliveryAddress: "ignored",
    });

    expect(mockedDb.order.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { fulfilment: "PICKUP", deliveryAddress: null },
      }),
    );
  });

  it("refuses an online order, which keeps what the customer paid for", async () => {
    mockedDb.order.findFirst.mockResolvedValue(invoiceOrder({ source: "ONLINE" }));

    await expect(
      orderService.setFulfilment("biz_1", "tobi-hair-abc", {
        fulfilment: "PICKUP",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(mockedDb.order.update).not.toHaveBeenCalled();
  });

  it.each(["COMPLETED", "CANCELLED"])("refuses a %s order", async (status) => {
    mockedDb.order.findFirst.mockResolvedValue(invoiceOrder({ status }));

    await expect(
      orderService.setFulfilment("biz_1", "tobi-hair-abc", {
        fulfilment: "DELIVERY",
        deliveryAddress: "4 Ozumba Mbadiwe Avenue",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(mockedDb.order.update).not.toHaveBeenCalled();
  });

  it("refuses delivery without an address", async () => {
    mockedDb.order.findFirst.mockResolvedValue(invoiceOrder());

    await expect(
      orderService.setFulfilment("biz_1", "tobi-hair-abc", {
        fulfilment: "DELIVERY",
        deliveryAddress: "   ",
      }),
    ).rejects.toThrow("Enter a delivery address");

    expect(mockedDb.order.update).not.toHaveBeenCalled();
  });

  it("does not take stock", async () => {
    mockedDb.order.findFirst.mockResolvedValue(invoiceOrder());

    await orderService.setFulfilment("biz_1", "tobi-hair-abc", {
      fulfilment: "PICKUP",
    });

    expect(shelf.stockOf("opt_1")).toBe(10);
  });
});

const PRODUCT_LINE = {
  serviceId: null,
  productOptionId: "opt_1",
  name: 'Frontal wig — 20"',
  description: null,
  quantity: 2,
  unitPrice: 45000,
  total: 90000,
  position: 0,
};

const SERVICE_LINE = {
  serviceId: "srv_1",
  productOptionId: null,
  name: "Wig install",
  description: null,
  quantity: 1,
  unitPrice: 15000,
  total: 15000,
  position: 1,
};

const RECEIPT = {
  id: "rcp_1",
  businessId: "biz_1",
  customerId: "cus_1",
  currency: "NGN",
  name: "Tolu Adeyemi",
  phone: "08035550142",
  email: "tolu@example.com",
  amountPaid: 105000,
  paymentMethod: null,
  lines: [PRODUCT_LINE, SERVICE_LINE],
};

describe("orderService.createFromReceipt", () => {
  it("records a collected sale: a completed order, stock taken and the payment attached to both", async () => {
    mockedDb.order.findFirst.mockResolvedValue({ orderNumber: "ORD-1021" });

    const order = await orderService.createFromReceipt(mockedDb, RECEIPT, {
      fulfilment: "PICKUP",
    });

    expect(order).not.toBeNull();
    const data = mockedDb.order.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: "biz_1",
      customerId: "cus_1",
      orderNumber: "ORD-1022",
      status: "COMPLETED",
      source: "RECEIPT",
      fulfilment: "PICKUP",
      deliveryAddress: null,
      subtotal: 90000,
      total: 90000,
      receiptId: "rcp_1",
      clientName: "Tolu Adeyemi",
      completedAt: expect.any(Date),
      paidAt: expect.any(Date),
    });
    // Only the product line is on the order; the service line stays on the receipt.
    expect(data.lines.create).toEqual([
      {
        productOptionId: "opt_1",
        name: 'Frontal wig — 20"',
        quantity: 2,
        unitPrice: 45000,
        total: 90000,
      },
    ]);
    expect(shelf.stockOf("opt_1")).toBe(8);
    expect(mockedDb.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "biz_1",
        orderId: "ord_1",
        amount: 105000,
        method: "CASH",
      }),
    });
    expect(mockedDb.receipt.update).toHaveBeenCalledWith({
      where: { id: "rcp_1" },
      data: { paymentId: "pay_1" },
    });
  });

  it("keeps the payment method the owner picked", async () => {
    await orderService.createFromReceipt(
      mockedDb,
      { ...RECEIPT, paymentMethod: "BANK_TRANSFER" },
      { fulfilment: "PICKUP" },
    );

    expect(mockedDb.payment.create.mock.calls[0][0].data.method).toBe(
      "BANK_TRANSFER",
    );
  });

  it("starts a delivery sale as NEW with its address", async () => {
    await orderService.createFromReceipt(mockedDb, RECEIPT, {
      fulfilment: "DELIVERY",
      deliveryAddress: "  12 Admiralty Way ",
    });

    const data = mockedDb.order.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      status: "NEW",
      fulfilment: "DELIVERY",
      deliveryAddress: "12 Admiralty Way",
      completedAt: null,
    });
  });

  it("refuses delivery without an address", async () => {
    await expect(
      orderService.createFromReceipt(mockedDb, RECEIPT, {
        fulfilment: "DELIVERY",
        deliveryAddress: " ",
      }),
    ).rejects.toThrow("Enter a delivery address");

    expect(mockedDb.order.create).not.toHaveBeenCalled();
    expect(shelf.stockOf("opt_1")).toBe(10);
  });

  it("returns null and writes nothing when the receipt has only service lines", async () => {
    const order = await orderService.createFromReceipt(
      mockedDb,
      { ...RECEIPT, lines: [SERVICE_LINE] },
      { fulfilment: "PICKUP" },
    );

    expect(order).toBeNull();
    expect(mockedDb.order.create).not.toHaveBeenCalled();
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(shelf.stockOf("opt_1")).toBe(10);
  });

  it("marks the order oversold when the shelf had fewer than were sold", async () => {
    shelf = mockShelf(mockedDb.productOption, [
      { id: "opt_1", stock: 1, product: { tracksStock: true } },
    ]);

    await orderService.createFromReceipt(mockedDb, RECEIPT, {
      fulfilment: "PICKUP",
    });

    expect(mockedDb.order.create.mock.calls[0][0].data.oversold).toBe(true);
    expect(shelf.stockOf("opt_1")).toBe(0);
  });
});

describe("orderService.createFromInvoice", () => {
  const INVOICE = {
    id: "inv_1",
    businessId: "biz_1",
    customerId: "cus_1",
    currency: "NGN",
    clientName: "Tolu Adeyemi",
    clientPhone: "08035550142",
    clientEmail: "tolu@example.com",
    lines: [
      { ...PRODUCT_LINE, id: "il_1", invoiceId: "inv_1" },
      { ...SERVICE_LINE, id: "il_2", invoiceId: "inv_1" },
    ],
  };

  it("creates a NEW pickup order from the product lines and takes the stock", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(INVOICE);

    const order = await orderService.createFromInvoice(mockedDb, "inv_1");

    expect(order).not.toBeNull();
    expect(mockedDb.order.findUnique).toHaveBeenCalledWith({
      where: { invoiceId: "inv_1" },
    });
    const data = mockedDb.order.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: "biz_1",
      customerId: "cus_1",
      orderNumber: "ORD-1001",
      status: "NEW",
      source: "INVOICE",
      fulfilment: "PICKUP",
      invoiceId: "inv_1",
      subtotal: 90000,
      total: 90000,
    });
    expect(data.lines.create).toHaveLength(1);
    expect(shelf.stockOf("opt_1")).toBe(8);
  });

  it("is idempotent on the invoice: an existing order is returned untouched", async () => {
    const existing = makeOrder({ id: "ord_9", invoiceId: "inv_1" });
    mockedDb.order.findUnique.mockResolvedValue(existing);

    const order = await orderService.createFromInvoice(mockedDb, "inv_1");

    expect(order).toBe(existing);
    expect(mockedDb.invoice.findUnique).not.toHaveBeenCalled();
    expect(mockedDb.order.create).not.toHaveBeenCalled();
    expect(shelf.stockOf("opt_1")).toBe(10);
  });

  it("takes stock once across two part payments", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(INVOICE);

    // First payment: nothing there yet, so the order is made.
    const first = await orderService.createFromInvoice(mockedDb, "inv_1");
    // Second payment: the order the first one made is found.
    mockedDb.order.findUnique.mockResolvedValue(first);
    const second = await orderService.createFromInvoice(mockedDb, "inv_1");

    expect(second).toBe(first);
    expect(mockedDb.order.create).toHaveBeenCalledTimes(1);
    expect(shelf.stockOf("opt_1")).toBe(8);
  });

  it("returns null when the invoice lists only services", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue({
      ...INVOICE,
      lines: [{ ...SERVICE_LINE, id: "il_2", invoiceId: "inv_1" }],
    });

    const order = await orderService.createFromInvoice(mockedDb, "inv_1");

    expect(order).toBeNull();
    expect(mockedDb.order.create).not.toHaveBeenCalled();
  });

  it("refuses an invoice that does not exist", async () => {
    mockedDb.invoice.findUnique.mockResolvedValue(null);

    await expect(
      orderService.createFromInvoice(mockedDb, "inv_x"),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
