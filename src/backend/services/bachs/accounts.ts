import crypto from "node:crypto";
import type { MerchantAccount } from "@prisma/client";
import { z } from "zod";
import type { SetupInput } from "@/backend/validators/payment-setup.validator";
import type { MerchantState } from "@/backend/services/payments/readiness";
import { db } from "@/server/db";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@/utils/exceptions";
import { appBaseUrl } from "@/utils/url";
import { BachsRequestError, bachsRequest } from "./client";
import { type BachsEnvironment, requireBachsApiConfig } from "./config";
import { buildBachsPath, connectUrl } from "./contracts";

export type AccountLinkAction = "onboarding" | "update" | "dashboard";

const SETTINGS_RETURN_PATH = "/settings?payments=return";
const SETTINGS_REFRESH_PATH = "/settings?payments=refresh";
const MAX_PAYOUT_DESTINATION_PAGES = 20;

const capabilityEntrySchema = z.union([
  z.string(),
  z.object({ status: z.string() }).passthrough(),
]);

const accountRequirementsSchema = z
  .object({
    currently_due: z.array(z.string()).optional(),
    past_due: z.array(z.string()).optional(),
    pending_verification: z.array(z.string()).optional(),
    disabled_reason: z.string().nullable().optional(),
  })
  .passthrough();

const bachsAccountResponseSchema = z
  .object({
    id: z.string().trim().min(1),
    livemode: z.boolean().optional(),
    environment: z.string().optional(),
    platform_id: z.string().nullable().optional(),
    parent_account_id: z.string().nullable().optional(),
    status: z.string().optional(),
    state: z.string().optional(),
    payouts_enabled: z.boolean().optional(),
    charges_enabled: z.boolean().optional(),
    capabilities: z.record(z.string(), capabilityEntrySchema).optional(),
    requirements: accountRequirementsSchema.optional(),
  })
  .passthrough();

type BachsAccountResponse = z.output<typeof bachsAccountResponseSchema>;

const payoutDestinationSchema = z
  .object({
    id: z.string().optional(),
    account_id: z.string().optional(),
    type: z.string().optional(),
    currency: z.string().optional(),
    status: z.string().optional(),
    is_default: z.boolean().optional(),
    default: z.boolean().optional(),
    default_for_currency: z.boolean().optional(),
  })
  .passthrough();

const paginationMetaSchema = z
  .object({
    has_more: z.boolean().optional(),
    next_cursor: z.string().nullable().optional(),
    page: z.number().int().positive().optional(),
    total_pages: z.number().int().nonnegative().optional(),
  })
  .passthrough();

const payoutDestinationListSchema = z
  .object({
    data: z.array(payoutDestinationSchema),
    has_more: z.boolean().optional(),
    next_cursor: z.string().nullable().optional(),
    page: z.number().int().positive().optional(),
    total_pages: z.number().int().nonnegative().optional(),
    pagination: paginationMetaSchema.optional(),
    meta: paginationMetaSchema.optional(),
  })
  .passthrough();

const accountLinkResponseSchema = z.object({
  url: connectUrl,
  expires_at: z.union([z.number(), z.string()]).optional(),
});

