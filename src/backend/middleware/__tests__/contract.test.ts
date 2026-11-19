import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  bodyValidatorMiddleware,
  pathParamValidatorMiddleware,
  queryValidatorMiddleware,
  withMiddleware,
} from "../index";

vi.mock("@/env", () => ({ env: {} }));

vi.mock("@/backend/services/auth", () => ({}));

const pathSchema = z
  .object({ id: z.coerce.number().int() })
  .transform(({ id }) => id);
const querySchema = z.object({ page: z.coerce.number().int() });
const bodySchema = z.object({ name: z.string().trim() });
const context = { params: Promise.resolve({ id: "42" }) };
const url = "https://example.test/api/items/42?page=2";

describe("withMiddleware request channels", () => {
  it("exposes the Zod outputs and keeps the original inputs", async () => {
    const route = withMiddleware<
      z.output<typeof bodySchema>,
      z.output<typeof pathSchema>,
      z.output<typeof querySchema>
    >(
      async (request, { params }) =>
        Response.json({
          raw: [request.parsedBody, request.parsedParams, request.parsedQuery],
          validated: [
            request.validatedData!.name,
            request.params!.toFixed(),
            request.query!.page,
          ],
          contextPath: params,
        }),
      [
        pathParamValidatorMiddleware(pathSchema),
        queryValidatorMiddleware(querySchema),
        bodyValidatorMiddleware(bodySchema),
      ],
    );

    const response = await route(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: " test " }),
      }),
      context,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      raw: [{ name: " test " }, { id: "42" }, { page: "2" }],
      validated: ["test", "42", 2],
      contextPath: 42,
    });
  });

  it("leaves unused outputs absent even when a request includes raw inputs", async () => {
    const route = withMiddleware<null, null, null>(
      async (request, { params }) => {
        expect(Object.hasOwn(request, "validatedData")).toBe(false);
        expect(Object.hasOwn(request, "params")).toBe(false);
        expect(Object.hasOwn(request, "query")).toBe(false);
        expect(params).toBeUndefined();
        expect(request.parsedParams).toEqual({ id: "42" });
        expect(request.parsedQuery).toEqual({ page: "2" });
        return Response.json({});
      },
      [],
    );

    expect((await route(new Request(url), context)).status).toBe(200);
  });

  it("stops before running the handler when the path is invalid", async () => {
    const route = withMiddleware<null, z.output<typeof pathSchema>, null>(
      async () => Response.json({}, { status: 200 }),
      [pathParamValidatorMiddleware(pathSchema)],
    );
    const response = await route(new Request(url), {
      params: Promise.resolve({ id: "invalid" }),
    });
    expect(response.status).toBe(422);
  });
});
