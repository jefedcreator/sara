import { describe, expect, it } from "vitest";

import { SUPPORT_EMAIL, supportMailto } from "./support";

describe("Sara support address", () => {
  it("uses the shared Interacti inbox", () => {
    expect(SUPPORT_EMAIL).toBe("support@interacti.xyz");
    expect(supportMailto()).toBe("mailto:support@interacti.xyz");
  });

  it("encodes the subject", () => {
    expect(supportMailto("Sara support")).toBe(
      "mailto:support@interacti.xyz?subject=Sara%20support",
    );
  });
});
