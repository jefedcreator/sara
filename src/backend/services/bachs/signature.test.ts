import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyDelivery } from "./signature";

function sign(raw: Buffer, secret: string, timestamp: number): string {
  const mac = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(raw)
    .digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

describe("verifyDelivery", () => {
  it("accepts a rotated signature and rejects mutations and stale requests", () => {
    const raw = Buffer.from('{ "id": "evt_1" }');
    const mac = createHmac("sha256", "test")
      .update("100.")
      .update(raw)
      .digest("hex");
    const h = "t=100,v1=" + "0".repeat(64) + ",v1=" + mac;
    expect(verifyDelivery(raw, h, "test", 101)).toBe(true);
    expect(verifyDelivery(Buffer.from("{}"), h, "test", 101)).toBe(false);
    expect(verifyDelivery(raw, h, "test", 401)).toBe(false);
  });

  it("enforces the ±300 second timestamp window inclusively", () => {
    const raw = Buffer.from('{"id":"evt_window"}');
    const header = sign(raw, "whsec_window", 1000);

    expect(verifyDelivery(raw, header, "whsec_window", 700)).toBe(true);
    expect(verifyDelivery(raw, header, "whsec_window", 1300)).toBe(true);
    expect(verifyDelivery(raw, header, "whsec_window", 699)).toBe(false);
    expect(verifyDelivery(raw, header, "whsec_window", 1301)).toBe(false);
  });

  it("accepts uppercase hex digests and whitespace around comma separators", () => {
    const raw = Buffer.from('{"id":"evt_upper"}');
    const mac = createHmac("sha256", "whsec_upper")
      .update("500.")
      .update(raw)
      .digest("hex")
      .toUpperCase();
    const header = ` t=500 , v1=${mac} `;

    expect(verifyDelivery(raw, header, "whsec_upper", 510)).toBe(true);
  });

  it("rejects empty secret, missing header, or non-finite clock", () => {
    const raw = Buffer.from('{"id":"evt_1"}');
    const header = sign(raw, "whsec_1", 100);

    expect(verifyDelivery(raw, header, "", 101)).toBe(false);
    expect(verifyDelivery(raw, "", "whsec_1", 101)).toBe(false);
    expect(verifyDelivery(raw, "   ", "whsec_1", 101)).toBe(false);
    expect(verifyDelivery(raw, header, "whsec_1", Number.NaN)).toBe(false);
    expect(
      verifyDelivery(raw, header, "whsec_1", Number.POSITIVE_INFINITY),
    ).toBe(false);
  });

  it("rejects ambiguous, duplicate-timestamp, or malformed headers", () => {
    const raw = Buffer.from('{"id":"evt_ambiguous"}');
    const mac = createHmac("sha256", "whsec_1")
      .update("100.")
      .update(raw)
      .digest("hex");

    // Duplicate t=
    expect(verifyDelivery(raw, `t=100,t=100,v1=${mac}`, "whsec_1", 101)).toBe(
      false,
    );
    // Missing t=
    expect(verifyDelivery(raw, `v1=${mac}`, "whsec_1", 101)).toBe(false);
    // Non-integer t=
    expect(verifyDelivery(raw, `t=100.5,v1=${mac}`, "whsec_1", 101)).toBe(
      false,
    );
    expect(verifyDelivery(raw, `t=-100,v1=${mac}`, "whsec_1", 101)).toBe(false);
    expect(verifyDelivery(raw, `t=abc,v1=${mac}`, "whsec_1", 101)).toBe(false);
    // Empty segment / trailing comma
    expect(verifyDelivery(raw, `t=100,,v1=${mac}`, "whsec_1", 101)).toBe(false);
    expect(verifyDelivery(raw, `t=100,v1=${mac},`, "whsec_1", 101)).toBe(false);
    // Non-hex or wrong-length v1=
    expect(verifyDelivery(raw, `t=100,v1=deadbeef`, "whsec_1", 101)).toBe(
      false,
    );
    expect(
      verifyDelivery(raw, `t=100,v1=${"z".repeat(64)}`, "whsec_1", 101),
    ).toBe(false);
    // V1-only / non-v1 signature scheme
    expect(verifyDelivery(raw, `t=100,v0=${mac}`, "whsec_1", 101)).toBe(false);
    expect(verifyDelivery(raw, mac, "whsec_1", 101)).toBe(false);
  });

  it("verifies exact raw bytes including JSON whitespace differences", () => {
    const compact = Buffer.from('{"id":"evt_ws"}');
    const spaced = Buffer.from('{\n  "id": "evt_ws"\n}');
    const compactSig = sign(compact, "whsec_ws", 200);
    const spacedSig = sign(spaced, "whsec_ws", 200);

    expect(verifyDelivery(compact, compactSig, "whsec_ws", 201)).toBe(true);
    expect(verifyDelivery(spaced, spacedSig, "whsec_ws", 201)).toBe(true);
    expect(verifyDelivery(compact, spacedSig, "whsec_ws", 201)).toBe(false);
    expect(verifyDelivery(spaced, compactSig, "whsec_ws", 201)).toBe(false);
  });
});
