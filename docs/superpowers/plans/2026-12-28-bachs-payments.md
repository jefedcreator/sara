# Sara Bachs Connect Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace Paystack and Mono for all online sales and merchant payment setup, preserve historical and manual transactions, then remove legacy runtime dependencies after reconciliation.

**Architecture:** Keep payment policy, provider HTTP, verified collection handling and domain writes separate. Store connected accounts, checkout attempts, incoming events and retryable effects in PostgreSQL. Roll out behind a switch, retain the Paystack callback only for outstanding payments and retire it in a later release.

**Tech Stack:** Node 24.15.0, Yarn, Next.js App Router, TypeScript, Zod, Prisma/PostgreSQL, Vitest, Node fetch and crypto, Bachs Connect REST and hosted checkout.

**Spec:** [Bachs payments design](../specs/2026-12-28-bachs-payments-design.md). Read alongside `AGENTS.md`, `CLAUDE.md`, `PRODUCT.md`, `DESIGN.md`, `FRONTEND_PATTERNS_GUIDE.md` and `BACKEND_PATTERNS.md`.

## Global Constraints

- Plan only. Execution starts on an isolated feature branch. Keep Tasks 1–13 together through staging. Do not deploy intermediate commits. The deploy workflow listens to pushes to main. Rehearse Task 14 and complete its inventory and backup before merging or pushing the implementation to main. Task 14 is an operational release. Task 15 is a separate cleanup release with a hard dependency on completed reconciliation.
- One connected account per business per environment. Direct charges in NGN. One checkout per logical attempt. Never take merchant, commission, currency or gross amount from customer input. No new Paystack payment, silent provider fallback, or automatic retry of an uncertain debit.
- Preserve customer URLs, HTTP envelopes, original fee and payment evidence, manual cash and bank transfers, Lagos dates, 30-minute holds and privacy boundaries. Keep static design explorations, historical migrations and historical research intact.
- Every changed product API uses `withMiddleware<Body, Path, Query>` with all slots explicit. Use `null` when unused, `z.output<typeof schema>` and matching middleware for validated channels. Read only validated fields after validation. For signed raw transport use three nulls and read the untouched body once inside the wrapper. Use existing auth and same-origin checks on owner writes. No request/response casts, raw provider errors or secrets in logs. Preserve server DTO types.
- Check Node with `node -v`. Run `yarn install --frozen-lockfile` and `yarn prisma generate`. Record baseline `yarn typecheck`, `yarn test`, `yarn lint` and `yarn build`. Use separate disposable local development and integration databases. Confirm both DATABASE_URL and DIRECT_URL resolve to those databases before Prisma commands. Never reset shared data.
- Each test excerpt belongs in the stated test file, using Vitest `it`, `expect` and the exports under test. For each extra case, repeat red → green before proceeding. All paths are repo-relative. A paired `.test.ts` goes beside its source. For each commit stage only the task's paths with `git add --`, run `git diff --cached --check`, inspect the staged diff, run the indicated single-subject commit, then `git log -1 --format=fuller`. Set identity in the execution shell.

```sh
export GIT_AUTHOR_NAME=jefedcreator GIT_COMMITTER_NAME=jefedcreator
export GIT_AUTHOR_EMAIL=jefedcreator@users.noreply.github.com
export GIT_COMMITTER_EMAIL=jefedcreator@users.noreply.github.com
```

## File map and dependencies

| Area | Responsibility | Tasks |
|---|---|---|
| `prisma/schema.prisma`, `src/backend/admin/` | Tenant isolation, history, deduplication, review and retry storage | 1 |
| `src/backend/services/bachs/` | Environment, money, signed transport and Connect API | 2–3, 8 |
| `src/backend/services/payments/` | Accounts, readiness, attempts, events, fulfilment and recovery | 4–11 |
| `src/app/api/business/`, `src/components/onboarding/`, `src/components/settings/` | Profile creation and hosted verification | 5 |
| `src/backend/services/{booking,order,invoice}/`, `src/app/api/webhooks/` | Checkout and financial writes | 6–10 |
| `src/server/`, `src/app/`, `src/components/` | Owner and customer status, documents, copy and links | 12 |
| `deploy/`, `.github/workflows/`, `docs/` | Validation, cutover, recovery and retirement | 13–15 |

The runnable path through the plan is sequential. Keep checkout issuance off until the receiver, worker, user experience and recovery procedures pass together.

---


### Task 1 — Persist the merchant, checkout and event identities

**Files**

Modify `prisma/schema.prisma`, `src/backend/admin/registry.ts`, `src/backend/admin/kit/records.ts`, `src/backend/admin/__tests__/registry.test.ts`, `src/utils/labels.ts`. Create the Prisma migration named `bachs_expand`.

**Interfaces**

Produce Prisma models `MerchantAccount`, `CheckoutAttempt`, `PaymentEvent`, `PaymentEffect` and `PaymentMethod.BACHS`. Keep `Payment.reference` globally unique. Add an index on the attempt state and update time in this migration to support Task 11.

- [ ] **1. Add the failing check.**

```ts
it("keeps payment infrastructure out of generic admin CRUD", () => {
  for (const name of ["MerchantAccount","CheckoutAttempt","PaymentEvent","PaymentEffect"]) {
    expect(Object.keys(adminRegistry.excluded)).toContain(name)
  }
  expect(uncoveredModels(adminRegistry)).toEqual([])
})
```

- [ ] **2. Run** `yarn test src/backend/admin/__tests__/registry.test.ts`. Expect failure because the four exclusions are absent.

- [ ] **3.** Add `BACHS` to PaymentMethod and its display label. Preserve PAYSTACK and STRIPE for reads. Create the following core model, with the reverse `merchantAccounts MerchantAccount[]` on Business. Use restrictive relations to protect money history.

```prisma
model MerchantAccount {
  id          String   @id @default(cuid())
  businessId  String
  environment String
  accountId   String?
  setupDigest String?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  enrolled    Boolean  @default(false)
  card        Boolean  @default(false)
  transfer    Boolean  @default(false)
  payouts     Boolean  @default(false)
  bankReady   Boolean  @default(false)
  state       String   @default("NEW")
  checkedAt   DateTime?
  revision    Int      @default(0)
  business    Business @relation(fields: [businessId], references: [id], onDelete: Restrict)
  attempts    CheckoutAttempt[]
  @@unique([businessId, environment])
  @@unique([environment, accountId])
}
```

- [ ] **4.** Create these tables. Format below uses `?` for nullable fields. Give every table a generated string primary key and created/updated timestamps. Store provider identifiers server-side only.

```text
CheckoutAttempt
  merchantId String FK MerchantAccount Restrict, accountId String, environment String
  kind String, targetId String, publicId String, requestKey String, digest String
  gross Decimal(10,2), fee Decimal(10,2), currency String, state String
  checkoutId String?, holdUntil DateTime?, expiresAt DateTime?, openKey String? UNIQUE
  UNIQUE(merchantId,requestKey), UNIQUE(environment,checkoutId), INDEX(kind,targetId), INDEX(state,updatedAt)
PaymentEvent
  environment String, eventId String, accountId String?, eventType String
  facts Json, state String, reason String?, leaseUntil DateTime?, leaseToken String?
  retries Int default 0, nextAt DateTime default now()
  UNIQUE(environment,eventId), INDEX(state,nextAt)
PaymentEffect
  key String UNIQUE, kind String, resourceId String, state String
  retries Int default 0, nextAt DateTime default now(), leaseUntil DateTime?, leaseToken String?
  INDEX(state,nextAt)
```

Use typed Zod state vocabularies in the services. Store only selected IDs, status, dates, amounts and currency in facts. Use `Payment.reference = bachs:<environment>:<charge_id>` for successful charges. No rewrite of legacy values.

