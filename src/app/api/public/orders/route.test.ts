import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMockRequest } from "@/backend/test-utils/mock-request";

vi.mock("@/backend/services/order", () => ({
  orderService: { startCheckout: vi.fn() },
}));

import { orderService } from "@/backend/services/order";
import { ConflictException } from "@/utils/exceptions";
import { POST } from "./route";

const mockedOrder = orderService as any;

const BODY = {
  productSlug: "frontal-wig",
  optionId: "opt_1",
  quantity: 2,
  fulfilment: "DELIVERY",
  deliveryAddress: "12 Admiralty Way",
  clientName: "Tolu Adeyemi",
  clientPhone: "08035550142",
  clientEmail: "tolu@example.com",
};

function post(body: unknown, headers: Record<string, string> = {}) {
  return createMockRequest({
    method: "POST",
    url: "http://localhost:3000/api/public/orders",
    headers,
    body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedOrder.startCheckout.mockResolvedValue({
    order: {
      id: "ord_1",
      slug: "tobi-hair-abc",
      publicId: "pub_1",
      status: "AWAITING_PAYMENT",
      orderNumber: null,
      total: "93000",
    },
    paymentUrl: "https://checkout.bachs.io/s/ord_1",
    paymentReference: "att_ord_1",
  });
});

describe("POST /api/public/orders", () => {
  it("starts a checkout and returns the payment url", async () => {
    const response = await POST(post(BODY), { params: Promise.resolve({}) });

    expect(response.status).toBe(201);
    const json = await response.json();
    expect(json.status).toBe(201);
    expect(json.data.paymentUrl).toBe("https://checkout.bachs.io/s/ord_1");
    expect(json.data.paymentReference).toBe("att_ord_1");
    expect(json.data.slug).toBe("tobi-hair-abc");
    expect(json.data.orderNumber).toBeNull();
    expect(mockedOrder.startCheckout).toHaveBeenCalledWith(BODY);
  });

  it("forwards a valid UUID Idempotency-Key header as requestKey", async () => {
    const key = "33333333-3333-4333-8333-333333333333";
    const response = await POST(post(BODY, { "Idempotency-Key": key }), {
      params: Promise.resolve({}),
    });

    expect(response.status).toBe(201);
    expect(mockedOrder.startCheckout).toHaveBeenCalledWith({
      ...BODY,
      requestKey: key,
    });
  });

  it("returns 400 when Idempotency-Key header is not a valid UUID", async () => {
    const response = await POST(
      post(BODY, { "Idempotency-Key": "not-a-uuid" }),
      { params: Promise.resolve({}) },
    );

    expect(response.status).toBe(400);
    expect(mockedOrder.startCheckout).not.toHaveBeenCalled();
  });

  it("accepts a pickup order without an address or email", async () => {
    const body = { ...BODY, fulfilment: "PICKUP" } as Record<string, unknown>;
    delete body.deliveryAddress;
    delete body.clientEmail;

    const response = await POST(post(body), { params: Promise.resolve({}) });

    expect(response.status).toBe(201);
    expect(mockedOrder.startCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        fulfilment: "PICKUP",
        productSlug: "frontal-wig",
        clientPhone: "08035550142",
      }),
    );
  });

  it("returns 422 when required fields are missing", async () => {
    const body = { ...BODY } as Record<string, unknown>;
    delete body.clientPhone;

    const response = await POST(post(body), { params: Promise.resolve({}) });

    expect(response.status).toBe(422);
    expect(mockedOrder.startCheckout).not.toHaveBeenCalled();
  });

  it("returns 422 for a bad quantity or fulfilment", async () => {
    expect((await POST(post({ ...BODY, quantity: 0 }), { params: Promise.resolve({}) })).status).toBe(422);
    expect(
      (await POST(post({ ...BODY, fulfilment: "COURIER" }), { params: Promise.resolve({}) })).status,
    ).toBe(422);
    expect(mockedOrder.startCheckout).not.toHaveBeenCalled();
  });

  it("returns 422 for an unknown field", async () => {
    const response = await POST(post({ ...BODY, surprise: true }), { params: Promise.resolve({}) });

    expect(response.status).toBe(422);
    expect(mockedOrder.startCheckout).not.toHaveBeenCalled();
  });

  it("maps a service error to its status code", async () => {
    mockedOrder.startCheckout.mockRejectedValue(
      new ConflictException("Only 4 left"),
    );

    const response = await POST(post(BODY), { params: Promise.resolve({}) });

    expect(response.status).toBe(409);
    const json = await response.json();
    expect(json.message).toBe("Only 4 left");
  });
});
