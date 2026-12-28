/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { Prisma, type CheckoutAttempt } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/backend/services/receipt", () => ({
  receiptService: {
    createInTransaction: vi.fn(),
  },
}));

import {
  PAYMENT_EFFECT_KIND,
  PAYMENT_EFFECT_ROLE,
  paymentEffectKey,
} from "@/backend/services/payments/collect";
import { receiptService } from "@/backend/services/receipt";
import { applyBooking } from "./payment";

const mockedReceipt = receiptService as any;

const ATTEMPT: CheckoutAttempt = {
  id: "att_bkg_1",
  merchantId: "merch_1",
  accountId: "acct_bachs_1",
  environment: "sandbox",
  kind: "booking",
  targetId: "bkg_1",
  publicId: "bkg_pub_1",
  requestKey: "req_1",
  digest: "digest_1",
  gross: new Prisma.Decimal("15000.00"),
  fee: new Prisma.Decimal("225.00"),
  currency: "NGN",
  state: "OPEN",
  checkoutId: "chk_1",
  holdUntil: new Date(Date.now() + 10 * 60 * 1000),
  expiresAt: new Date(Date.now() + 20 * 60 * 1000),
  openKey: "merch_1:booking:bkg_1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

const BOOKING = {
  id: "bkg_1",
  publicId: "bkg_pub_1",
  status: "PENDING",
  businessId: "biz_1",
  serviceId: "svc_1",
  customerId: "cus_1",
  units: 3,
  amount: new Prisma.Decimal("15000.00"),
  holdExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
  startTime: new Date("2026-05-01T10:00:00.000Z"),
  endTime: new Date("2026-05-04T10:00:00.000Z"),
  clientName: "Jane Doe",
  clientEmail: "jane@example.com",
  clientPhone: "08035550142",
  service: {
    id: "svc_1",
    name: "Lekki 2-bed 4B",
    slug: "lekki-2-bed-4b",
    duration: 60,
    price: new Prisma.Decimal("5000.00"),
    bookingMode: "NIGHTLY",
  },
  business: {
    id: "biz_1",
    currency: "NGN",
  },
};

let tx: any;

beforeEach(() => {
  vi.clearAllMocks();
  tx = {
    merchantAccount: {
      findUnique: vi.fn().mockResolvedValue({
        id: "merch_1",
        businessId: "biz_1",
      }),
    },
    booking: {
      findUnique: vi.fn().mockResolvedValue(BOOKING),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({ ...BOOKING, status: "CONFIRMED" }),
    },
    payment: {
      create: vi.fn().mockImplementation(async ({ data }: any) => ({
        id: "pay_bkg_1",
        ...data,
      })),
    },
    paymentEffect: {
      createMany: vi.fn().mockResolvedValue({ count: 4 }),
    },
  };
  mockedReceipt.createInTransaction.mockResolvedValue({
    id: "rcp_bkg_1",
    publicId: "rcp_pub_1",
  });
});

describe("applyBooking", () => {
  it("confirms a PENDING booking, records BACHS payment, creates one receipt in tx, and queues effects", async () => {
    const result = await applyBooking(tx, ATTEMPT, "bachs:sandbox:chg_1");

    expect(result).toBe("PAID");
    expect(tx.booking.update).toHaveBeenCalledWith({
      where: { id: "bkg_1" },
      data: { status: "CONFIRMED" },
    });
    expect(tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: "biz_1",
        bookingId: "bkg_1",
        customerId: "cus_1",
        amount: new Prisma.Decimal("15000.00"),
        method: "BACHS",
        reference: "bachs:sandbox:chg_1",
        clientName: "Jane Doe",
        clientEmail: "jane@example.com",
        clientPhone: "08035550142",
      }),
    });
    expect(mockedReceipt.createInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        businessId: "biz_1",
        customerId: "cus_1",
        paymentId: "pay_bkg_1",
        paymentMethod: "BACHS",
        currency: "NGN",
        total: 15000,
        amountPaid: 15000,
        lines: [
          expect.objectContaining({
            serviceId: "svc_1",
            description: "Lekki 2-bed 4B",
            quantity: 3,
            unitPrice: 5000,
            total: 15000,
          }),
        ],
      }),
    );

    const queued = tx.paymentEffect.createMany.mock.calls[0][0].data;
    expect(queued).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_bkg_1",
            PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
            PAYMENT_EFFECT_ROLE.SYSTEM,
          ),
          kind: PAYMENT_EFFECT_KIND.FINALIZE_RECEIPT,
          resourceId: "rcp_bkg_1",
          state: "PENDING",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_bkg_1",
            PAYMENT_EFFECT_KIND.BOOKING_CALENDAR,
            PAYMENT_EFFECT_ROLE.OWNER,
          ),
          kind: PAYMENT_EFFECT_KIND.BOOKING_CALENDAR,
          resourceId: "bkg_1",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_bkg_1",
            PAYMENT_EFFECT_KIND.BOOKING_CONFIRMED_EMAIL,
            PAYMENT_EFFECT_ROLE.CUSTOMER,
          ),
          kind: PAYMENT_EFFECT_KIND.BOOKING_CONFIRMED_EMAIL,
          resourceId: "pay_bkg_1",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_bkg_1",
            PAYMENT_EFFECT_KIND.BOOKING_OWNER_ALERT,
            PAYMENT_EFFECT_ROLE.OWNER,
          ),
          kind: PAYMENT_EFFECT_KIND.BOOKING_OWNER_ALERT,
          resourceId: "pay_bkg_1",
        }),
      ]),
    );
  });

  it("checks blockingBookingsWhere with excludeId and original time range when hold expired, and cancels on conflict", async () => {
    tx.booking.findUnique.mockResolvedValue({
      ...BOOKING,
      holdExpiresAt: new Date(Date.now() - 60_000),
    });
    tx.booking.findFirst.mockResolvedValue({ id: "bkg_other" });

    const result = await applyBooking(tx, ATTEMPT, "bachs:sandbox:chg_late");

    expect(result).toBe("PAID");
    expect(tx.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { not: "bkg_1" },
          startTime: { lt: BOOKING.endTime },
          endTime: { gt: BOOKING.startTime },
        }),
      }),
    );
    expect(tx.booking.update).toHaveBeenCalledWith({
      where: { id: "bkg_1" },
      data: { status: "CANCELLED" },
    });
    expect(tx.payment.create).toHaveBeenCalledTimes(1);
    expect(mockedReceipt.createInTransaction).not.toHaveBeenCalled();

    const queued = tx.paymentEffect.createMany.mock.calls[0][0].data;
    expect(queued).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_bkg_1",
            PAYMENT_EFFECT_KIND.BOOKING_CONFLICT_REFUND_ALERT,
            PAYMENT_EFFECT_ROLE.OWNER,
          ),
          resourceId: "pay_bkg_1",
        }),
        expect.objectContaining({
          key: paymentEffectKey(
            "pay_bkg_1",
            PAYMENT_EFFECT_KIND.BOOKING_CONFLICT_REFUND_ALERT,
            PAYMENT_EFFECT_ROLE.CUSTOMER,
          ),
          resourceId: "pay_bkg_1",
        }),
      ]),
    );
  });

  it.each(["CANCELLED", "CONFIRMED", "COMPLETED"])(
    "never reconfirms a %s booking; persists payment and flags REVIEW",
    async (status) => {
      tx.booking.findUnique.mockResolvedValue({ ...BOOKING, status });

      const result = await applyBooking(tx, ATTEMPT, "bachs:sandbox:chg_dup");

      expect(result).toBe("REVIEW");
      expect(tx.booking.update).not.toHaveBeenCalled();
      expect(tx.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          bookingId: "bkg_1",
          method: "BACHS",
          reference: "bachs:sandbox:chg_dup",
        }),
      });
      expect(mockedReceipt.createInTransaction).not.toHaveBeenCalled();
      expect(tx.paymentEffect.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            key: paymentEffectKey(
              "pay_bkg_1",
              PAYMENT_EFFECT_KIND.PAYMENT_REVIEW_ALERT,
              PAYMENT_EFFECT_ROLE.OPS,
            ),
            resourceId: "pay_bkg_1",
          }),
        ],
        skipDuplicates: true,
      });
    },
  );

  it("propagates errors if receipt creation fails so the caller transaction rolls back", async () => {
    mockedReceipt.createInTransaction.mockRejectedValueOnce(
      new Error("receipt write failed"),
    );

    await expect(
      applyBooking(tx, ATTEMPT, "bachs:sandbox:chg_err"),
    ).rejects.toThrow("receipt write failed");
    expect(tx.paymentEffect.createMany).not.toHaveBeenCalled();
  });
});