- [ ] **5.** Exclude the four new models in the registry. Replace the outdated Paystack note on the payments resource. Reject generic create, update and delete operations for provider payments, including an update from an offline method to BACHS. Block edits to provider-backed receipt identities. Apply the check in the admin write path before mutation. Test attempts to delete a linked business or alter a verified payment. Retain server-only legacy bank fields during expansion.

- [ ] **6.** Run `yarn prisma migrate dev --create-only --name bachs_expand` against disposable development. Inspect SQL for additive operations, then `yarn prisma migrate deploy`, `yarn prisma generate` and `yarn prisma validate`. Verify a pre-migration Paystack receipt still reads as Paystack and null payment references still support offline entries.

- [ ] **7. Verify** `yarn test src/backend/admin/__tests__/registry.test.ts` passes.
- [ ] **8. Commit** `git commit -m "feat: store connected accounts and durable payment work"` using the scoped commit procedure above.

### Task 2 — Define configuration, rollout and fee arithmetic

**Files**

Create `src/backend/services/bachs/config.ts`, `money.ts` and their colocated tests in that directory. Modify `src/env.js` and `.env.example`.

**Interfaces**

Export `feeFor(gross: Prisma.Decimal, bps: number): Prisma.Decimal` and `readBachsConfig(): BachsConfig`. Mode is `off | pilot | all`, environment is `sandbox | live`. Outbound issuance and inbound verification are independent.

- [ ] **1. Add the failing check.**

```ts
it("computes the platform amount in naira with one rounding step", () => {
  expect(feeFor(new Prisma.Decimal("25000"), 100).toFixed(2)).toBe("250.00")
  expect(feeFor(new Prisma.Decimal("1.50"), 100).toFixed(2)).toBe("0.02")
  expect(() => feeFor(new Prisma.Decimal("1"), 10000)).toThrow()
})
```

- [ ] **2. Run** `yarn test src/backend/services/bachs`. Expect failure because feeFor does not exist.

- [ ] **3.** Implement and test zero commission, amounts below one kobo, negative values, noninteger basis points and rounding to the gross. Omit a zero fee from the request.

```ts
export function feeFor(gross: Prisma.Decimal, bps: number): Prisma.Decimal {
  if (!gross.isFinite() || gross.lte(0) || gross.decimalPlaces() > 2 ||
      !Number.isInteger(bps) || bps < 0 || bps >= 10000) throw new Error("Invalid price")
  const fee = gross.mul(bps).div(10000).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
  if (fee.gte(gross)) throw new Error("Invalid fee")
  return fee
}
```

- [ ] **4.** Define server-only fields in the env schema and runtime mapping. Parse again at use when validation is skipped. Never derive API origins from request input.

```dotenv
BACHS_ENV=sandbox
BACHS_CHECKOUT_MODE=off
BACHS_API_KEY=
BACHS_WEBHOOK_SECRET=
BACHS_PLATFORM_FEE_BPS=
```

BachsConfig contains `environment`, `mode`, `origin`, `apiKey`, `webhookSecret` and `bps`. Reject missing keys and blank fee for pilot/all. Explicit 0 is valid. Validate `sk_sandbox_` against `https://sandbox-api.bachs.io` and `sk_live_` against `https://api.bachs.io`. Off permits builds without credentials. Independently require the matching secret for events and API key for account refresh even when off. Test unknown modes, bad key prefixes, missing secret and no public secret imports.

- [ ] **5. Verify** `yarn test src/backend/services/bachs` passes.
- [ ] **6. Commit** `git commit -m "feat: validate payment configuration and platform fees"` using the scoped commit procedure above.

### Task 3 — Implement the Bachs REST boundary

**Files**

Create `src/backend/services/bachs/client.ts`, `contracts.ts` and `client.test.ts`. Use native fetch and Zod.

**Interfaces**

Export `bachsRequest<T>(path: string, schema: z.ZodType<T>, options: RequestOptions): Promise<T>`. RequestOptions has optional string `accountId`, `key` and optional `body: Record<string, unknown>`. A body means POST.

- [ ] **1. Add the failing check.**

```ts
it("rejects a checkout URL on another host", () => {
  expect(checkoutUrl.safeParse("https://checkout.bachs.io.example.org/a").success).toBe(false)
  expect(checkoutUrl.safeParse("https://checkout.bachs.io/c/a").success).toBe(true)
})
```

- [ ] **2. Run** `yarn test src/backend/services/bachs/client.test.ts`. Expect failure because the URL schema is missing.

- [ ] **3.** Validate URL syntax, HTTPS and exact approved origin. Check each returned origin against the relevant hosted checkout, Connect or Express origin observed in the selected sandbox/live setup. Never accept arbitrary subdomains. Use fixed internal paths and encode every provider ID.

```ts
export const checkoutUrl = z.string().url().refine(value => {
  const u = new URL(value)
  return u.origin === "https://checkout.bachs.io" && !u.username && !u.password
})
```

- [ ] **4.** Build requests from config and require a stable idempotency key for every POST, including one per new link request. Reject missing account context in the direct checkout function. Disallow HTTP redirects. Decode only the success schema. Return a safe retry classification for network failures, 429 and 5xx. Keep unknown outcomes pending and retry only the identical operation and key.

```ts
const headers = new Headers({ Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json" })
if (options.accountId) headers.set("X-Account-Id", options.accountId)
if (options.key) headers.set("Idempotency-Key", options.key)
const result = await fetch(config.origin + path, {
  method: options.body ? "POST" : "GET", headers, redirect: "error",
  body: options.body ? JSON.stringify(options.body) : undefined,
  signal: AbortSignal.timeout(10000), cache: "no-store",
})
```

Stub fetch. Assert exact headers, POST body, 2xx validation, timeout, malformed response, 401, 429 and 500 behaviour. Ensure no body, URL token, credential or account details reach logs. Confirm the exact sandbox response shape before allowing pilot. Test that sending checkout without an account ID fails locally, even though the platform API also supports charging its own account.

- [ ] **5. Verify** `yarn test src/backend/services/bachs/client.test.ts` passes.
- [ ] **6. Commit** `git commit -m "feat: add server-only Bachs client and response validation"` using the scoped commit procedure above.


### Task 4 — Create and refresh connected accounts

**Files**

Create `src/backend/validators/payment-setup.validator.ts`, `src/backend/services/bachs/accounts.ts`, `src/backend/services/payments/readiness.ts`, `src/backend/services/payments/readiness.test.ts` and `src/backend/services/bachs/accounts.test.ts`.

**Interfaces**

Consume bachsRequest. Export `refreshAccount(merchantId: string): Promise<MerchantAccount>`, `accountLink(merchantId: string, action: 'onboarding' | 'update' | 'dashboard'): Promise<string>` and `canCollect` below. Export `openAccount(businessId: string, input: SetupInput): Promise<MerchantAccount>` where SetupInput is the Zod output of the start action defined here.

- [ ] **1. Add the failing check.**

```ts
it("holds pending merchants and stops a suspended merchant", () => {
  const m = { enrolled:true, state:"ACTIVE", card:false, transfer:true, payouts:true, bankReady:true }
  expect(canCollect(m,"pilot")).toBe(true)
  expect(canCollect({...m, payouts:false},"all")).toBe(false)
  expect(canCollect({...m, state:"RESTRICTED"},"all")).toBe(false)
  expect(canCollect({...m, enrolled:false},"pilot")).toBe(false)
  expect(canCollect(m,"off")).toBe(false)
})
```

- [ ] **2. Run** `yarn test src/backend/services/payments/readiness.test.ts src/backend/services/bachs/accounts.test.ts`. Expect failure because the readiness predicate and account functions are missing.

- [ ] **3.** Create the setup validator in payment-setup.validator.ts. Define SetupInput in this module using Extract, imported type-only by accounts.ts.

