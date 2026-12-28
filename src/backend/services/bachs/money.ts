import { Prisma } from "@prisma/client";

export function feeFor(gross: Prisma.Decimal, bps: number): Prisma.Decimal {
  if (
    !gross.isFinite() ||
    gross.lte(0) ||
    gross.decimalPlaces() > 2 ||
    !Number.isInteger(bps) ||
    bps < 0 ||
    bps >= 10000
  ) {
    throw new Error("Invalid price");
  }
  const fee = gross
    .mul(bps)
    .div(10000)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  if (fee.gte(gross)) {
    throw new Error("Invalid fee");
  }
  return fee;
}

/**
 * Computes the platform fee for an outbound payment request, returning
 * `undefined` when the rounded fee is zero so callers omit it from payloads.
 */
export function platformFeeForRequest(
  gross: Prisma.Decimal,
  bps: number,
): Prisma.Decimal | undefined {
  const fee = feeFor(gross, bps);
  return fee.isZero() ? undefined : fee;
}
