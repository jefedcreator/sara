import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SUPPORT_GROUPS } from "@/components/support/support-content";

import SupportPage, { metadata } from "./page";

describe("Sara support page", () => {
  it("has support metadata", () => {
    expect(metadata.title).toBe("Support · Sara");
    expect(metadata.description).toBe(
      "Get help running your business on Sara: write to support, or find quick answers about bookings, orders, invoices and your account.",
    );
  });

  it("renders the contact links and all answers without JavaScript", () => {
    const html = renderToStaticMarkup(<SupportPage />);
    const items = SUPPORT_GROUPS.flatMap((group) => group.items);
    expect(html).toContain("How can we help?");
    expect(
      html.match(
        /href="mailto:support@interacti.xyz\?subject=Sara%20support"/g,
      ),
    ).toHaveLength(2);
    expect(html).toContain('id="faqs"');
    expect(html.match(/<details\b/g)).toHaveLength(items.length);
    expect(html.match(/<summary\b/g)).toHaveLength(items.length);
    for (const { a } of items) {
      expect(html).toContain(renderToStaticMarkup(<p>{a}</p>).slice(3, -4));
    }
    expect(html).toContain("Still need help?");
  });

  it("is outside the signed-in middleware matcher", () => {
    const middleware = readFileSync("src/middleware.ts", "utf8");
    const matcherStart = middleware.indexOf("matcher:");
    expect(matcherStart).toBeGreaterThan(-1);
    expect(middleware.slice(matcherStart)).not.toContain('"/support');
  });
});
