import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, OPTIONS } from "@/app/api/admin/search-console/route";
import { HttpException } from "@/utils/exceptions";
import {
  readSearchConsole,
  type AdminSearchConsole,
} from "../kit/search-console";

const env = vi.hoisted(
  (): { ADMIN_API_TOKEN?: string; ADMIN_ORIGIN: string } => ({
    ADMIN_API_TOKEN: "test-admin-token",
    ADMIN_ORIGIN: "https://admin.interacti.test",
  }),
);
vi.mock("@/env", () => ({ env }));
vi.mock("../kit/search-console", () => ({ readSearchConsole: vi.fn() }));

const token = "test-admin-token";
const data: AdminSearchConsole = {
  days: 30,
  configured: false,
  note: "Set GSC_SITE_URL on the server and restart it.",
  through: null,
  metrics: [],
  series: [],
  top: { queries: [], pages: [] },
};

function request(query = "days=30", bearer = token, method = "GET") {
  return new NextRequest(
    `https://product.test/api/admin/search-console?${query}`,
    {
      method,
      headers: { authorization: `Bearer ${bearer}`, origin: env.ADMIN_ORIGIN },
    },
  );
}

const context = { params: Promise.resolve({}) };

beforeEach(() => {
  env.ADMIN_API_TOKEN = token;
  vi.resetAllMocks();
});

describe("Search Console admin route", () => {
  it("wraps the report in the product envelope", async () => {
    vi.mocked(readSearchConsole).mockResolvedValueOnce(data);
    const response = await GET(request(), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 200,
      message: "Search Console retrieved",
      data,
    });
    expect(readSearchConsole).toHaveBeenCalledExactlyOnceWith(30);
  });

  it("checks whether admin is enabled and validates the token before the query", async () => {
    env.ADMIN_API_TOKEN = undefined;
    expect((await GET(request("days=5"), context)).status).toBe(404);
    env.ADMIN_API_TOKEN = token;
    expect((await GET(request("days=5", "wrong"), context)).status).toBe(401);
    expect(readSearchConsole).not.toHaveBeenCalled();
  });

  it.each([
    ["days=5", "days"],
    ["days=7&days=30", "days"],
    ["days=7&x=1", "x"],
    ["", "days"],
  ])("rejects the invalid query %s", async (query, field) => {
    const response = await GET(request(query), context);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      message: `Invalid query parameter: ${field}`,
    });
    expect(readSearchConsole).not.toHaveBeenCalled();
  });

  it("answers preflight with 204 without a token", async () => {
    const response = await OPTIONS(
      new NextRequest("https://product.test/api/admin/search-console", {
        method: "OPTIONS",
        headers: { origin: env.ADMIN_ORIGIN },
      }),
      context,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
      env.ADMIN_ORIGIN,
    );
    expect(readSearchConsole).not.toHaveBeenCalled();
  });

  it("preserves the fixed upstream error", async () => {
    const message = "Search Console quota exceeded";
    vi.mocked(readSearchConsole).mockRejectedValueOnce(
      new HttpException(message, 502),
    );
    const response = await GET(request(), context);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ message });
  });
});
