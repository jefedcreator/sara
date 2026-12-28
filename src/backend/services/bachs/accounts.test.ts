import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MerchantAccount } from "@prisma/client";
import { ConflictException } from "@/utils/exceptions";
import type { SetupInput } from "@/backend/validators/payment-setup.validator";
import { canCollect } from "@/backend/services/payments/readiness";

const store = new Map<string, MerchantAccount>();
let idCounter = 0;

function makeRow(
  overrides: Partial<MerchantAccount> & {
    businessId: string;
    environment: string;
  },
): MerchantAccount {
  const now = new Date();
  idCounter += 1;
  return {
    id: overrides.id ?? `merch_${idCounter}`,
    businessId: overrides.businessId,
    environment: overrides.environment,
    accountId: overrides.accountId ?? null,
    setupDigest: overrides.setupDigest ?? null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    enrolled: overrides.enrolled ?? false,
    card: overrides.card ?? false,
    transfer: overrides.transfer ?? false,
    payouts: overrides.payouts ?? false,
    bankReady: overrides.bankReady ?? false,
    state: overrides.state ?? "NEW",
    checkedAt: overrides.checkedAt ?? null,
    revision: overrides.revision ?? 0,
  };
}

let beforeUpdateManyHook: (() => void) | null = null;

vi.mock("@/server/db", () => ({
  db: {
    merchantAccount: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: {
            id?: string;
            businessId_environment?: {
              businessId: string;
              environment: string;
            };
          };
        }) => {
          if (where.id) {
            return store.get(where.id) ?? null;
          }
          if (where.businessId_environment) {
            for (const row of store.values()) {
              if (
                row.businessId === where.businessId_environment.businessId &&
                row.environment === where.businessId_environment.environment
              ) {
                return row;
              }
            }
          }
          return null;
        },
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
        }: {
          where: {
            businessId_environment: {
              businessId: string;
              environment: string;
            };
          };
          create: {
            businessId: string;
            environment: string;
            setupDigest?: string | null;
            state?: string;
          };
          update: Record<string, unknown>;
        }) => {
          for (const row of store.values()) {
            if (
              row.businessId === where.businessId_environment.businessId &&
              row.environment === where.businessId_environment.environment
            ) {
              return row;
            }
          }
          const created = makeRow({
            businessId: create.businessId,
            environment: create.environment,
            setupDigest: create.setupDigest ?? null,
            state: create.state ?? "NEW",
          });
          store.set(created.id, created);
          return created;
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: {
            id: string;
            revision?: number;
            accountId?: string | null;
            setupDigest?: string | null;
          };
          data: Partial<MerchantAccount>;
        }) => {
          beforeUpdateManyHook?.();
          const existing = store.get(where.id);
          if (!existing) return { count: 0 };
          if (
            where.revision !== undefined &&
            existing.revision !== where.revision
          ) {
            return { count: 0 };
          }
          if (
            where.accountId !== undefined &&
            existing.accountId !== where.accountId
          ) {
            return { count: 0 };
          }
          if (
            where.setupDigest !== undefined &&
            existing.setupDigest !== where.setupDigest
          ) {
            return { count: 0 };
          }
          const updated: MerchantAccount = {
            ...existing,
            ...data,
            updatedAt: new Date(),
          };
          store.set(where.id, updated);
          return { count: 1 };
        },
      ),
    },
  },
}));

import { accountLink, openAccount, refreshAccount } from "./accounts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const sampleInput: SetupInput = {
  action: "start",
  entity: "company",
  displayName: "Ada Beauty Studio",
  firstName: "Ada",
  lastName: "Okafor",
  email: "ada@example.com",
};

