import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockRequest } from "@/backend/test-utils/mock-request";

const { mockedEnv, mockedRunPaymentBatch } = vi.hoisted(() => ({
  mockedEnv: { CRON_SECRET: "test-cron-secret" as string | undefined },
  mockedRunPaymentBatch: vi.fn(),
}));

vi.mock("@/env", () => ({ env: mockedEnv }));
vi.mock("@/backend/services/payments/worker", () => ({
  runPaymentBatch: mockedRunPaymentBatch,
}));

import { POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mockedEnv.CRON_SECRET = "test-cron-secret";
  mockedRunPaymentBatch.mockResolvedValue({ processed: 3, review: 1 });
});

function requestWithAuth(header?: string) {
  return createMockRequest({
    method: "POST",
    url: "http://localhost:3000/api/cron/payments",
    headers: header ? { authorization: header } : {},
  });
}

describe("POST /api/cron/payments", () => {
  it("rejects a missing Authorization header", async () => {
    const response = await POST(requestWithAuth(), {
      params: Promise.resolve({}),
    });

    expect(response.status).toBe(401);
    expect(mockedRunPaymentBatch).not.toHaveBeenCalled();
  });

  it("rejects an invalid CRON_SECRET bearer token", async () => {
    const response = await POST(requestWithAuth("Bearer wrong-secret"), {
      params: Promise.resolve({}),
    });

    expect(response.status).toBe(401);
    expect(mockedRunPaymentBatch).not.toHaveBeenCalled();
  });

  it("fails closed when CRON_SECRET is not configured", async () => {
    mockedEnv.CRON_SECRET = undefined;

    const response = await POST(requestWithAuth("Bearer anything"), {
      params: Promise.resolve({}),
    });

    expect(response.status).toBe(500);
    expect(mockedRunPaymentBatch).not.toHaveBeenCalled();
  });

  it("runs a payment batch and returns aggregate counts only", async () => {
    const response = await POST(requestWithAuth("Bearer test-cron-secret"), {
      params: Promise.resolve({}),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockedRunPaymentBatch).toHaveBeenCalledWith(expect.any(Date));
    expect(body).toEqual({
      status: 200,
      message: "Payment recovery batch complete",
      data: { processed: 3, review: 1 },
    });
  });
});
