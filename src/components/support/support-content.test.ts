import { describe, expect, it } from "vitest";

import { LANDING_FAQ } from "@/components/landing/landing-page";

import { SUPPORT_GROUPS, SUPPORT_INTRO, SUPPORT_TIP } from "./support-content";

describe("Sara support content", () => {
  it("groups owner questions and gives each one an answer", () => {
    expect(SUPPORT_INTRO.trim()).not.toBe("");
    expect(SUPPORT_GROUPS.length).toBeGreaterThanOrEqual(3);
    expect(SUPPORT_GROUPS.length).toBeLessThanOrEqual(5);
    expect(SUPPORT_GROUPS.map(({ title }) => title)).toEqual(
      expect.arrayContaining(["Getting started", "Account & privacy"]),
    );

    for (const group of SUPPORT_GROUPS) {
      expect(group.title.trim()).not.toBe("");
      expect(group.items.length).toBeGreaterThanOrEqual(3);
      expect(group.items.length).toBeLessThanOrEqual(5);
      for (const { q, a } of group.items) {
        expect(q.trim()).not.toBe("");
        expect(a.trim()).not.toBe("");
        expect(a).not.toMatch(/refund within|guarantee|24 hours/i);
      }
      if (group.link) {
        expect(["/signin", "/onboarding", "/settings"]).toContain(group.link.href);
      }
    }
  });

  it("offers different questions from the landing FAQ", () => {
    const landingQuestions = LANDING_FAQ.map(({ q }) => q.toLowerCase());
    for (const { items } of SUPPORT_GROUPS) {
      for (const { q } of items) {
        expect(landingQuestions).not.toContain(q.toLowerCase());
      }
    }
  });

  it("asks for the details needed to find an issue", () => {
    expect(SUPPORT_TIP).toContain("the email on your account");
    expect(SUPPORT_TIP).toContain("booking, order or invoice");
  });

  it("explains connected account payouts without stale Paystack or Mono copy", () => {
    const allCopy = [
      ...SUPPORT_GROUPS.flatMap((g) => g.items.map((i) => `${i.q} ${i.a}`)),
      ...LANDING_FAQ.map((i) => `${i.q} ${i.a}`),
    ].join("\n");

    expect(allCopy).not.toMatch(/paystack|mono/i);
    expect(allCopy).toMatch(/credited to your.*connected.*account/i);
  });
});