describe("Bachs connected accounts", () => {
  const originalEnv = { ...process.env };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    store.clear();
    idCounter = 0;
    beforeUpdateManyHook = null;
    process.env.BACHS_ENV = "sandbox";
    process.env.BACHS_CHECKOUT_MODE = "pilot";
    process.env.BACHS_API_KEY = "sk_sandbox_test_key_123";
    process.env.BACHS_WEBHOOK_SECRET = "whsec_test_123";
    process.env.BACHS_PLATFORM_FEE_BPS = "150";
    delete process.env.BACHS_PLATFORM_ACCOUNT_ID;

    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const key of [
      "BACHS_ENV",
      "BACHS_CHECKOUT_MODE",
      "BACHS_API_KEY",
      "BACHS_WEBHOOK_SECRET",
      "BACHS_PLATFORM_FEE_BPS",
      "BACHS_PLATFORM_ACCOUNT_ID",
    ]) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  describe("openAccount", () => {
    it("upserts a merchant row before POST /v1/accounts, sends exact payload and idempotency key, and binds accountId", async () => {
      let rowExistedBeforeFetch = false;

      fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
        rowExistedBeforeFetch = store.size === 1;
        const merchant = [...store.values()][0]!;
        expect(url).toBe("https://sandbox-api.bachs.io/v1/accounts");
        expect(init.method).toBe("POST");
        const headers = init.headers as Headers;
        expect(headers.get("Idempotency-Key")).toBe(
          `account:sandbox:${merchant.id}`,
        );
        expect(headers.get("X-Account-Id")).toBeNull();
        expect(JSON.parse(String(init.body))).toEqual({
          contact_email: "ada@example.com",
          display_name: "Ada Beauty Studio",
          country: "NG",
          first_name: "Ada",
          last_name: "Okafor",
          entity_type: "company",
          capabilities: {
            ngn_card_payments: { requested: true },
            ngn_bank_transfer_payments: { requested: true },
          },
          responsibilities: {
            losses: { collector: "bachs" },
            fees: { collector: "bachs" },
          },
          dashboard: "express",
        });

        return jsonResponse({
          id: "acct_sandbox_001",
          livemode: false,
          status: "new",
        });
      });

      const result = await openAccount("biz_1", sampleInput);

      expect(rowExistedBeforeFetch).toBe(true);
      expect(result.accountId).toBe("acct_sandbox_001");
      expect(result.environment).toBe("sandbox");
      expect(result.setupDigest).toBeTruthy();
      expect(result.revision).toBe(1);
    });

    it("returns an already-bound account on repeated setup without calling Bachs again", async () => {
      const bound = makeRow({
        id: "merch_bound",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_existing_1",
        setupDigest: "some-digest",
        state: "ACTIVE",
      });
      store.set(bound.id, bound);

      const result = await openAccount("biz_1", {
        ...sampleInput,
        displayName: "Different Name",
      });

      expect(result.id).toBe("merch_bound");
      expect(result.accountId).toBe("acct_existing_1");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("allows an identical retry after an interrupted setup and refuses a changed retry until resolved", async () => {
      fetchMock.mockRejectedValueOnce(new TypeError("network down"));
      await expect(openAccount("biz_1", sampleInput)).rejects.toThrow();

      expect(store.size).toBe(1);
      const pending = [...store.values()][0]!;
      expect(pending.accountId).toBeNull();
      expect(pending.setupDigest).toBeTruthy();

      // Changed retry must be refused without hitting Bachs
      await expect(
        openAccount("biz_1", { ...sampleInput, email: "other@example.com" }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Identical retry reuses the same idempotency key and binds the account
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          id: "acct_sandbox_retry_ok",
          livemode: false,
          status: "verifying",
        }),
      );
      const retried = await openAccount("biz_1", sampleInput);
      expect(retried.id).toBe(pending.id);
      expect(retried.accountId).toBe("acct_sandbox_retry_ok");
      const retryHeaders = fetchMock.mock.calls[1]![1].headers as Headers;
      expect(retryHeaders.get("Idempotency-Key")).toBe(
        `account:sandbox:${pending.id}`,
      );
    });
  });

  describe("refreshAccount", () => {
    it("reads account without requirements.values, follows payout destination pagination, and persists normalized readiness", async () => {
      const row = makeRow({
        id: "merch_1",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_123",
        enrolled: true,
        state: "NEW",
        revision: 2,
      });
      store.set(row.id, row);

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            id: "acct_123",
            livemode: false,
            status: "active",
            payouts_enabled: true,
            capabilities: {
              ngn_card_payments: { status: "active" },
              ngn_bank_transfer_payments: "pending",
              usd_card_payments: "active",
            },
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            data: [
              {
                id: "pd_1",
                type: "bank_account",
                currency: "NGN",
                status: "pending",
                is_default: true,
              },
            ],
            has_more: true,
            next_cursor: "cur_page_2",
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            data: [
              {
                id: "pd_2",
                type: "bank_account",
                currency: "NGN",
                status: "approved",
                is_default: true,
              },
            ],
            has_more: false,
          }),
        );

      const refreshed = await refreshAccount("merch_1");

      expect(fetchMock).toHaveBeenCalledTimes(3);
      const accountUrl = String(fetchMock.mock.calls[0]![0]);
      expect(accountUrl).toBe(
        "https://sandbox-api.bachs.io/v1/accounts/acct_123",
      );
      expect(accountUrl).not.toContain("requirements.values");

      const pd1Url = String(fetchMock.mock.calls[1]![0]);
      const pd1Headers = fetchMock.mock.calls[1]![1].headers as Headers;
      expect(pd1Url).toBe(
        "https://sandbox-api.bachs.io/v1/payout-destinations",
      );
      expect(pd1Headers.get("X-Account-Id")).toBe("acct_123");

      const pd2Url = String(fetchMock.mock.calls[2]![0]);
      expect(pd2Url).toBe(
        "https://sandbox-api.bachs.io/v1/payout-destinations?cursor=cur_page_2",
      );

      expect(refreshed.state).toBe("ACTIVE");
      expect(refreshed.card).toBe(true);
      expect(refreshed.transfer).toBe(false);
      expect(refreshed.payouts).toBe(true);
      expect(refreshed.bankReady).toBe(true);
      expect(refreshed.revision).toBe(3);
      expect(refreshed.checkedAt).toBeInstanceOf(Date);
      expect(canCollect(refreshed, "pilot")).toBe(true);
    });

    it("persists regressed capabilities and stops collection", async () => {
      const row = makeRow({
        id: "merch_regress",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_regress",
        enrolled: true,
        state: "ACTIVE",
        card: true,
        transfer: true,
        payouts: true,
        bankReady: true,
        revision: 4,
      });
      store.set(row.id, row);

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            id: "acct_regress",
            livemode: false,
            status: "restricted",
            payouts_enabled: false,
            capabilities: {
              ngn_card_payments: "inactive",
              ngn_bank_transfer_payments: "unknown_future_status",
            },
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            data: [
              {
                id: "pd_1",
                type: "bank_account",
                currency: "NGN",
                status: "approved",
                is_default: false,
              },
            ],
            has_more: false,
          }),
        );

      const refreshed = await refreshAccount("merch_regress");
      expect(refreshed.state).toBe("RESTRICTED");
      expect(refreshed.card).toBe(false);
      expect(refreshed.transfer).toBe(false);
      expect(refreshed.payouts).toBe(false);
      expect(refreshed.bankReady).toBe(false);
      expect(refreshed.revision).toBe(5);
      expect(canCollect(refreshed, "all")).toBe(false);
    });

    it("fails closed on explicit payouts_enabled: false or charges_enabled: false even when capabilities report active", async () => {
      const row = makeRow({
        id: "merch_explicit_false",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_explicit_false",
        enrolled: true,
        state: "ACTIVE",
        card: true,
        transfer: true,
        payouts: true,
        bankReady: true,
        revision: 1,
      });
      store.set(row.id, row);

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            id: "acct_explicit_false",
            livemode: false,
            status: "active",
            payouts_enabled: false,
            charges_enabled: false,
            capabilities: {
              ngn_card_payments: "active",
              ngn_bank_transfer_payments: "active",
              payouts: "active",
              ngn_payouts: "active",
            },
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            data: [
              {
                id: "pd_1",
                type: "bank_account",
                currency: "NGN",
                status: "approved",
                is_default: true,
              },
            ],
            has_more: false,
          }),
        );

      const refreshed = await refreshAccount("merch_explicit_false");
      expect(refreshed.payouts).toBe(false);
      expect(refreshed.card).toBe(false);
      expect(refreshed.transfer).toBe(false);
      expect(refreshed.bankReady).toBe(true);
      expect(canCollect(refreshed, "all")).toBe(false);
    });

    it("accepts a populated platform_id when parent_account_id is null, and rejects when both are null", async () => {
      const row = makeRow({
        id: "merch_parent_null",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_parent_null",
        state: "NEW",
        revision: 1,
      });
      store.set(row.id, row);

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            id: "acct_parent_null",
            platform_id: "plat_123",
            parent_account_id: null,
            livemode: false,
            status: "active",
            payouts_enabled: true,
            capabilities: {
              ngn_card_payments: "active",
            },
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ data: [], has_more: false }));

      const ok = await refreshAccount("merch_parent_null");
      expect(ok.state).toBe("ACTIVE");
      expect(ok.card).toBe(true);
      expect(ok.revision).toBe(2);

      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          id: "acct_parent_null",
          platform_id: null,
          parent_account_id: null,
          livemode: false,
          status: "active",
        }),
      );

      await expect(refreshAccount("merch_parent_null")).rejects.toThrow();
      expect(store.get("merch_parent_null")?.revision).toBe(2);
    });

    it("fails closed when provider returns another merchant account ID", async () => {
      const row = makeRow({
        id: "merch_other",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_expected",
        state: "NEW",
        revision: 1,
      });
      store.set(row.id, row);

      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          id: "acct_someone_else",
          livemode: false,
          status: "active",
          payouts_enabled: true,
        }),
      );

      await expect(refreshAccount("merch_other")).rejects.toThrow();
      expect(store.get("merch_other")?.revision).toBe(1);
      expect(store.get("merch_other")?.state).toBe("NEW");
    });

    it("fails closed when platform parent or environment mismatches", async () => {
      process.env.BACHS_PLATFORM_ACCOUNT_ID = "plat_sara_1";
      const row = makeRow({
        id: "merch_plat",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_plat",
        revision: 1,
      });
      store.set(row.id, row);

      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          id: "acct_plat",
          platform_id: "plat_other_999",
          livemode: false,
          status: "active",
        }),
      );

      await expect(refreshAccount("merch_plat")).rejects.toThrow();
      expect(store.get("merch_plat")?.revision).toBe(1);

      // Mismatched DB environment vs configured BACHS_ENV
      const liveRow = makeRow({
        id: "merch_live_in_sandbox",
        businessId: "biz_2",
        environment: "live",
        accountId: "acct_live_1",
      });
      store.set(liveRow.id, liveRow);

      await expect(refreshAccount("merch_live_in_sandbox")).rejects.toThrow();
    });

    it("re-reads the latest row on revision compare-and-swap conflict", async () => {
      const row = makeRow({
        id: "merch_cas",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_cas",
        state: "NEW",
        revision: 2,
      });
      store.set(row.id, row);

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            id: "acct_cas",
            livemode: false,
            status: "verifying",
            payouts_enabled: false,
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ data: [], has_more: false }));

      beforeUpdateManyHook = () => {
        const current = store.get("merch_cas")!;
        store.set("merch_cas", {
          ...current,
          state: "ACTIVE",
          card: true,
          payouts: true,
          bankReady: true,
          revision: 3,
        });
      };

      const result = await refreshAccount("merch_cas");
      expect(result.revision).toBe(3);
      expect(result.state).toBe("ACTIVE");
    });

    it("fails closed when the provider refresh request fails", async () => {
      const row = makeRow({
        id: "merch_fail",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_fail",
        state: "ACTIVE",
        card: true,
        payouts: true,
        bankReady: true,
        revision: 1,
      });
      store.set(row.id, row);

      fetchMock.mockResolvedValueOnce(jsonResponse({ error: "down" }, 503));

      await expect(refreshAccount("merch_fail")).rejects.toThrow();
      expect(store.get("merch_fail")?.revision).toBe(1);
    });
  });

  describe("accountLink", () => {
    it("creates fresh onboarding, update, and dashboard links on https://connect.bachs.io without caching or logging URLs", async () => {
      const row = makeRow({
        id: "merch_link",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_link_1",
      });
      store.set(row.id, row);

      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const futureSec = Math.floor(Date.now() / 1000) + 300;
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            url: "https://connect.bachs.io/onboard/one_time_1",
            expires_at: futureSec,
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            url: "https://connect.bachs.io/onboard/one_time_2",
            expires_at: futureSec,
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            url: "https://connect.bachs.io/express/login_1",
            expires_at: futureSec,
          }),
        );

      const url1 = await accountLink("merch_link", "onboarding");
      const url2 = await accountLink("merch_link", "update");
      const url3 = await accountLink("merch_link", "dashboard");

      expect(url1).toBe("https://connect.bachs.io/onboard/one_time_1");
      expect(url2).toBe("https://connect.bachs.io/onboard/one_time_2");
      expect(url3).toBe("https://connect.bachs.io/express/login_1");

      // Distinct fresh idempotency keys per tap
      const key1 = (
        fetchMock.mock.calls[0]![1].headers as Headers
      ).get("Idempotency-Key");
      const key2 = (
        fetchMock.mock.calls[1]![1].headers as Headers
      ).get("Idempotency-Key");
      const key3 = (
        fetchMock.mock.calls[2]![1].headers as Headers
      ).get("Idempotency-Key");
      expect(key1).toBeTruthy();
      expect(key2).toBeTruthy();
      expect(key3).toBeTruthy();
      expect(new Set([key1, key2, key3]).size).toBe(3);

      // Endpoints & payloads
      expect(fetchMock.mock.calls[0]![0]).toBe(
        "https://sandbox-api.bachs.io/v1/accounts/acct_link_1/account-links",
      );
      const body1 = JSON.parse(String(fetchMock.mock.calls[0]![1].body));
      expect(body1.type).toBe("account_onboarding");
      expect(body1.return_url).toMatch(/\/settings\?payments=return$/);
      expect(body1.refresh_url).toMatch(/\/settings\?payments=refresh$/);

      const body2 = JSON.parse(String(fetchMock.mock.calls[1]![1].body));
      expect(body2.type).toBe("account_update");

      expect(fetchMock.mock.calls[2]![0]).toBe(
        "https://sandbox-api.bachs.io/v1/accounts/acct_link_1/login_links",
      );

      // URL never logged
      const allLogs = [
        ...logSpy.mock.calls,
        ...infoSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
      ]
        .flat()
        .map(String)
        .join(" ");
      expect(allLogs).not.toContain("connect.bachs.io");
    });

    it("rejects non-connect origins, already-expired one-time links, and mismatched environments", async () => {
      const row = makeRow({
        id: "merch_bad_link",
        businessId: "biz_1",
        environment: "sandbox",
        accountId: "acct_link_2",
      });
      store.set(row.id, row);

      // Wrong origin
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          url: "https://evil.connect.bachs.io/onboard/tok",
        }),
      );
      await expect(accountLink("merch_bad_link", "onboarding")).rejects.toThrow();

      // Already expired one-time link
      const pastSec = Math.floor(Date.now() / 1000) - 60;
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          url: "https://connect.bachs.io/onboard/expired_tok",
          expires_at: pastSec,
        }),
      );
      await expect(accountLink("merch_bad_link", "onboarding")).rejects.toThrow();

      // Mismatched environment
      const liveRow = makeRow({
        id: "merch_live_link",
        businessId: "biz_2",
        environment: "live",
        accountId: "acct_live_2",
      });
      store.set(liveRow.id, liveRow);
      await expect(accountLink("merch_live_link", "dashboard")).rejects.toThrow();
    });
  });
});
