import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { feeFor, platformFeeForRequest } from "./money";

describe("feeFor", () => {
  it("computes the platform amount in naira with one rounding step", () => {
    expect(feeFor(new Prisma.Decimal("25000"), 100).toFixed(2)).toBe("250.00");
    expect(feeFor(new Prisma.Decimal("1.50"), 100).toFixed(2)).toBe("0.02");
    expect(() => feeFor(new Prisma.Decimal("1"), 10000)).toThrow();
  });

  it("supports zero commission and omits a zero fee from outbound requests", () => {
    const zeroFee = feeFor(new Prisma.Decimal("25000"), 0);
    expect(zeroFee.toFixed(2)).toBe("0.00");
    expect(platformFeeForRequest(new Prisma.Decimal("25000"), 0)).toBeUndefined();

    // Non-zero bps that rounds down to 0.00 is also omitted from the request.
    expect(feeFor(new Prisma.Decimal("0.01"), 100).toFixed(2)).toBe("0.00");
    expect(platformFeeForRequest(new Prisma.Decimal("0.01"), 100)).toBeUndefined();

    // Non-zero rounded fee is preserved.
    expect(platformFeeForRequest(new Prisma.Decimal("25000"), 100)?.toFixed(2)).toBe(
      "250.00",
    );
  });

  it("rejects amounts below one kobo (more than 2 decimal places)", () => {
    expect(() => feeFor(new Prisma.Decimal("0.001"), 100)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("0.009"), 100)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("10.005"), 100)).toThrow("Invalid price");
  });

  it("rejects zero, negative, and non-finite gross amounts", () => {
    expect(() => feeFor(new Prisma.Decimal("0"), 100)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("-100"), 100)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("-0.01"), 100)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal(Number.NaN), 100)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal(Number.POSITIVE_INFINITY), 100)).toThrow(
      "Invalid price",
    );
  });

  it("rejects negative, non-integer, and out-of-range basis points", () => {
    expect(() => feeFor(new Prisma.Decimal("100"), -1)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("100"), 1.5)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("100"), Number.NaN)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("100"), Number.POSITIVE_INFINITY)).toThrow(
      "Invalid price",
    );
    expect(() => feeFor(new Prisma.Decimal("100"), 10000)).toThrow("Invalid price");
    expect(() => feeFor(new Prisma.Decimal("100"), 15000)).toThrow("Invalid price");
  });

  it("rejects fees that round up to the gross amount", () => {
    // 0.01 * 5000 / 10000 = 0.005 -> rounds half-up to 0.01 === gross
    expect(() => feeFor(new Prisma.Decimal("0.01"), 5000)).toThrow("Invalid fee");
    expect(() => feeFor(new Prisma.Decimal("0.01"), 9999)).toThrow("Invalid fee");
    // 0.02 * 9900 / 10000 = 0.0198 -> rounds to 0.02 === gross
    expect(() => feeFor(new Prisma.Decimal("0.02"), 9900)).toThrow("Invalid fee");

    // 0.02 * 5000 / 10000 = 0.01 < 0.02 -> valid
    expect(feeFor(new Prisma.Decimal("0.02"), 5000).toFixed(2)).toBe("0.01");
  });
});
