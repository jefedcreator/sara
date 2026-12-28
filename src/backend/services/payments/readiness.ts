import type { MerchantAccount } from "@prisma/client";
import { z } from "zod";
import type { BachsCheckoutMode } from "@/backend/services/bachs/config";

export const MERCHANT_STATES = [
  "NEW",
  "VERIFYING",
  "ACTION_REQUIRED",
  "ACTIVE",
  "RESTRICTED",
  "CLOSED",
] as const;

export const merchantStateSchema = z.enum(MERCHANT_STATES);
export type MerchantState = z.output<typeof merchantStateSchema>;

export type MerchantReadiness = Pick<
  MerchantAccount,
  "state" | "enrolled" | "card" | "transfer" | "payouts" | "bankReady"
>;

export interface OwnerPaymentStatus {
  connected: boolean;
  state: MerchantState;
  enrolled: boolean;
  card: boolean;
  transfer: boolean;
  payouts: boolean;
  bankReady: boolean;
  canCollect: boolean;
  checkedAt: Date | null;
}

/**
 * Normalizes a stored merchant state string into the fixed vocabulary.
 * Null/undefined represents a merchant that has not started setup ("NEW");
 * any unknown non-empty value defaults closed to "RESTRICTED" (disabled).
 */
export function normalizeMerchantState(raw: unknown): MerchantState {
  if (raw === null || raw === undefined) {
    return "NEW";
  }
  const parsed = merchantStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : "RESTRICTED";
}

export function canCollect(
  m: MerchantReadiness | null,
  mode: BachsCheckoutMode,
): boolean {
  return (
    !!m &&
    mode !== "off" &&
    (mode === "all" || m.enrolled) &&
    m.state === "ACTIVE" &&
    m.payouts &&
    m.bankReady &&
    (m.card || m.transfer)
  );
}

/**
 * Projects a MerchantAccount row into a safe owner-facing status payload.
 * Intentionally excludes internal identifiers, setupDigest, and raw provider IDs.
 */
export function toOwnerPaymentStatus(
  merchant: MerchantAccount | null,
  mode: BachsCheckoutMode,
): OwnerPaymentStatus {
  if (!merchant) {
    return {
      connected: false,
      state: "NEW",
      enrolled: false,
      card: false,
      transfer: false,
      payouts: false,
      bankReady: false,
      canCollect: false,
      checkedAt: null,
    };
  }

  const state = normalizeMerchantState(merchant.state);
  return {
    connected: Boolean(merchant.accountId),
    state,
    enrolled: merchant.enrolled,
    card: merchant.card,
    transfer: merchant.transfer,
    payouts: merchant.payouts,
    bankReady: merchant.bankReady,
    canCollect: canCollect({ ...merchant, state }, mode),
    checkedAt: merchant.checkedAt ?? null,
  };
}
