import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { OwnerPaymentStatus } from "@/types";

import {
  createSingleFlightGuard,
  formatFeeDisclosure,
  isChatLinkPath,
  PaymentSetup,
  resolvePaymentViewState,
  type PaymentSetupProps,
} from "./payment-setup";

const BASE_STATUS: OwnerPaymentStatus = {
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

function renderSetup(overrides: Partial<PaymentSetupProps> = {}) {
  return renderToStaticMarkup(
    <PaymentSetup
      status={BASE_STATUS}
      businessName="Tobi Beauty"
      currency="NGN"
      defaultEmail="tobi@example.com"
      defaultOwnerName="Tobi Adeyemi"
      platformFeeBps={150}
      {...overrides}
    />,
  );
}

describe("PaymentSetup", () => {
  it("renders distinct copy for unstarted, pending, incomplete, restricted, active and failed payout states", () => {
    const unstarted = renderSetup({ status: BASE_STATUS });
    expect(unstarted).toContain("Not set up");
    expect(unstarted).toContain("Set up online payments");
    expect(unstarted).toContain("Agreed fees");
    expect(unstarted).toContain("1.5%");

    const pending = renderSetup({
      status: { ...BASE_STATUS, connected: true, state: "VERIFYING" },
    });
    expect(pending).toContain("Under review");
    expect(pending).toContain("reviewing your verification details");
    expect(pending).toContain("Refresh status");

    const incomplete = renderSetup({
      status: { ...BASE_STATUS, connected: true, state: "ACTION_REQUIRED" },
    });
    expect(incomplete).toContain("Action needed");
    expect(incomplete).toContain("Resume setup");

    const restricted = renderSetup({
      status: { ...BASE_STATUS, connected: true, state: "RESTRICTED" },
    });
    expect(restricted).toContain("Restricted");
    expect(restricted).toContain("Update account details");
    expect(restricted).toContain("/support");

    const failedPayout = renderSetup({
      status: {
        ...BASE_STATUS,
        connected: true,
        state: "ACTIVE",
        payouts: false,
        bankReady: false,
      },
    });
    expect(failedPayout).toContain("Payout issue");
    expect(failedPayout).toContain("Update payout bank");

    const active = renderSetup({
      status: {
        ...BASE_STATUS,
        connected: true,
        state: "ACTIVE",
        enrolled: true,
        card: true,
        transfer: true,
        payouts: true,
        bankReady: true,
        canCollect: true,
      },
    });
    expect(active).toContain("Active");
    expect(active).toContain("Open payout dashboard");

    // Verify all 6 states resolve to distinct view keys
    expect(
      new Set([
        resolvePaymentViewState(BASE_STATUS),
        resolvePaymentViewState({ ...BASE_STATUS, connected: true, state: "VERIFYING" }),
        resolvePaymentViewState({ ...BASE_STATUS, connected: true, state: "ACTION_REQUIRED" }),
        resolvePaymentViewState({ ...BASE_STATUS, connected: true, state: "RESTRICTED" }),
        resolvePaymentViewState({
          ...BASE_STATUS,
          connected: true,
          state: "ACTIVE",
          payouts: false,
          bankReady: false,
        }),
        resolvePaymentViewState({
          ...BASE_STATUS,
          connected: true,
          state: "ACTIVE",
          payouts: true,
          bankReady: true,
        }),
      ]).size,
    ).toBe(6);
  });

  it("shows agreed fee disclosure before start for 0% and positive platform fees", () => {
    expect(formatFeeDisclosure(0)).toContain("0% platform fee");
    expect(formatFeeDisclosure(250)).toContain("2.5% platform fee");
    expect(formatFeeDisclosure(undefined)).toContain("Bachs payment processing fees");
  });

  it("blocks non-NGN businesses with owner guidance and disables starting collection", () => {
    const html = renderSetup({ currency: "USD" });
    expect(html).toContain("available for NGN businesses only");
    expect(html).toContain("USD profile and records remain unchanged");
    expect(html).toContain('disabled=""');
  });

  it("offers a skip action in onboarding mode", () => {
    const html = renderSetup({
      variant: "onboarding",
      onSkip: () => undefined,
    });
    expect(html).toContain("Skip for now");
    expect(html).toContain("Set up online payments");
  });

  it("offers another tap when returning via the expired refresh URL", () => {
    const html = renderSetup({
      status: { ...BASE_STATUS, connected: true, state: "ACTION_REQUIRED" },
      returnedWith: "refresh",
    });
    expect(html).toContain("Your verification link expired");
    expect(html).toContain("Get a new verification link");
  });

  it("uses 375px phone-first single-column layout and keyboard-accessible labeled controls", () => {
    const html = renderSetup();
    // Single-column grid first, full-width primary action on 375px viewports
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("w-full sm:w-auto");
    // Explicit label/input associations for keyboard & screen-reader operation
    expect(html).toContain('for="payment-display-name"');
    expect(html).toContain('id="payment-display-name"');
    expect(html).toContain('for="payment-first-name"');
    expect(html).toContain('for="payment-last-name"');
    expect(html).toContain('for="payment-email"');
    expect(html).toContain('type="submit"');
  });

  it("blocks double taps with the single-flight guard", async () => {
    const guard = createSingleFlightGuard();
    let release!: () => void;
    const task = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("ok");
        }),
    );

    const first = guard.run(task);
    const second = guard.run(task);

    expect(guard.isActive()).toBe(true);
    expect(await second).toBeNull();
    expect(task).toHaveBeenCalledTimes(1);

    release();
    expect(await first).toBe("ok");
    expect(guard.isActive()).toBe(false);
  });

  it("prioritizes chat linking when next is a /link path", () => {
    expect(isChatLinkPath("/link?t=abc123")).toBe(true);
    expect(isChatLinkPath("/link")).toBe(true);
    expect(isChatLinkPath("/dashboard")).toBe(false);
    expect(isChatLinkPath("/settings")).toBe(false);
  });
});