```ts
const name = z.string().trim().min(1).max(100)
export const paymentSetupSchema = z.discriminatedUnion("action", [
  z.object({action:z.literal("start"), entity:z.enum(["individual","company"]),
    displayName:name, firstName:name, lastName:name, email:z.string().email()}).strict(),
  z.object({action:z.literal("resume")}).strict(),
  z.object({action:z.literal("refresh")}).strict(),
  z.object({action:z.literal("dashboard")}).strict()
])
export type SetupBody = z.output<typeof paymentSetupSchema>
export type SetupInput = Extract<SetupBody,{action:"start"}>
```

Select accounts by business and configured environment. Use setupDigest for retry matching and exclude it from owner responses. Normalize NEW, VERIFYING, ACTION_REQUIRED, ACTIVE, RESTRICTED and CLOSED from the latest provider read. Default unknowns to disabled. All mode includes all verified merchants. Pilot additionally requires the enrolment flag.

```ts
type Readiness = Pick<MerchantAccount,"state"|"enrolled"|"card"|"transfer"|"payouts"|"bankReady">
export function canCollect(m: Readiness | null, mode: "off"|"pilot"|"all") {
  return !!m && mode !== "off" && (mode === "all" || m.enrolled) &&
    m.state === "ACTIVE" && m.payouts && m.bankReady && (m.card || m.transfer)
}
```

