import { createHmac, timingSafeEqual } from "node:crypto";

export const BACHS_SIGNATURE_V2_HEADER = "x-bachs-signature-v2";
export const BACHS_SIGNATURE_TOLERANCE_SECONDS = 300;

const HEADER_PAIR_PATTERN = /^[a-z0-9_]+=.+$/i;
const INTEGER_TIMESTAMP_PATTERN = /^\d+$/;
const V1_DIGEST_PATTERN = /^v1=[a-f0-9]{64}$/i;

/**
 * Verifies a Bachs V2 webhook delivery signature (`X-Bachs-Signature-V2`).
 *
 * Requires:
 * - A nonempty signing secret and finite Unix-second clock (`now`)
 * - Well-formed comma-separated `key=value` segments with no empty tokens
 * - Exactly one integer `t=<unix_seconds>` within ±300 seconds of `now`
 * - At least one valid 64-hex `v1=<hmac_sha256>` matching `HMAC-SHA256(secret, `${t}.${raw}`)`
 *   compared with constant-time `timingSafeEqual` on equal-length digests
 */
export function verifyDelivery(
  raw: Buffer,
  header: string,
  secret: string,
  now: number,
): boolean {
  if (!secret || !header || !Number.isFinite(now)) {
    return false;
  }

  const parts = header.split(",").map((part) => part.trim());
  if (parts.some((part) => !HEADER_PAIR_PATTERN.test(part))) {
    return false;
  }

  const times = parts.filter((part) => part.startsWith("t="));
  const stamp = times[0]?.slice(2) ?? "";
  if (times.length !== 1 || !INTEGER_TIMESTAMP_PATTERN.test(stamp)) {
    return false;
  }

  const timestamp = Number(stamp);
  if (
    !Number.isSafeInteger(timestamp) ||
    Math.abs(now - timestamp) > BACHS_SIGNATURE_TOLERANCE_SECONDS
  ) {
    return false;
  }

  const v1Parts = parts.filter((part) => part.startsWith("v1="));
  if (
    v1Parts.length === 0 ||
    v1Parts.some((part) => !V1_DIGEST_PATTERN.test(part))
  ) {
    return false;
  }

  const expected = createHmac("sha256", secret)
    .update(`${stamp}.`)
    .update(raw)
    .digest();

  let matched = false;
  for (const part of v1Parts) {
    const candidate = Buffer.from(part.slice(3), "hex");
    if (
      candidate.length === expected.length &&
      timingSafeEqual(expected, candidate)
    ) {
      matched = true;
    }
  }

  return matched;
}