function computeSetupDigest(input: SetupInput): string {
  const canonical = JSON.stringify({
    displayName: input.displayName.trim(),
    email: input.email.trim().toLowerCase(),
    entity: input.entity,
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function assertAccountIntegrity(
  account: BachsAccountResponse,
  options: {
    expectedEnvironment: BachsEnvironment;
    expectedAccountId?: string;
    method: "GET" | "POST";
  },
): void {
  if (
    options.expectedAccountId !== undefined &&
    account.id !== options.expectedAccountId
  ) {
    throw new BachsRequestError({
      message: "Bachs returned an account ID that does not match this merchant",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "definitive",
      method: options.method,
    });
  }

  if (account.livemode !== undefined) {
    const expectedLivemode = options.expectedEnvironment === "live";
    if (account.livemode !== expectedLivemode) {
      throw new BachsRequestError({
        message: "Bachs account livemode does not match configured environment",
        code: "INVALID_RESPONSE",
        retryable: false,
        outcome: "definitive",
        method: options.method,
      });
    }
  }

  if (account.environment !== undefined) {
    const normalizedEnv = account.environment.trim().toLowerCase();
    const matches =
      options.expectedEnvironment === "live"
        ? normalizedEnv === "live"
        : normalizedEnv === "sandbox" || normalizedEnv === "test";
    if (!matches) {
      throw new BachsRequestError({
        message: "Bachs account environment does not match configured environment",
        code: "INVALID_RESPONSE",
        retryable: false,
        outcome: "definitive",
        method: options.method,
      });
    }
  }

  const configuredPlatformId = process.env.BACHS_PLATFORM_ACCOUNT_ID?.trim();
  const returnedParent = account.platform_id ?? account.parent_account_id;

  if (
    !returnedParent &&
    (account.platform_id === null || account.parent_account_id === null)
  ) {
    throw new BachsRequestError({
      message: "Bachs account is missing its platform parent",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "definitive",
      method: options.method,
    });
  }

  if (configuredPlatformId) {
    if (!returnedParent || returnedParent !== configuredPlatformId) {
      throw new BachsRequestError({
        message: "Bachs account platform parent does not match this platform",
        code: "INVALID_RESPONSE",
        retryable: false,
        outcome: "definitive",
        method: options.method,
      });
    }
  } else if (
    typeof returnedParent === "string" &&
    returnedParent.trim().length === 0
  ) {
    throw new BachsRequestError({
      message: "Bachs account returned an empty platform parent",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "definitive",
      method: options.method,
    });
  }
}

function isCapabilityActive(
  capabilities: BachsAccountResponse["capabilities"],
  name: string,
): boolean {
  const entry = capabilities?.[name];
  if (!entry) return false;
  const raw = typeof entry === "string" ? entry : entry.status;
  return raw.trim().toLowerCase() === "active";
}

function normalizeProviderAccountState(
  account: BachsAccountResponse,
): MerchantState {
  const rawStatus = (account.status ?? account.state)?.trim().toLowerCase();
  const disabledReason = account.requirements?.disabled_reason
    ?.trim()
    .toLowerCase();

  if (
    rawStatus === "closed" ||
    rawStatus === "deleted" ||
    rawStatus === "rejected" ||
    disabledReason?.startsWith("rejected") ||
    disabledReason === "closed"
  ) {
    return "CLOSED";
  }

  if (
    rawStatus === "restricted" ||
    rawStatus === "suspended" ||
    rawStatus === "disabled" ||
    (disabledReason && disabledReason.length > 0)
  ) {
    return "RESTRICTED";
  }

  const currentlyDue = account.requirements?.currently_due ?? [];
  const pastDue = account.requirements?.past_due ?? [];
  if (
    rawStatus === "action_required" ||
    currentlyDue.length > 0 ||
    pastDue.length > 0
  ) {
    return "ACTION_REQUIRED";
  }

  const pendingVerification = account.requirements?.pending_verification ?? [];
  if (
    rawStatus === "verifying" ||
    rawStatus === "pending" ||
    rawStatus === "pending_verification" ||
    rawStatus === "under_review" ||
    pendingVerification.length > 0
  ) {
    return "VERIFYING";
  }

  if (
    rawStatus === "new" ||
    rawStatus === "created" ||
    rawStatus === "onboarding" ||
    rawStatus === "not_started"
  ) {
    return "NEW";
  }

  if (
    rawStatus === "active" ||
    rawStatus === "enabled" ||
    rawStatus === "verified"
  ) {
    return "ACTIVE";
  }

  // Default any unrecognized or omitted status to disabled.
  return "RESTRICTED";
}

function normalizeCapabilities(account: BachsAccountResponse): {
  card: boolean;
  transfer: boolean;
  payouts: boolean;
} {
  const chargesDisabled = account.charges_enabled === false;
  const card =
    !chargesDisabled &&
    isCapabilityActive(account.capabilities, "ngn_card_payments");
  const transfer =
    !chargesDisabled &&
    isCapabilityActive(account.capabilities, "ngn_bank_transfer_payments");
  const payouts =
    account.payouts_enabled === false
      ? false
      : account.payouts_enabled === true ||
        isCapabilityActive(account.capabilities, "payouts") ||
        isCapabilityActive(account.capabilities, "ngn_payouts");

  return { card, transfer, payouts };
}

function isApprovedDefaultNgnBank(
  item: z.output<typeof payoutDestinationSchema>,
  expectedAccountId: string,
): boolean {
  if (item.account_id && item.account_id !== expectedAccountId) {
    return false;
  }

  const type = item.type?.trim().toLowerCase();
  if (
    type !== undefined &&
    type !== "bank_account" &&
    type !== "bank" &&
    type !== "ngn_bank_account"
  ) {
    return false;
  }

  if (item.currency?.trim().toUpperCase() !== "NGN") {
    return false;
  }

  const status = item.status?.trim().toLowerCase();
  if (status !== "approved" && status !== "verified" && status !== "active") {
    return false;
  }

  return (
    item.is_default === true ||
    item.default === true ||
    item.default_for_currency === true
  );
}

async function hasDefaultApprovedNgnBank(accountId: string): Promise<boolean> {
  let query = "";
  const seenQueries = new Set<string>([""]);

  for (let pageIndex = 0; pageIndex < MAX_PAYOUT_DESTINATION_PAGES; pageIndex++) {
    const path = `/v1/payout-destinations${query}`;
    const page = await bachsRequest(path, payoutDestinationListSchema, {
      accountId,
    });

    for (const destination of page.data) {
      if (isApprovedDefaultNgnBank(destination, accountId)) {
        return true;
      }
    }

    const pagination = page.pagination ?? page.meta;
    const nextCursor = page.next_cursor ?? pagination?.next_cursor ?? null;
    const hasMore = page.has_more ?? pagination?.has_more ?? false;
    const currentPage = page.page ?? pagination?.page;
    const totalPages = page.total_pages ?? pagination?.total_pages;

    let nextQuery: string | null = null;
    if (nextCursor && nextCursor.trim().length > 0) {
      nextQuery = `?cursor=${encodeURIComponent(nextCursor.trim())}`;
    } else if (
      currentPage !== undefined &&
      totalPages !== undefined &&
      currentPage < totalPages
    ) {
      nextQuery = `?page=${currentPage + 1}`;
    } else if (hasMore && page.data.length > 0) {
      const lastId = page.data[page.data.length - 1]?.id?.trim();
      if (lastId) {
        nextQuery = `?starting_after=${encodeURIComponent(lastId)}`;
      }
    }

    if (!nextQuery) {
      return false;
    }

    if (seenQueries.has(nextQuery)) {
      throw new BachsRequestError({
        message: "Bachs payout destination pagination repeated a cursor",
        code: "INVALID_RESPONSE",
        retryable: false,
        outcome: "definitive",
        method: "GET",
      });
    }

    seenQueries.add(nextQuery);
    query = nextQuery;
  }

  throw new BachsRequestError({
    message: "Bachs payout destination pagination exceeded safety limit",
    code: "INVALID_RESPONSE",
    retryable: false,
    outcome: "definitive",
    method: "GET",
  });
}

function assertNotExpired(expiresAt: number | string | undefined): void {
  if (expiresAt === undefined) return;
  const expiresAtMs =
    typeof expiresAt === "number"
      ? expiresAt < 1_000_000_000_000
        ? expiresAt * 1000
        : expiresAt
      : Date.parse(expiresAt);

  if (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw new BachsRequestError({
      message: "Bachs connect link is already expired",
      code: "INVALID_RESPONSE",
      retryable: false,
      outcome: "definitive",
      method: "POST",
    });
  }
}

export async function openAccount(
  businessId: string,
  input: SetupInput,
): Promise<MerchantAccount> {
  const config = requireBachsApiConfig();
  const setupDigest = computeSetupDigest(input);

  let merchant = await db.merchantAccount.upsert({
    where: {
      businessId_environment: {
        businessId,
        environment: config.environment,
      },
    },
    create: {
      businessId,
      environment: config.environment,
      setupDigest,
      state: "NEW",
    },
    update: {},
  });

  if (merchant.accountId) {
    return merchant;
  }

  if (merchant.setupDigest === null) {
    await db.merchantAccount.updateMany({
      where: {
        id: merchant.id,
        accountId: null,
        setupDigest: null,
      },
      data: { setupDigest },
    });
    const reloaded = await db.merchantAccount.findUnique({
      where: { id: merchant.id },
    });
    if (!reloaded) {
      throw new NotFoundException("Merchant account not found");
    }
    merchant = reloaded;
    if (merchant.accountId) {
      return merchant;
    }
  }

  if (merchant.setupDigest !== setupDigest) {
    throw new ConflictException(
      "A payment account setup attempt is already pending with different details",
    );
  }

  const body = {
    contact_email: input.email,
    display_name: input.displayName,
    country: "NG",
    first_name: input.firstName,
    last_name: input.lastName,
    entity_type: input.entity,
    capabilities: {
      ngn_card_payments: { requested: true },
      ngn_bank_transfer_payments: { requested: true },
    },
    responsibilities: {
      losses: { collector: "bachs" },
      fees: { collector: "bachs" },
    },
    dashboard: "express",
  };

  const created = await bachsRequest("/v1/accounts", bachsAccountResponseSchema, {
    key: `account:${config.environment}:${merchant.id}`,
    body,
  });

  assertAccountIntegrity(created, {
    expectedEnvironment: config.environment,
    method: "POST",
  });

  const state = normalizeProviderAccountState(created);
  const { card, transfer, payouts } = normalizeCapabilities(created);

  await db.merchantAccount.updateMany({
    where: {
      id: merchant.id,
      revision: merchant.revision,
    },
    data: {
      accountId: created.id,
      state,
      card,
      transfer,
      payouts,
      checkedAt: new Date(),
      revision: merchant.revision + 1,
    },
  });

  const persisted = await db.merchantAccount.findUnique({
    where: { id: merchant.id },
  });
  if (!persisted) {
    throw new NotFoundException("Merchant account not found");
  }
  return persisted;
}

export async function refreshAccount(
  merchantId: string,
): Promise<MerchantAccount> {
  const config = requireBachsApiConfig();
  const merchant = await db.merchantAccount.findUnique({
    where: { id: merchantId },
  });

  if (!merchant) {
    throw new NotFoundException("Merchant account not found");
  }

  if (merchant.environment !== config.environment) {
    throw new ConflictException(
      "Merchant account belongs to a different Bachs environment",
    );
  }

  if (!merchant.accountId) {
    throw new BadRequestException(
      "Merchant account has not been created with Bachs yet",
    );
  }

  const account = await bachsRequest(
    buildBachsPath("/v1/accounts", merchant.accountId),
    bachsAccountResponseSchema,
  );

  assertAccountIntegrity(account, {
    expectedEnvironment: config.environment,
    expectedAccountId: merchant.accountId,
    method: "GET",
  });

  const bankReady = await hasDefaultApprovedNgnBank(merchant.accountId);
  const state = normalizeProviderAccountState(account);
  const { card, transfer, payouts } = normalizeCapabilities(account);

  await db.merchantAccount.updateMany({
    where: {
      id: merchant.id,
      revision: merchant.revision,
    },
    data: {
      state,
      card,
      transfer,
      payouts,
      bankReady,
      checkedAt: new Date(),
      revision: merchant.revision + 1,
    },
  });

  const latest = await db.merchantAccount.findUnique({
    where: { id: merchant.id },
  });
  if (!latest) {
    throw new NotFoundException("Merchant account not found");
  }
  return latest;
}

export async function accountLink(
  merchantId: string,
  action: AccountLinkAction,
): Promise<string> {
  const config = requireBachsApiConfig();
  const merchant = await db.merchantAccount.findUnique({
    where: { id: merchantId },
  });

  if (!merchant) {
    throw new NotFoundException("Merchant account not found");
  }

  if (merchant.environment !== config.environment) {
    throw new ConflictException(
      "Merchant account belongs to a different Bachs environment",
    );
  }

  if (!merchant.accountId) {
    throw new BadRequestException(
      "Merchant account has not been created with Bachs yet",
    );
  }

  const key = `account-link:${config.environment}:${merchant.id}:${action}:${crypto.randomUUID()}`;

  if (action === "dashboard") {
    const result = await bachsRequest(
      buildBachsPath("/v1/accounts", merchant.accountId, "/login_links"),
      accountLinkResponseSchema,
      {
        key,
        body: {},
      },
    );
    assertNotExpired(result.expires_at);
    return result.url;
  }

  const origin = appBaseUrl();
  const result = await bachsRequest(
    buildBachsPath("/v1/accounts", merchant.accountId, "/account-links"),
    accountLinkResponseSchema,
    {
      key,
      body: {
        type: action === "onboarding" ? "account_onboarding" : "account_update",
        return_url: `${origin}${SETTINGS_RETURN_PATH}`,
        refresh_url: `${origin}${SETTINGS_REFRESH_PATH}`,
      },
    },
  );
  assertNotExpired(result.expires_at);
  return result.url;
}
