import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockedDb } = vi.hoisted(() => ({
  mockedDb: {
    checkoutAttempt: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    paymentEvent: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    payment: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    paymentEffect: {
      createMany: vi.fn(),
    },
  },
}));

vi.mock("@/server/db", () => ({ db: mockedDb }));

import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import { DEFAULT_RECONCILE_AGE_MS, reconcile } from "./reconcile";

const NOW = new Date("2026-12-28T12:30:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mockedDb.checkoutAttempt.findMany.mockResolvedValue([]);
  mockedDb.checkoutAttempt.findUnique.mockResolvedValue(null);
  mockedDb.checkoutAttempt.updateMany.mockResolvedValue({ count: 1 });
  mockedDb.paymentEvent.findMany.mockResolvedValue([]);
  mockedDb.paymentEvent.updateMany.mockResolvedValue({ count: 1 });
  mockedDb.payment.findUnique.mockResolvedValue(null);
  mockedDb.paymentEffect.createMany.mockResolvedValue({ count: 1 });
});

describe("reconcile", () => {
  it("flags stale CREATING and UNKNOWN attempts older than the 15-minute threshold without creating payments", async () => {
    mockedDb.checkoutAttempt.findMany
      .mockResolvedValueOnce([
        { id: "att_creating", state: "CREATING" },
        { id: "att_unknown", state: "UNKNOWN" },
      ])
      .mockResolvedValueOnce([]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const flagged = await reconcile(NOW);
    errorSpy.mockRestore();

    expect(flagged).toBe(2);
    expect(mockedDb.payment.create).not.toHaveBeenCalled();

    const expectedCutoff = new Date(NOW.getTime() - DEFAULT_RECONCILE_AGE_MS);
    expect(mockedDb.checkoutAttempt.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          state: { in: ["CREATING", "UNKNOWN"] },
          updatedAt: { lte: expectedCutoff },
        },
      }),
    );

    expect(mockedDb.checkoutAttempt.updateMany).toHaveBeenCalledWith({
      where: { id: "att_creating", state: "CREATING" },
      data: { state: "REVIEW" },
    });
    expect(mockedDb.checkoutAttempt.updateMany).toHaveBeenCalledWith({
      where: { id: "att_unknown", state: "UNKNOWN" },
      data: { state: "REVIEW" },
    });
    expect(mockedDb.paymentEffect.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            key: paymentEffectKey(
              "att_creating",
              PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
              PAYMENT_EFFECT_ROLE.OPS,
            ),
            kind: PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
            resourceId: "att_creating",
          }),
        ],
        skipDuplicates: true,
      }),
    );
  });

  it("flags expired OPEN attempts for REVIEW without declaring them PAID", async () => {
    mockedDb.checkoutAttempt.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "att_open_exp", state: "OPEN" }]);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const flagged = await reconcile(NOW);
    errorSpy.mockRestore();

    expect(flagged).toBe(1);
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(mockedDb.checkoutAttempt.updateMany).toHaveBeenCalledWith({
      where: { id: "att_open_exp", state: "OPEN" },
      data: { state: "REVIEW" },
    });
  });

  it("flags unmatched paid checkout.completed evidence after the operational threshold and leaves matched ones alone", async () => {
    const matchedEvent = {
      id: "evt_matched",
      environment: "sandbox",
      eventId: "bachs_chk_matched",
      accountId: "acct_1",
      eventType: "checkout.completed",
      state: "DONE",
      facts: {
        kind: "checkout.completed",
        checkoutId: "chk_matched",
        chargeId: "chg_matched",
        reference: "att_matched",
        status: "COMPLETED",
        paymentStatus: "PAID",
        currency: "NGN",
        amount: "10000.00",
        occurredAt: "2026-12-28T12:00:00Z",
      },
    };
    const unmatchedEvent = {
      id: "evt_unmatched",
      environment: "sandbox",
      eventId: "bachs_chk_unmatched",
      accountId: "acct_1",
      eventType: "checkout.completed",
      state: "DONE",
      facts: {
        kind: "checkout.completed",
        checkoutId: "chk_unmatched",
        chargeId: null,
        reference: "att_unmatched",
        status: "COMPLETED",
        paymentStatus: "PAID",
        currency: "NGN",
        amount: "20000.00",
        occurredAt: "2026-12-28T12:00:00Z",
      },
    };
    const unpaidEvent = {
      id: "evt_unpaid",
      environment: "sandbox",
      eventId: "bachs_chk_unpaid",
      accountId: "acct_1",
      eventType: "checkout.completed",
      state: "DONE",
      facts: {
        kind: "checkout.completed",
        checkoutId: "chk_unpaid",
        chargeId: null,
        reference: "att_unpaid",
        status: "COMPLETED",
        paymentStatus: "UNPAID",
        currency: "NGN",
        amount: "5000.00",
        occurredAt: "2026-12-28T12:00:00Z",
      },
    };

    mockedDb.paymentEvent.findMany.mockResolvedValueOnce([
      matchedEvent,
      unmatchedEvent,
      unpaidEvent,
    ]);
    mockedDb.payment.findUnique.mockResolvedValueOnce({ id: "pay_matched" });
    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce({
      id: "att_unmatched",
      state: "OPEN",
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const flagged = await reconcile(NOW, { maxAgeMs: 10 * 60 * 1000 });
    errorSpy.mockRestore();

    expect(flagged).toBe(1);
    expect(mockedDb.payment.create).not.toHaveBeenCalled();
    expect(mockedDb.paymentEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventType: "checkout.completed",
          state: "DONE",
          updatedAt: { lte: new Date(NOW.getTime() - 10 * 60 * 1000) },
        },
      }),
    );
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledTimes(1);
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "evt_unmatched", state: "DONE" },
      data: {
        state: "REVIEW",
        reason: "unmatched_checkout_completed",
      },
    });
    expect(mockedDb.checkoutAttempt.updateMany).toHaveBeenCalledWith({
      where: {
        id: "att_unmatched",
        state: { notIn: ["PAID", "REVIEW"] },
      },
      data: { state: "REVIEW" },
    });
  });

  it("skips unmatched checkout.completed when its checkout attempt is already PAID", async () => {
    mockedDb.paymentEvent.findMany.mockResolvedValueOnce([
      {
        id: "evt_already_paid",
        environment: "sandbox",
        eventId: "bachs_chk_paid",
        accountId: "acct_1",
        eventType: "checkout.completed",
        state: "DONE",
        facts: {
          kind: "checkout.completed",
          checkoutId: "chk_paid",
          chargeId: null,
          reference: "att_paid",
          status: "COMPLETED",
          paymentStatus: "PAID",
          currency: "NGN",
          amount: "12000.00",
          occurredAt: null,
        },
      },
    ]);
    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce({
      id: "att_paid",
      state: "PAID",
    });

    const flagged = await reconcile(NOW);

    expect(flagged).toBe(0);
    expect(mockedDb.paymentEvent.updateMany).not.toHaveBeenCalled();
  });
});
