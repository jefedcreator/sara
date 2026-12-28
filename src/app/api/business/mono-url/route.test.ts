import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

describe("GET /api/business/mono-url (retired)", () => {
  it("returns 410 Gone with standard ApiResponse envelope", async () => {
    const request = new NextRequest("http://localhost:3000/api/business/mono-url", {
      method: "GET",
    });

    const response = await GET(request, { params: Promise.resolve({}) });
    const body = (await response.json()) as {
      status: number;
      message: string;
      data: null;
    };

    expect(response.status).toBe(410);
    expect(body).toEqual({
      status: 410,
      message:
        "Mono bank linking has been retired. Set up payments with Bachs Connect in Settings.",
      data: null,
    });
  });
});
