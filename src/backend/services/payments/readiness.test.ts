import { describe, expect, it } from "vitest";
import { paymentSetupSchema } from "@/backend/validators/payment-setup.validator";
import {
  canCollect,
  merchantStateSchema,
  normalizeMerchantState,
  toOwnerPaymentStatus,
} from "./readiness";

describe("canCollect", () => {
  it("holds pending merchants and stops a suspended merchant", () => {
    const m = {
      enrolled: true,
      state: "ACTIVE",
      card: false,
      transfer: true,
      payouts: true,
      bankReady: true,
    };
    expect(canCollect(m, "pilot")).toBe(true);
    expect(canCollect({ ...m, payouts: false }, "all")).toBe(false);
    expect(canCollect({ ...m, state: "RESTRICTED" }, "all")).toBe(false);
    expect(canCollect({ ...m, enrolled: false }, "pilot")).toBe(false);
    expect(canCollect(m, "off")).toBe(false);
  });

  it("enforces all readiness gates across off, pilot, and all modes", () => {
    const active = {
      enrolled: false,
      state: "ACTIVE",
      card: true,
      transfer: false,
      payouts: true,
      bankReady: true,
    };

    expect(canCollect(null, "all")).toBe(false);
    expect(canCollect(active, "all")).toBe(true);
    expect(canCollect(active, "pilot")).toBe(false);
    expect(canCollect({ ...active, bankReady: false }, "all")).toBe(false);
    expect(
      canCollect({ ...active, card: false, transfer: false }, "all"),
    ).toBe(false);

    for (const nonActiveState of [
      "NEW",
      "VERIFYING",
      "ACTION_REQUIRED",
      "RESTRICTED",
      "CLOSED",
      "UNKNOWN_STATE",
    ]) {
      expect(
        canCollect({ ...active, enrolled: true, state: nonActiveState }, "all"),
      ).toBe(false);
    }
  });
});

describe("merchant state vocabulary and owner status projection", () => {
  it("accepts the six normalized merchant states and defaults unknowns to disabled", () => {
    for (const state of [
      "NEW",
      "VERIFYING",
      "ACTION_REQUIRED",
      "ACTIVE",
      "RESTRICTED",
      "CLOSED",
    ]) {
      expect(merchantStateSchema.safeParse(state).success).toBe(true);
      expect(normalizeMerchantState(state)).toBe(state);
    }

    expect(merchantStateSchema.safeParse("PENDING").success).toBe(false);
    expect(normalizeMerchantState("SOMETHING_NEW")).toBe("RESTRICTED");
    expect(normalizeMerchantState(null)).toBe("NEW");
    expect(normalizeMerchantState(undefined)).toBe("NEW");
  });

  it("projects safe owner status without setupDigest or raw provider IDs", () => {
    const checkedAt = new Date("2026-12-28T10:00:00.000Z");
    const status = toOwnerPaymentStatus(
      {
        id: "m_internal_1",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_secret_123",
        setupDigest: "deadbeef1234567890",
        enrolled: true,
        card: true,
        transfer: true,
        payouts: true,
        bankReady: true,
        state: "ACTIVE",
        checkedAt,
        revision: 3,
        createdAt: checkedAt,
        updatedAt: checkedAt,
      },
      "pilot",
    );

    expect(status).toEqual({
      connected: true,
      state: "ACTIVE",
      enrolled: true,
      card: true,
      transfer: true,
      payouts: true,
      bankReady: true,
      canCollect: true,
      checkedAt,
    });
    expect("setupDigest" in status).toBe(false);
    expect("accountId" in status).toBe(false);
    expect("id" in status).toBe(false);
    expect("businessId" in status).toBe(false);

    expect(toOwnerPaymentStatus(null, "pilot")).toEqual({
      connected: false,
      state: "NEW",
      enrolled: false,
      card: false,
      transfer: false,
      payouts: false,
      bankReady: false,
      canCollect: false,
      checkedAt: null,
    });
  });
});

describe("paymentSetupSchema", () => {
  it("validates start, resume, refresh, and dashboard actions strictly", () => {
    const start = paymentSetupSchema.safeParse({
      action: "start",
      entity: "company",
      displayName: "  Ada Beauty Studio  ",
      firstName: " Ada ",
      lastName: " Okafor ",
      email: "ada@example.com",
    });
    expect(start.success).toBe(true);
    if (start.success && start.data.action === "start") {
      expect(start.data.displayName).toBe("Ada Beauty Studio");
      expect(start.data.firstName).toBe("Ada");
      expect(start.data.lastName).toBe("Okafor");
    }

    expect(paymentSetupSchema.safeParse({ action: "resume" }).success).toBe(
      true,
    );
    expect(paymentSetupSchema.safeParse({ action: "refresh" }).success).toBe(
      true,
    );
    expect(paymentSetupSchema.safeParse({ action: "dashboard" }).success).toBe(
      true,
    );

    expect(
      paymentSetupSchema.safeParse({ action: "resume", extra: true }).success,
    ).toBe(false);
    expect(
      paymentSetupSchema.safeParse({
        action: "start",
        entity: "partnership",
        displayName: "Studio",
        firstName: "Ada",
        lastName: "Okafor",
        email: "not-an-email",
      }).success,
    ).toBe(false);
  });
});
