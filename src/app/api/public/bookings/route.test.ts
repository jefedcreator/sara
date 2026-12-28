import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/backend/services/booking", () => ({
  bookingService: { createWithPayment: vi.fn() },
}));

import { bookingService } from "@/backend/services/booking";
import { BadRequestException } from "@/utils/exceptions";
import { POST } from "./route";

const mockedBooking = bookingService as any;
beforeEach(() => vi.clearAllMocks());

function postReq(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://x/api/public/bookings", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}

const CONTEXT = { params: Promise.resolve({}) };
const START = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
const END = new Date(Date.now() + 25 * 3600 * 1000).toISOString();

describe("POST /api/public/bookings", () => {
  it("creates a booking, forwards UUID Idempotency-Key, and omits callbackUrl", async () => {
    const key = "11111111-1111-4111-8111-111111111111";
    mockedBooking.createWithPayment.mockResolvedValue({
      booking: { id: "bkg_1", slug: "haircut-ada-1" },
      paymentUrl: "https://checkout.bachs.io/s/bkg_1",
      paymentReference: "att_1",
    });
    const res = await POST(
      postReq(
        { serviceSlug: "haircut", startTime: START, endTime: END, clientName: "Ada" },
        { "Idempotency-Key": key },
      ),
      CONTEXT,
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data.paymentUrl).toBe("https://checkout.bachs.io/s/bkg_1");
    expect(json.data.paymentReference).toBe("att_1");
    expect(mockedBooking.createWithPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceSlug: "haircut",
        clientName: "Ada",
        requestKey: key,
      }),
    );
    expect(mockedBooking.createWithPayment.mock.calls[0][0]).not.toHaveProperty(
      "callbackUrl",
    );
  });

  it("returns 400 when Idempotency-Key header is not a valid UUID", async () => {
    const res = await POST(
      postReq(
        { serviceSlug: "haircut", startTime: START, endTime: END, clientName: "Ada" },
        { "Idempotency-Key": "invalid-key" },
      ),
      CONTEXT,
    );
    expect(res.status).toBe(400);
    expect(mockedBooking.createWithPayment).not.toHaveBeenCalled();
  });

  it("returns 422 when required fields are missing", async () => {
    const res = await POST(postReq({ serviceSlug: "haircut" }), CONTEXT);
    expect(res.status).toBe(422);
    expect(mockedBooking.createWithPayment).not.toHaveBeenCalled();
  });

  it("maps a service error to its status code", async () => {
    mockedBooking.createWithPayment.mockRejectedValue(new BadRequestException("Slot taken"));
    const res = await POST(postReq({
      serviceSlug: "haircut", startTime: START, endTime: END, clientName: "Ada",
    }), CONTEXT);
    expect(res.status).toBe(400);
  });
});
