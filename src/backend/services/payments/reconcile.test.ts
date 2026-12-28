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
          reason: null,
          updatedAt: { lte: new Date(NOW.getTime() - 10 * 60 * 1000) },
        },
      }),
    );
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "evt_matched", state: "DONE", reason: null },
      data: { reason: "reconciled" },
    });
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "evt_unpaid", state: "DONE", reason: null },
      data: { reason: "reconciled" },
    });
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "evt_unmatched", state: "DONE", reason: null },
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

  it("skips unmatched checkout.completed when its checkout attempt is already PAID and marks it reconciled", async () => {
    mockedDb.paymentEvent.findMany.mockResolvedValueOnce([
      {
        id: "evt_already_paid",
        environment: "sandbox",
        eventId: "bachs_chk_paid",
        accountId: "acct_1",
        eventType: "checkout.completed",
        state: "DONE",
        reason: null,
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
      environment: "sandbox",
    });

    const flagged = await reconcile(NOW);

    expect(flagged).toBe(0);
    expect(mockedDb.paymentEvent.updateMany).toHaveBeenCalledWith({
      where: { id: "evt_already_paid", state: "DONE", reason: null },
      data: { reason: "reconciled" },
    });
  });

  it("falls back to looking up the attempt by reference when checkoutId is null", async () => {
    mockedDb.paymentEvent.findMany.mockResolvedValueOnce([
      {
        id: "evt_ref_fallback",
        environment: "sandbox",
        eventId: "bachs_chk_ref_only",
        accountId: "acct_1",
        eventType: "checkout.completed",
        state: "DONE",
        reason: null,
        facts: {
          kind: "checkout.completed",
          checkoutId: null,
          chargeId: null,
          reference: "att_ref_only",
          status: "COMPLETED",
          paymentStatus: "PAID",
          currency: "NGN",
          amount: "9000.00",
          occurredAt: null,
        },
      },
    ]);
    mockedDb.checkoutAttempt.findUnique.mockResolvedValueOnce({
      id: "att_ref_only",
      state: "OPEN",
      environment: "sandbox",
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const flagged = await reconcile(NOW);
    errorSpy.mockRestore();

    expect(flagged).toBe(1);
    expect(mockedDb.checkoutAttempt.findUnique).toHaveBeenCalledWith({
      where: { id: "att_ref_only" },
      select: { id: true, state: true, environment: true },
    });
    expect(mockedDb.checkoutAttempt.updateMany).toHaveBeenCalledWith({
      where: {
        id: "att_ref_only",
        state: { notIn: ["PAID", "REVIEW"] },
      },
      data: { state: "REVIEW" },
    });
  });

  it("does not starve newer unmatched checkout.completed events when more than limit matched DONE events precede them", async () => {
    type StoredEvent = {
      id: string;
      environment: string;
      eventId: string;
      accountId: string;
      eventType: string;
      state: string;
      reason: string | null;
      facts: Record<string, unknown>;
    };

    const store: StoredEvent[] = [
      {
        id: "evt_ok_1",
        environment: "sandbox",
        eventId: "b_ok_1",
        accountId: "acct_1",
        eventType: "checkout.completed",
        state: "DONE",
        reason: null,
        facts: {
          kind: "checkout.completed",
          checkoutId: "chk_ok_1",
          chargeId: "chg_ok_1",
          reference: "att_ok_1",
          status: "COMPLETED",
          paymentStatus: "PAID",
          currency: "NGN",
          amount: "1000.00",
          occurredAt: null,
        },
      },
      {
        id: "evt_ok_2",
        environment: "sandbox",
        eventId: "b_ok_2",
        accountId: "acct_1",
        eventType: "checkout.completed",
        state: "DONE",
        reason: null,
        facts: {
          kind: "checkout.completed",
          checkoutId: "chk_ok_2",
          chargeId: "chg_ok_2",
          reference: "att_ok_2",
          status: "COMPLETED",
          paymentStatus: "PAID",
          currency: "NGN",
          amount: "1000.00",
          occurredAt: null,
        },
      },
      {
        id: "evt_ok_3",
        environment: "sandbox",
        eventId: "b_ok_3",
        accountId: "acct_1",
        eventType: "checkout.completed",
        state: "DONE",
        reason: null,
        facts: {
          kind: "checkout.completed",
          checkoutId: "chk_ok_3",
          chargeId: "chg_ok_3",
          reference: "att_ok_3",
          status: "COMPLETED",
          paymentStatus: "PAID",
          currency: "NGN",
          amount: "1000.00",
          occurredAt: null,
        },
      },
      {
        id: "evt_stranded_4",
        environment: "sandbox",
        eventId: "b_stranded_4",
        accountId: "acct_1",
        eventType: "checkout.completed",
        state: "DONE",
        reason: null,
        facts: {
          kind: "checkout.completed",
          checkoutId: "chk_stranded_4",
          chargeId: null,
          reference: "att_stranded_4",
          status: "COMPLETED",
          paymentStatus: "PAID",
          currency: "NGN",
          amount: "5000.00",
          occurredAt: null,
        },
      },
    ];

    mockedDb.paymentEvent.findMany.mockImplementation(
      async (args: { where?: { state?: string; reason?: null }; take?: number }) =>
        store
          .filter(
            (e) =>
              e.state === args.where?.state &&
              e.reason === (args.where?.reason ?? null),
          )
          .slice(0, args.take ?? 50),
    );
    mockedDb.paymentEvent.updateMany.mockImplementation(
      async (args: {
        where: { id: string; state?: string; reason?: null };
        data: { state?: string; reason?: string };
      }) => {
        const target = store.find(
          (e) =>
            e.id === args.where.id &&
            e.state === args.where.state &&
            e.reason === args.where.reason,
        );
        if (!target) return { count: 0 };
        if (args.data.state !== undefined) target.state = args.data.state;
        if (args.data.reason !== undefined) target.reason = args.data.reason;
        return { count: 1 };
      },
    );
    mockedDb.payment.findUnique.mockImplementation(
      async (args: { where: { reference: string } }) =>
        args.where.reference.includes("chg_ok_") ? { id: "pay_ok" } : null,
    );
    mockedDb.checkoutAttempt.findUnique.mockResolvedValue({
      id: "att_stranded_4",
      state: "OPEN",
      environment: "sandbox",
    });

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // With limit = 2, run 1 drains evt_ok_1 and evt_ok_2; run 2 reaches evt_ok_3 and evt_stranded_4.
    const firstBatchFlagged = await reconcile(NOW, { limit: 2 });
    const secondBatchFlagged = await reconcile(NOW, { limit: 2 });
    const thirdBatchFlagged = await reconcile(NOW, { limit: 2 });
    errorSpy.mockRestore();

    expect(firstBatchFlagged).toBe(0);
    expect(secondBatchFlagged).toBe(1);
    expect(thirdBatchFlagged).toBe(0);
    expect(store.slice(0, 3).every((e) => e.reason === "reconciled")).toBe(true);
    expect(store[3]).toMatchObject({
      id: "evt_stranded_4",
      state: "REVIEW",
      reason: "unmatched_checkout_completed",
    });
  });
});
