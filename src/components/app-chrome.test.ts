import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { navFor } from "./app-chrome";

describe("Sara support links", () => {
  it.each(["SERVICES", "PRODUCTS", "BOTH"] as const)(
    "follows Settings in the navigation for %s",
    (sells) => {
      expect(navFor(sells).slice(-2)).toEqual([
        { href: "/settings", label: "Settings" },
        { href: "/support", label: "Support" },
      ]);
    },
  );

  it("links to support and the FAQs from the landing footer", () => {
    const landing = readFileSync(
      "src/components/landing/landing-page.tsx",
      "utf8",
    );
    const footer = landing.slice(landing.indexOf("<footer"));
    expect(footer).toContain('href="/support"');
    expect(footer).toContain('href="/support#faqs"');
  });

  it("links to support from sign-in", () => {
    const signin = readFileSync("src/app/signin/page.tsx", "utf8");
    expect(signin).toContain('href="/support"');
  });
});