- [ ] **4.** Upsert a merchant row before POST /v1/accounts. Use `account:<environment>:<merchantId>` for retries. Bind a digest of the confirmed setup fields to this operation and refuse a changed retry until resolved. Return an already-bound account on duplicate calls. Do not guess legal names. Send the confirmed fields and these choices per the [provider guide](https://docs.bachs.io/connect/guides/platform-bachs-manages-risk).

```ts
const body = {
  contact_email: input.email, display_name: input.displayName, country: "NG",
  first_name: input.firstName, last_name: input.lastName, entity_type: input.entity,
  capabilities: { ngn_card_payments:{requested:true}, ngn_bank_transfer_payments:{requested:true} },
  responsibilities:{ losses:{collector:"bachs"}, fees:{collector:"bachs"} }, dashboard:"express"
}
```

- [ ] **5.** GET `/v1/accounts/{account_id}` without requirements.values. Check returned ID, platform parent and environment. Normalize only requested capabilities from [field definitions](https://docs.bachs.io/connect/reference/fields). Check the default approved NGN bank via the [payout destination list](https://docs.bachs.io/api-reference/payouts/list-payout-destinations) using X-Account-Id. Follow pagination and verify the default indicator in sandbox before enabling it. Persist readiness booleans, state and checkedAt with a revision compare-and-swap. On conflict read again. Refresh on return, account/capability changes and immediately before new checkouts. Fail closed on failed refresh.

- [ ] **6.** POST `/v1/accounts/{account_id}/account-links` with type, return_url and refresh_url constructed from the trusted public origin and fixed Settings paths. For Express use POST `/v1/accounts/{account_id}/login_links`. Validate `https://connect.bachs.io`. Generate a fresh link for each tap. Never cache, email or log the URL. Test one-time expiry, repeated setup, regressed capability, another merchant and mismatched environment.

- [ ] **7. Verify** `yarn test src/backend/services/payments/readiness.test.ts src/backend/services/bachs/accounts.test.ts` passes.
- [ ] **8. Commit** `git commit -m "feat: onboard merchants with Bachs Connect"` using the scoped commit procedure above.

### Task 5 — Decouple business creation and verification

**Files**

Create `src/app/api/business/payments/route.ts` and `route.test.ts` beside it, `src/components/settings/payment-setup.tsx` and `payment-setup.test.tsx`.
Modify `src/app/api/business/route.ts` and `route.test.ts`, `src/backend/validators/business.validator.ts` and its test, `src/backend/selects.ts`, `src/app/onboarding/page.tsx`, `src/components/onboarding/onboarding-client.tsx`, `src/app/(app)/settings/page.tsx`, `src/components/settings/settings-page-client.tsx`, `src/hooks/mutations/use-business-mutations.ts`, `src/utils/api.ts`, `src/types/index.ts` and `src/server/business.ts`.

**Interfaces**

Consume openAccount, refreshAccount and accountLink. GET returns owner-safe status. POST returns `{url:string}` for links or safe status for refresh in the current ApiResponse envelope. Business creation remains HTTP 201.

- [ ] **1. Add the failing check.**

```ts
it("creates an NGN profile without external bank credentials", () => {
  const parsed = businessValidatorSchema.parse({name:"Tobi Beauty"})
  expect(parsed.currency).toBe("NGN")
})
it("rejects an attempt to select another merchant", () => {
  expect(paymentSetupSchema.safeParse({action:"dashboard",accountId:"acct_other"}).success).toBe(false)
})
```

- [ ] **2. Run** `yarn test src/app/api/business src/backend/validators/business.validator.test.ts src/components/settings/payment-setup.test.tsx`. Expect failure because business creation still requires monoCode and defaults to USD.

- [ ] **3.** Import SetupBody and paymentSetupSchema from Task 4. Add strict body and no-body validator coverage for the account endpoints.

- [ ] **4.** Remove monoCode, bank widget setup, provider calls and financial console output from business creation. Replace the USD default for new business creation with explicit NGN in the create validator and preserve the explicit NGN in the form. Keep partial updates free of defaults. Existing businesses, documents and historical amounts retain their currency. Inventory non-NGN rows before rollout, block unsupported online collection with owner guidance and never relabel historic amounts. Keep slug uniqueness, validation, owner association and next navigation. Replace raw GET/POST/PUT Business responses with a server projection of legitimate client fields. Exclude bank, OAuth and provider secrets. Guard DELETE with an owner-scoped check for active accounts, outstanding payments and retained history. Return a safe conflict with support instructions instead of cascading deletion. Test both protected and unused businesses.

- [ ] **5.** Implement GET via `withMiddleware<null,null,null>` with auth. Implement POST via `withMiddleware<SetupBody,null,null>` with auth, same-origin check and `bodyValidatorMiddleware(paymentSetupSchema)`. Use request.user!.business.id after checking business presence. Start opens the account and onboarding, resume chooses onboarding/update from state, refresh pulls status, dashboard requires enabled access. No state change on GET. Add no-store responses and test unauthenticated, cross-origin, missing business and cross-owner calls.

- [ ] **6.** Finish chat linking first when next is a chat link. Otherwise offer setup or skip after the profile is saved. Show setup for existing owners in Settings. On return trigger authenticated refresh, with a manual retry if offline. A refresh URL offers another tap. Render distinct unstarted, pending, incomplete, restricted, active and failed payout copy. Show the agreed fee disclosure before start. Test 375px layout, keyboard operation, double taps and returning after link expiry.

- [ ] **7. Verify** `yarn test src/app/api/business src/backend/validators/business.validator.test.ts src/components/settings/payment-setup.test.tsx` passes.
- [ ] **8. Commit** `git commit -m "feat: separate business signup from payment verification"` using the scoped commit procedure above.

### Task 6 — Build a retry-safe direct checkout

**Files**

Create `src/backend/services/payments/attempts.ts` and `attempts.test.ts`, `src/backend/services/bachs/checkout.ts` and `checkout.test.ts`. Extend `src/backend/services/bachs/contracts.ts`.

**Interfaces**

Export `reserveAttempt(tx: Prisma.TransactionClient, input: AttemptInput): Promise<CheckoutAttempt>` and `openCheckout(id: string): Promise<{paymentUrl:string, paymentReference:string}>`. AttemptInput is the merchant, kind, targetId, publicId, gross, fee, currency, requestKey, digest and optional holdUntil in Task 1. Export `checkoutBody(a: Price)`.

- [ ] **1. Add the failing check.**

```ts
it("freezes the invoice price in naira and omits a zero fee", () => {
  const a: Price = {id:"attempt1",kind:"invoice",publicId:"p1",gross:new Prisma.Decimal("15000"),
    fee:new Prisma.Decimal(0)}
  expect(checkoutBody(a).pricing.amount).toBe("15000.00")
  expect(checkoutBody(a)).not.toHaveProperty("platform_fee")
})
```

- [ ] **2. Run** `yarn test src/backend/services/bachs/checkout.test.ts src/backend/services/payments/attempts.test.ts`. Expect failure because the checkout contract is missing.

- [ ] **3.** Use kind `booking | order | invoice` validated against PublicKind excluding receipt. Use a narrow type for the body function so a Prisma row validated at the boundary is sufficient. Send the checkout with the stored account as `X-Account-Id`, attempt ID as Idempotency-Key, and no transfer_data. Omit fake customer emails.

```ts
export type Price = Pick<CheckoutAttempt,"id"|"gross"|"fee"|"publicId"> & {kind:"invoice"|"booking"|"order"}
export function checkoutBody(a: Price) {
  const url = publicLink(a.kind, a.publicId)
  return { pricing:{currency:"NGN",amount:a.gross.toFixed(2)}, reference:a.id,
    ...(a.fee.gt(0) ? {platform_fee:a.fee.toFixed(2)} : {}),
    customer_bears_fee:false, metadata:{attemptId:a.id}, success_url:url, cancel_url:url }
}
```

- [ ] **4.** Define attempt states CREATING, OPEN, UNKNOWN, FAILED, EXPIRED, PAID and REVIEW. Require an opaque, random checkout request key for new clients. Bind a digest of normalized input and merchant to it. Look up a retry before creating a new hold. Reuse an identical attempt, reject changed inputs with 409. Store openKey as merchant/kind/target while active. Prevent parallel invoice payment starts without sharing checkout sessions between different payers. Preserve legacy clients with a server-issued key when absent. Limit that compatibility to the drain release. Once old clients retire require keys on all four starts in Task 15. A new server key alone cannot deduplicate two legacy requests. Reject new issuance for non-NGN, expired holds, revoked accounts or a changed price.

- [ ] **5.** After local commit and readiness refresh, POST `/v1/checkout-sessions`. Validate checkout_id, checkout_url, open status, echoed price/reference and fee where returned. Save checkoutId, OPEN and provider expiry before returning. Return the local attempt ID as paymentReference. Never store hosted URLs in logs. Replay the same POST key and body for a retry only within documented idempotency coverage. If uncertain, leave UNKNOWN for reconciliation. Do not issue another charge. For definitive rejection mark FAILED, clear openKey and expire only the associated unpaid hold. Never extend the 30-minute hold.

- [ ] **6.** Test independent requests racing, network ambiguity, failed storage after provider success, premature webhook, omitted headers, zero commission, and non-NGN conversion. Validate in sandbox that the hosted checkout can enforce the declared NGN amount and payment methods. Block rollout on an uncontrolled alternate currency or surcharge.

- [ ] **7. Verify** `yarn test src/backend/services/bachs/checkout.test.ts src/backend/services/payments/attempts.test.ts` passes.
- [ ] **8. Commit** `git commit -m "feat: reserve and open idempotent direct checkouts"` using the scoped commit procedure above.


### Task 7 — Switch all four online payment entry points

**Files**

Modify `src/backend/services/booking/index.ts`, `src/backend/services/order/index.ts`, `src/backend/services/invoice/payment.ts` and their existing tests. Modify `src/app/api/bookings/route.ts`, `src/app/api/public/bookings/route.ts`, `src/app/api/public/orders/route.ts`, `src/app/api/public/invoices/[publicId]/pay/route.ts` and each adjacent `route.test.ts`. Update `src/backend/validators/booking.validator.ts`, `src/utils/api.ts`, `src/hooks/mutations/use-booking-mutations.ts`, `src/components/public/checkout-sheet.tsx`, `src/components/documents/pay-invoice-button.tsx` and `src/components/book/details-modal.tsx`.

**Interfaces**

Consume reserveAttempt and openCheckout. Preserve bookingService.createWithPayment, orderService.startCheckout and invoicePayments.start return types. Add optional requestKey in service inputs and a second optional string parameter to invoicePayments.start.

- [ ] **1. Add the failing check.**

```ts
import { readFileSync } from "node:fs"
it.each(["booking/index","order/index","invoice/payment"])("removes old initiation from %s", file => {
  const source = readFileSync("src/backend/services/" + file + ".ts", "utf8")
  expect(source).not.toMatch(/paystackService\.initializeTransaction|paystackSubaccountCode/)
  expect(source).toContain("openCheckout(")
})
```

Put the guard in booking/index.test.ts. Replace old checkout mocks in each suite with readiness and attempt fixtures. Assert exact amount, merchant and publicId alongside existing business expectations.

- [ ] **2. Run** `yarn test src/backend/services/booking/index.test.ts src/backend/services/order/index.test.ts src/backend/services/invoice/payment.test.ts src/app/api/public src/app/api/bookings`. Expect failure because each start still invokes Paystack.

- [ ] **3.** Pass the same client-generated crypto.randomUUID() in Idempotency-Key across retries of one checkout. Generate a new key when form values change. Validate the header as UUID when present. Keep route body/path validators, API status codes and owner authentication. For authenticated bookings verify service ownership. Remove callbackUrl and payerEmailFallback plumbing and use no provider-supplied callback hint.

- [ ] **4.** Join attempt creation to each existing serializable hold transaction. Return both row and attempt ID internally. Call openCheckout only after commit. Recover concurrent duplicate keys by loading the winner and comparing the digest. Preserve Atlas enrichment, slot/day/night calculations, option ownership, delivery and pickup.

```ts
const checkout = await openCheckout(attempt.id)
return { booking, paymentUrl: checkout.paymentUrl, paymentReference: checkout.paymentReference }
```

For orders return the same fields with order. Assert 2 × NGN 5,000 + NGN 800 delivery becomes 10800.00. Test checkout outage cannot permanently reserve time or stock.

- [ ] **5.** Read SENT, PARTIALLY_PAID and OVERDUE invoices by publicId inside the transaction. Calculate `invoice.total.minus(invoice.amountPaid)`, refuse nonpositive or void invoices and reserve only that balance. Recheck pending attempts before allowing another. Return only paymentUrl. Assert NGN 25,000 less NGN 10,000 results in 15000.00. Reject attempts for disabled merchants before any hold is written.

- [ ] **6. Verify** `yarn test src/backend/services/booking/index.test.ts src/backend/services/order/index.test.ts src/backend/services/invoice/payment.test.ts src/app/api/public src/app/api/bookings` passes.
- [ ] **7. Commit** `git commit -m "feat: use Bachs for bookings orders and invoice balances"` using the scoped commit procedure above.

### Task 8 — Verify and durably receive Connect events

**Files**

Create `src/backend/services/bachs/signature.ts` and `signature.test.ts`, `src/backend/services/bachs/events.ts`, `src/app/api/webhooks/bachs/route.ts` and `route.test.ts`. Inspect `src/backend/middleware/index.ts` for lazy body parsing.

**Interfaces**

Export `verifyDelivery(raw: Buffer, header: string, secret: string, now: number): boolean` with now in Unix seconds, and `ingest(raw: Buffer): Promise<void>`. Persist sanitized facts in PaymentEvent. Consume only V2 for the new endpoint.

- [ ] **1. Add the failing check.**

```ts
import { createHmac } from "node:crypto"
it("accepts a rotated signature and rejects mutations and stale requests", () => {
  const raw = Buffer.from('{ "id": "evt_1" }')
  const mac = createHmac("sha256","test").update("100.").update(raw).digest("hex")
  const h = "t=100,v1=" + "0".repeat(64) + ",v1=" + mac
  expect(verifyDelivery(raw,h,"test",101)).toBe(true)
  expect(verifyDelivery(Buffer.from("{}"),h,"test",101)).toBe(false)
  expect(verifyDelivery(raw,h,"test",401)).toBe(false)
})
```

- [ ] **2. Run** `yarn test src/backend/services/bachs/signature.test.ts src/app/api/webhooks/bachs`. Expect failure because no Bachs receiver exists.

- [ ] **3.** Implement [V2 signing](https://docs.bachs.io/guides/webhooks/overview). Require one integer t, at least one valid v1, a nonempty secret, ±300 seconds and timing-safe comparison of equal-length digests. Reject ambiguous, malformed and missing headers.

```ts
const parts = header.split(",").map(p => p.trim())
const times = parts.filter(p => p.startsWith("t="))
const stamp = times[0]?.slice(2) ?? ""
if (!secret || times.length !== 1 || !/^\d+$/.test(stamp) || Math.abs(now - Number(stamp)) > 300) return false
const expected = createHmac("sha256", secret).update(stamp + ".").update(raw).digest()
return parts.some(p => /^v1=[a-f0-9]{64}$/i.test(p) &&
  timingSafeEqual(expected, Buffer.from(p.slice(3), "hex")))
```

- [ ] **4.** Use `export const runtime = "nodejs"` and `POST = withMiddleware<null,null,null>` with no body parser. Read Buffer.from(await request.arrayBuffer()) once. Reject invalid signatures before JSON parsing. Validate the signed envelope with Zod. Use event.id, event.type, top-level account and event-specific fields only. Do not store sender account numbers or full payloads. Isolate endpoint secrets by environment.

```ts
const success = z.object({
  id:z.string().min(1), type:z.literal("collection.succeeded"), account:z.string().min(1),
  data:z.object({charge_id:z.string().nullable(),checkout_id:z.string().nullable(),
    reference:z.string().nullable(),status:z.literal("SUCCEEDED"),
    currency:z.string(),amount:z.string().regex(/^\d+(?:\.\d{1,2})?$/)})
})
```

- [ ] **5.** Use a unique event insert with duplicate acknowledgement. Return 2xx only after durable acceptance or known duplicate. Return 503 on transient persistence failure. Store an allowlisted REVIEW record for validly signed unknown shapes or missing identifiers. Refuse invalid JSON. Subscribe to account.updated, capability.updated, checkout.completed/expired, collection.succeeded/failed/underpaid, payout.paid/failed, refund and dispute notifications with event_source connect or all. Test signed repeats, unknown account, malformed amount, null charge, valid JSON with different whitespace, persistence failure and redaction.

- [ ] **6. Verify** `yarn test src/backend/services/bachs/signature.test.ts src/app/api/webhooks/bachs` passes.
- [ ] **7. Commit** `git commit -m "feat: verify and persist Bachs Connect webhook events"` using the scoped commit procedure above.

### Task 9 — Match payments once and preserve all three fulfilment paths

**Files**

Create `src/backend/services/payments/collect.ts`, `collect.test.ts` and `src/backend/services/booking/payment.ts`. Modify `src/backend/services/invoice/payment.ts`, `src/backend/services/order/payment.ts`, `src/backend/services/receipt/index.ts` and their tests. Keep `src/app/api/webhooks/paystack/route.ts` operational while draining. Cover it with `src/app/api/webhooks/paystack/route.test.ts`. Add `src/backend/services/booking/payment.test.ts` and update `src/backend/services/{invoice,order}/payment.test.ts`.

**Interfaces**

Export `collect(eventId: string, leaseToken: string): Promise<void>`. Internal `applyBooking`, `applyOrder` and `applyInvoice` take `(tx: Prisma.TransactionClient, attempt: CheckoutAttempt, reference: string)` and return `Promise<'PAID'|'REVIEW'>`. Existing Paystack process methods remain isolated until Task 15.

- [ ] **1. Add the failing check.**

```ts
it("compares gross decimal units without floating point", () => {
  expect(matchesGross(new Prisma.Decimal("25000"), "25000.00","NGN")).toBe(true)
  expect(matchesGross(new Prisma.Decimal("25000"), "2500000","NGN")).toBe(false)
  expect(matchesGross(new Prisma.Decimal("25000"), "25000","USD")).toBe(false)
})
```

- [ ] **2. Run** `yarn test src/backend/services/payments/collect.test.ts src/backend/services/order/payment.test.ts src/backend/services/invoice/payment.test.ts src/app/api/webhooks/paystack`. Expect failure because the collector is missing.

- [ ] **3.** Export the predicate below. Inside `withSerializable` from `src/backend/services/assistant/transaction.ts`, reload the claimed event by ID/token and attempt by environment and checkoutId. Require matching account, reference, business, target ID, nonnull charge ID, status and currency. Events received before the session ID is saved go to retry. Quarantine unresolved matches. Gate new issuance separately from settling a previously valid payment. During drain, preserve signature validation and server-side verification on the Paystack path. Validate its legacy reference, amount in kobo, currency and tenant separately. Exclude Bachs references and attempts from legacy lookup. Legacy credentials remain available for verification only. Persist or return a retryable failure on transient legacy processing errors instead of silently acknowledging lost work.

```ts
export function matchesGross(gross: Prisma.Decimal, amount: string, currency: string) {
  return currency === "NGN" && /^\d+(?:\.\d{1,2})?$/.test(amount) && gross.gt(0) && gross.eq(amount)
}
```

- [ ] **4.** Form the unique reference from environment and charge ID. Use the verified provider transaction ID for the reference even when two transactions share one local attempt. A repeated charge for the same target completes the event without new writes. A conflicting target requires review. Handle a concurrent P2002 outside the failed transaction by re-reading and checking the winner. For a distinct second payment persist the actual funds separately and enqueue review, without another fulfilment. Write method BACHS, the expected gross and customer snapshot from local data. Commit attempt state, cleared openKey, event disposition and effects together.

- [ ] **5.** Booking: extract provider-independent decisions from the old webhook. Re-read the row inside the transaction. Confirm PENDING only. If the hold expired call blockingBookingsWhere with excludeId and the original time range. A conflict cancels the booking, records payment and queues refund and cancellation alerts. Otherwise issue one receipt using original units and amount. Queue Calendar, booking email and owner alert. Never reconfirm a cancelled or paid booking.

- [ ] **6.** Order: reuse nextOrderNumber and takeStock under the existing AWAITING_PAYMENT claim. Check saved total and currency. Preserve NEW, option quantities, delivery fee, pickup, expired-hold oversold flag, receipt lines and owner/customer alerts. Link order.receiptId to the new receipt in the same transaction. A distinct duplicate charge never decrements stock again.

- [ ] **7.** Invoice: re-read status and outstanding balance. For a valid unchanged amount increment amountPaid and update paidAt/status. Run orderService.createFromInvoice(tx, invoice.id) once for product lines. On void, changed balance or a competing manual payment preserve evidence and flag review without changing the invoice or stock. For each normal path use receiptService.createInTransaction(tx, input) with paymentId and paymentMethod BACHS. Never issue a second standalone sale. Queue finalizeReceipt after commit. Test rollback if receipt creation fails.

- [ ] **8. Verify** `yarn test src/backend/services/payments/collect.test.ts src/backend/services/order/payment.test.ts src/backend/services/invoice/payment.test.ts src/app/api/webhooks/paystack` passes.
- [ ] **9. Commit** `git commit -m "feat: apply verified collections atomically across sales channels"` using the scoped commit procedure above.

### Task 10 — Recover events and deliver side effects

**Files**

Create `src/backend/services/payments/worker.ts`, `effects.ts`, `worker.test.ts` and `src/app/api/cron/payments/route.ts` with adjacent `route.test.ts`. Reuse `src/backend/services/receipt/finalize.ts` and existing email, calendar and owner notification services.

**Interfaces**

Consume collect and refreshAccount. Export `runPaymentBatch(now: Date): Promise<{processed:number,review:number}>` and `retryDelay(retries:number): number` in seconds.

- [ ] **1. Add the failing check.**

```ts
it("backs off a failed delivery", () => {
  expect([0,1,20].map(retryDelay)).toEqual([30,60,3600])
})
```

- [ ] **2. Run** `yarn test src/backend/services/payments/worker.test.ts src/app/api/cron/payments`. Expect failure because the recovery worker is missing.

- [ ] **3.** Claim at most 25 due items per run with conditional updateMany on state and lease expiration. Write a fresh leaseToken and leaseUntil, conditional completion by token, reclaim abandoned work and limit each run to the host budget. Use PENDING, RUNNING, DONE and REVIEW. Use a conditional database update to check the current token before financial writes and again on completion. Abort the transaction if ownership changed. After eight failed attempts keep REVIEW with a reason and alert operations.

```ts
export function retryDelay(retries: number) { return Math.min(3600, 30 * 2 ** retries) }
```

- [ ] **4.** Route collection.succeeded to collect. Record checkout.completed as evidence. No charge on free, expired, failed or underpaid events. Clear an expired attempt's openKey only on verified terminal expiry, never downgrade PAID and never reject later verified money simply because a local hold elapsed. Refresh merchant state on account/capability events instead of trusting order of arrival. Track payout failures, refunds and disputes for reconciliation separately from gross income.

- [ ] **5.** Escalate unresolved charge reviews using a signed-in operations view or the restricted runbook query below. Verify that each review can be found and resolved without logging a payload.

```sql
SELECT "eventType", "reason", count(*), min("createdAt")
FROM "PaymentEvent" WHERE "state" = 'REVIEW' GROUP BY "eventType", "reason";
```

Use `<paymentId>:<effect>:<recipientRole>` as the unique effect key. Load resource by ID, finalize PDF before document delivery, reuse stored receipt and calendar IDs. Where downstream supports it send a stable idempotency key. Persist accepted/failed delivery outcomes. Audit swallowed failures in `src/backend/services/messaging/notify/index.ts`, `src/backend/services/email/index.ts` and `src/backend/services/googleCalendar/index.ts`. Surface retryable errors to this worker. Route uncertain non-idempotent sends to review.

- [ ] **6.** Add POST with `withMiddleware<null,null,null>`, fail closed on missing or invalid CRON_SECRET bearer, return aggregate counts only. Schedule once per minute in Task 13. Check that finalizeReceipt actually produced a stored PDF URL since its current implementation can swallow upload errors. Test lost leases, two simultaneous workers, retry exhaustion, provider downtime, no secret, and successful replay after a crash between commit and notification.

- [ ] **7. Verify** `yarn test src/backend/services/payments/worker.test.ts src/app/api/cron/payments` passes.
- [ ] **8. Commit** `git commit -m "feat: recover payment events and retry post-payment work"` using the scoped commit procedure above.


### Task 11 — Prove transactional correctness and reconcile stranded attempts

**Files**

Create `vitest.payments-integration.config.ts`, `src/backend/services/payments/collection.integration.test.ts`, `src/backend/services/payments/reconcile.ts` and `reconcile.test.ts`. Modify `vitest.config.ts`, `package.json` and `src/backend/services/payments/worker.ts`.

**Interfaces**

Export `reconcile(now: Date): Promise<number>` returning the number flagged for review. Use the durable event stream and provider dashboard replay. Test with real PostgreSQL and stubbed external calls. Use the same PaymentEvent facts contract in the webhook and integration suite.

- [ ] **1. Add the failing check.**

```ts
it("keeps the payment suite on its disposable database", () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toBe("/sara_payments_test")
  expect(process.env.DIRECT_URL).toBe(process.env.DATABASE_URL)
})
```

- [ ] **2. Run** `yarn test:payments:integration`. Expect failure because the script and isolated config are absent.

- [ ] **3.** Copy the guard pattern in `vitest.assistant-integration.config.ts`. Check PAYMENTS_TEST_DATABASE_URL is PostgreSQL at localhost/127.0.0.1 with exact path /sara_payments_test before importing Prisma. Override both connection URLs, disallow a remote host override, skip loading .env, force sandbox stub credentials and exclude **/collection.integration.test.ts from ordinary Vitest. Add the script below. Migrate only the verified disposable database. Use unique fixture businesses and delete only their test rows in foreign key order.

```json
"test:payments:integration": "vitest run --config vitest.payments-integration.config.ts"
```

- [ ] **4.** Seed via Prisma with one owner, ACTIVE sandbox merchant, a 3-unit product, an unpaid order for 2, one OPEN attempt and two PENDING signed-event projections with different event IDs and the same charge. Capture the initial fixture IDs and query the database after competing calls.

```ts
await Promise.all([runPaymentBatch(new Date()),runPaymentBatch(new Date())])
expect(await db.payment.count({where:{orderId:order.id}})).toBe(1)
expect(await db.receipt.count({where:{businessId:order.businessId}})).toBe(1)
expect((await db.productOption.findUniqueOrThrow({where:{id:option.id}})).stock).toBe(1)
```

Repeat with distinct charge IDs. Expect two money records, one stock change and a review alert. Race the last slot with a late payment, a partial invoice payment with a manual settlement, and a retry with a simulated rolled-back receipt write. Verify calendar and notification effects are unique. Include Paystack and Bachs charges against the same historical invoice during transition.

- [ ] **5.** Call reconcile from the authenticated worker after each batch. Scan stale CREATING, UNKNOWN, expired OPEN and unmatched paid checkout evidence every worker run. Index by state and updatedAt. Use a configurable operational age threshold starting at 15 minutes for unknowns and paired events. Keep unresolved attempts visible until reconciled. No local timer can declare a charge successful. Compare provider dashboard charge, account, reference, amount and fees to local attempts and payments. Request signed event replay through the provider dashboard, then verify one resulting payment. Document manual handling of missing charge IDs, unexpected currency, late refunds and disputes.

- [ ] **6. Verify** `yarn test:payments:integration` passes.
- [ ] **7. Commit** `git commit -m "test: verify payment concurrency and reconciliation"` using the scoped commit procedure above.

### Task 12 — Make readiness and customer returns consistent across Sara

**Files**

Modify `src/backend/services/catalog/index.ts`, `src/server/{business,book,service-page,product-page,documents,booking-page,order-page}.ts`, `src/types/index.ts`, `src/utils/{api,selling,service-page,product-page,labels}.ts` and corresponding tests. Update `src/app/(app)/{services,products,settings,dashboard}/page.tsx` and `src/app/(app)/layout.tsx` where profile mapping changes. Update `src/app/book/[slug]/page.tsx`, `src/app/book/[slug]/done/page.tsx` and `src/app/(public)/{bookings,orders,invoices}/[publicId]/page.tsx`.
Modify `src/components/book/{booking-page-client,details-modal,await-confirmation}.tsx`, `src/components/public/{booking-page,order-page,checkout-sheet,product-profile,service-profile}.tsx`, `src/components/documents/{shared-document-page,pay-invoice-button,document-card}.tsx`, `src/components/{services/services-page-client,products/products-page-client,receipts/receipts-page-client,landing/landing-page}.tsx`, `src/components/support/support-content.ts` and tests.
Review `src/backend/validators/receipt.validator.ts`, `src/app/api/receipts/route.ts`, `src/app/api/receipts/[slug]/route.ts`, `src/backend/services/receipt/finalize.ts`, `src/backend/services/email/templates/BookingConfirmedEmail.tsx`, `src/backend/services/pdf/index.ts` and `public/landing/hero-demo.mp4`. Create `src/components/public/payment-status.test.tsx`.

**Interfaces**

Consume canCollect. Export `paymentStatusText(status: 'checking'|'paid'|'retry'|'review'): string` from new `src/utils/payment-status.ts`. Use existing random-ID pages for success and cancellation.

- [ ] **1. Add the failing check.**

```ts
it("never treats a redirect as proof", () => {
  expect(paymentStatusText("checking")).toBe("Checking your payment…")
  expect(paymentStatusText("review")).toContain("do not pay again")
})
```

- [ ] **2. Run** `yarn test src/components/public/payment-status.test.tsx src/server src/utils src/components/support`. Expect failure because the status helper and new readiness fixtures are absent.

- [ ] **3.** Read the configured merchant row by businessId once in the server data layer. Pass an explicit readiness boolean to toBusinessProfile and update all callers, including layout and dashboard. Drop settlementAccountName from the client profile and legacy account lookups. Add readiness to the catalog and service page DTOs. Gate both booking routes and both product and invoice entry points on the server even when public pages are cached. Keep publicBusinessSelect free of all account data.

- [ ] **4.** Render status from the target's persisted payment and attempt state. Revalidate with bounded router.refresh polling while checking. Stop at terminal state, on unmount or after a bounded wait. Preserve the status link and support guidance if delayed. Look up the actual resource by publicId and never accept a redirect status as success.

```ts
const messages = {
  checking:"Checking your payment…", paid:"Payment received",
  retry:"Payment did not complete. Try again.",
  review:"We’re checking this payment. Please do not pay again."
}
export function paymentStatusText(status: keyof typeof messages) { return messages[status] }
```

Disable a second payment for a still-open or ambiguous checkout. Only offer retry on proven failure/expiry with payable resource and fresh eligibility. Distinguish a fully paid invoice from an individual payment received. Test both return orders, stalled network, late resold slot and stale tabs.

- [ ] **5.** Restrict manual receipt create/edit and invoice payment inputs to CASH or BANK_TRANSFER. Prevent editing provider-backed receipts into manual payments. Keep provider enums for display, PDFs and historical reports. Assert a historical Paystack receipt still renders correctly, a verified BACHS receipt displays Bachs, and a manual sale works without an account.

- [ ] **6.** Update provider promises, fees, setup, metadata, receipts and FAQ copy. Explain money is credited to the connected account before bank payout. Keep WhatsApp and Instagram sharing and email links unchanged. Review hero video and poster visually, replace stale payment screens with an accurate labelled static preview if necessary. At 375px and desktop, walk all three purchase flows including owner-created bookings and a disabled merchant.

- [ ] **7. Verify** `yarn test src/components/public/payment-status.test.tsx src/server src/utils src/components/support` passes.
- [ ] **8. Commit** `git commit -m "feat: show accurate merchant readiness and payment status"` using the scoped commit procedure above.

### Task 13 — Prepare deployment, documentation and sandbox evidence

**Files**

Modify `.github/workflows/deploy.yml`, `deploy/README.md`, `.env.example`, `PRODUCT.md`, `BACKEND_PATTERNS.md`, `FRONTEND_PATTERNS_GUIDE.md`, `public/openapi.json` and `src/env.js`. Create `docs/bachs-operations.md`, `scripts/check-bachs-release.mjs`. Temporarily modify `src/app/api/business/mono-url/route.ts` and `src/app/mono/page.tsx`. Check `Dockerfile`, `compose.yaml` and `compose.production.yaml` for obsolete build settings.

**Interfaces**

Consume the exact environment names in Task 2 and POST /api/cron/payments. Produce a release check, rollback procedure, sandbox evidence matrix and generated API reference.

- [ ] **1. Add the failing check.**

```js
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
const workflow = readFileSync(".github/workflows/deploy.yml","utf8")
for (const key of ["BACHS_API_KEY","BACHS_WEBHOOK_SECRET","BACHS_ENV","BACHS_PLATFORM_FEE_BPS","BACHS_CHECKOUT_MODE"]) {
  assert.ok(workflow.includes("process.env." + key), key)
}
assert.ok(!workflow.includes("NEXT_PUBLIC_BACHS"))
```

- [ ] **2. Run** `node scripts/check-bachs-release.mjs`. Expect failure because deploy does not map Bachs configuration.

- [ ] **3.** Wire server secrets and configuration through both workflow environment and generated runtime env. Use separate sandbox/live credentials, origin and webhook endpoints. No public/build args for private keys. Verify PostgreSQL migration precedes application startup. Remove the obsolete Mono widget endpoints and package in Task 15. Until then return 410 for `src/app/api/business/mono-url/route.ts` and redirect `src/app/mono/page.tsx` to Settings. Disable all new legacy account creation.

- [ ] **4.** Document the authenticated scheduler with secret injection and an overlap-safe timeout. Monitor last successful batch, oldest pending, unmatched charges, payout failures, account restrictions, review counts and fee drift. Include owner support paths, replay procedure, key rotation, privacy and retention. Keep active API docs current via `yarn docs:generate`. Review the diff for private examples.

- [ ] **5.** Test two sandbox accounts, one individual and one company. Check `GET /v1/accounts/me` and Connect enabled. Configure events for connected accounts. Record sanitized pass/fail per scenario below. Use a staging-only deployment with test data. Sandbox cannot establish real review times or actual bank delivery.

| Exercise | Required result |
|---|---|
| Onboarding, expired link, verification regression | Legitimate owner can resume and collection stops on restriction |
| Slot, nightly, daily and owner booking | Saved terms, receipt and matching calendar entry |
| Pickup, delivery, sold-out option | One order, correct inventory and fee lines |
| Part-paid and fully paid invoice | Only available balance charged, no repeat receipt |
| Transfer, card, underpayment, cancellation | Correct gross, explicit fees, no false confirmation |
| Same event replay, two event types, multiple workers, stale signature | At most one fulfilment per charge, forged/stale request rejected |
| Worker outage, restart, late charge, disabled issuance | Recovery works while new checkout is off |
| Refund, dispute, payout failure | Review or payout status without a second sale |

- [ ] **6.** Force-add only the new runbook with `git add -f -- docs/bachs-operations.md` because this repository ignores new docs. Run `yarn prisma validate`, `yarn prisma generate`, `yarn typecheck`, `yarn test`, `yarn test:payments:integration`, `yarn lint`, `yarn build` and `git diff --check`. Run the existing assistant integration suite against its own dedicated test DB. Classify inherited failures, resolve regressions and record actual results. Do not claim a passed gate without evidence.

- [ ] **7. Verify** `node scripts/check-bachs-release.mjs` passes.
- [ ] **8. Commit** `git commit -m "chore: configure Bachs deployment and sandbox release checks"` using the scoped commit procedure above.


### Task 14 — Rehearse cutover, then run a separately authorised live pilot

**Files**

Create `scripts/bachs-gate.mjs` and `scripts/bachs-gate.test.mjs`. Update `docs/bachs-operations.md` with redacted evidence and dates. No production calls, charges, merchant outreach or credential changes are authorised by this document.

**Interfaces**

Export `mayExpand(evidence): boolean` for the offline checklist. Evidence fields below are required booleans or nonnegative integer counts. The check is advisory and cannot switch environments.

- [ ] **1. Add the failing check.**

```js
import test from "node:test"
import assert from "node:assert/strict"
import {mayExpand} from "./bachs-gate.mjs"
test("unknowns never pass", () => {
  assert.equal(mayExpand({}),false)
  assert.equal(mayExpand({sandbox:true,approved:true,payout:true,unmatched:1,duplicates:0,feeDrift:0}),false)
})
```

- [ ] **2. Run** `node --test scripts/bachs-gate.test.mjs`. Expect failure because there is no migration gate.

- [ ] **3.** Add a positive test and verify each missing field fails. Record actual evidence outside the repository if it contains merchant data.

```js
export function mayExpand(e) {
  return e.sandbox === true && e.approved === true && e.payout === true &&
    e.unmatched === 0 && e.duplicates === 0 && e.feeDrift === 0
}
```

- [ ] **4.** Before any release inventory legacy accounts, unconfirmed bookings, held orders, payable invoices with possible live links, outstanding settlements, reversals, disputes and recent callbacks. Combine local counts with provider records. Older invoice sessions may have no local attempt. Record a cutoff time and maintain a private drain ledger. Reconcile the existing percentage setting and investigate any reversed allocations. Take and restore-test an encrypted backup. Do not alter past amounts or migrate bank credentials.

```sql
SELECT count(*) FROM "Business" WHERE "paystackSubaccountCode" IS NOT NULL;
SELECT "method", count(*), sum("amount") FROM "Payment" GROUP BY "method";
SELECT count(*) FROM "Booking" WHERE "status" = 'PENDING';
SELECT count(*) FROM "Order" WHERE "status" = 'AWAITING_PAYMENT';
SELECT "currency", count(*), sum("total" - "amountPaid") FROM "Invoice"
 WHERE "status" IN ('SENT','PARTIALLY_PAID','OVERDUE') GROUP BY "currency";
```

Use the Payment count and sum as a data integrity check only. Do financial reconciliation per business and currency. When there is no historical traffic, document evidence for skipping the drain wait.

- [ ] **5.** If merchants are already live, schedule a disclosed collection pause before replacing initiation. Keep the legacy receiver active. Record unresolved legacy invoice IDs as blocking checkout attempts or quarantine their merchants outside the pilot. Never expand to all with an unresolved conflict. Honour existing links and prevent simultaneous legacy and Bachs attempts against the same outstanding balance until reconciled. Account for downtime in the release window. Verify approval for the access change before proceeding. For an empty installation leave mode off through the checks.

- [ ] **6.** With separate go-live authorisation, confirm business registration, live Connect entitlement, permissions, event delivery and approved fee disclosures. Deploy expanded schema and compatible release in off mode. Configure live webhook and scheduler. Onboard consenting pilot merchants through Settings, update only their reviewed enrolment flags, then set pilot. Confirm a small authorised charge per channel. Reconcile gross, fee, platform credit, merchant credit, payout fee and actual bank arrival against the provider. Check cancellation and refund handling. Test the previous release's callback against an outstanding test reference.

- [ ] **7.** Stop on any duplicate, missing fulfilment, ownership mismatch, payout discrepancy or persistent queue growth. Set mode off, restart processes that cache configuration, check a new checkout is refused and a signed pending event still completes. Keep event and effect consumers running. Restore only a compatible version with new issuance disabled. Never roll back money history or automatically re-enable Paystack.

- [ ] **8.** Advance to all only after the evidence gate passes, active merchants have reverified or have an agreed pause, and the operator accepts the rollout. Reconcile each cohort and report inactive merchants separately. Keep legacy callbacks until sessions, delayed transfers, refunds and disputes have a verified terminal disposition or an explicit continuing reconciliation process. Verify no new legacy sessions appear after cutoff.

- [ ] **9. Verify** `node --test scripts/bachs-gate.test.mjs` passes.
- [ ] **10. Commit** `git commit -m "docs: record migration rehearsal and payment release gates"` using the scoped commit procedure above.

### Task 15 — Retire legacy payment infrastructure after the drain

**Files**

Delete `src/backend/services/paystack/index.ts` and its tests, `src/app/api/webhooks/paystack/route.ts` and its tests, `src/backend/services/mono/index.ts`, `src/app/api/business/mono-url/route.ts`, `src/app/mono/page.tsx`, `src/hooks/use-mono-connect.ts` and `src/types/mono-connect.d.ts`. Modify `src/backend/services/{invoice,order}/payment.ts` and tests, `src/app/book/[slug]/done/page.tsx`, `src/env.js`, `.env.example`, `package.json`, `yarn.lock`, `.github/workflows/deploy.yml`, `deploy/README.md`, `scripts/check-bachs-release.mjs`, `docs/bachs-operations.md`, `public/openapi.json` and `prisma/schema.prisma`. Review `src/backend/admin/{registry.ts,__tests__/registry.test.ts}`.

**Interfaces**

Consume reconciled drain ledger from Task 14. End state has one online gateway, provider-specific historical labels and no new Paystack or Mono traffic.

- [ ] **1. Add the failing check.**

```js
import {existsSync} from "node:fs"
for (const path of ["src/app/api/webhooks/paystack/route.ts","src/backend/services/mono/index.ts",
  "src/backend/services/paystack/index.ts","src/hooks/use-mono-connect.ts"]) {
  assert.equal(existsSync(path), false, path)
}
assert.doesNotMatch(workflow, /PAYSTACK_|MONO_/)
```

- [ ] **2. Run** `node scripts/check-bachs-release.mjs`. Expect failure because legacy code is deliberately present during the drain.

- [ ] **3.** Before deletion, port still-relevant booking, invoice and order test cases to the Bachs and domain suites. Preserve the old booking done URL as a read-only redirect to its random public booking page after valid lookup. Remove legacy callback forwarding, initialization, provider types, mocks and API references. Require checkout request keys on the four routes in Task 7 after checking client adoption. Verify older in-flight sessions do not need a key to finish. Remove test cases that require the deleted legacy handler only after porting the domain and cross-provider history assertions. Remove @mono.co/connect.js with `yarn remove @mono.co/connect.js`. Regenerate docs and review dependency changes.

- [ ] **4.** After operator confirmation retire the legacy webhook registration and revoke credentials. Remove all legacy build and runtime mappings. Keep historical Payment.method, Receipt.paymentMethod, references and labels. Never edit applied migrations. Keep sensitive legacy columns inaccessible until archive and retention approval. Only after that approval create a separate reviewed `bachs_contract` migration removing unused Business settlementBank, settlementAccount, settlementAccountName, monoAccountId and paystackSubaccountCode fields. Test a restored copy before deployment. If retention is required, record an owner and review date instead of dropping data.

- [ ] **5.** Verify no old provider endpoint, network request or runtime variable remains. Audit these results manually. Accept only immutable historical examples, offline test fixtures and historical display labels.

```sh
rg -n -i 'paystack|@mono.co|monoCode|monoAccountId|MONO_|stripe' src public/openapi.json .github/workflows/deploy.yml deploy/README.md .env.example package.json
yarn prisma validate
yarn prisma generate
yarn typecheck
yarn test
yarn test:payments:integration
yarn lint
yarn build
git diff --check
```

Reopen an old receipt, paid order, confirmed booking and part-paid invoice. Check that historical totals and links survive. Test a new payment on the old invoice only after its previous session is reconciled. Confirm WhatsApp sharing, receipt PDF, owner notices, offline transfer entry and real payout reconciliation.

- [ ] **6. Verify** `node scripts/check-bachs-release.mjs` passes.
- [ ] **7. Commit** `git commit -m "chore: retire legacy payment and bank linking integrations"` using the scoped commit procedure above.

## Acceptance record

For each phase record the date, commit, environment, test command and result, unresolved findings and reviewer. Keep names, account IDs, raw event bodies and financial exports outside Git. Technical acceptance requires Tasks 1–13 and the sandbox matrix. Operational acceptance requires live evidence for Task 14. Retirement requires Task 15. A green unit suite alone cannot establish merchant approval or settlement.

The implementation ends with Bachs handling all new online payments and merchant verification. Sara continues to own its records, receipts, customer links, stock and calendar. Offline collection remains available while online collection is paused.
