# Sara Owner Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Help an owner collect an outstanding balance and decide what needs attention today across WhatsApp, Instagram and the web.

**Architecture:** Share server-side invoice eligibility and ranking rules between the existing chat dispatcher and dashboard. Reuse the authenticated invoice screen for edits and manual payments. Keep the staged assistant separate from guided actions.

**Tech Stack:** TypeScript, Prisma Decimal, Next.js, Zod, React, TanStack Query, Vitest.

**Spec:** [Clerzo findings applied to Sara](../specs/2026-12-28-clerzo-to-sara-design.md). Read the [priorities](../../_summary.md) and [comparison](../../clerzo.md).

## Global Constraints

- Apply the shared spec, `AGENTS.md`, `CLAUDE.md`, `PRODUCT.md` and `DESIGN.md`. Read `FRONTEND_PATTERNS_GUIDE.md` and `BACKEND_PATTERNS.md` before changing their respective layers. Use existing Tailwind tokens, `cn()` and primitives. Test 375 × 812, desktop, keyboard and reduced motion.
- Keep the numbered menu and **Start on WhatsApp**. Customers use browser pages. Owners decide what to share. No customer WhatsApp sends. No claims about unverified performance, profit, fees, AI availability or settlement.
- For product APIs use `withMiddleware<Body, Path, Query>` with all three slots explicit, `null` for unused slots, validator output types, matching middleware and validated fields. Preserve authentication, envelopes, redacted logs and actual service return types. Never cast response data.
- Use Node 24.15.0, `yarn install --frozen-lockfile` and `yarn prisma generate`. Record baseline `yarn test` and `yarn typecheck`. Use local fixtures and isolated test databases. Staging, outreach, publication, live charging and deployment require separate authorisation. Pushes to main deploy.
- Paths are relative to the repo root. In test excerpts import the named exports and Vitest helpers. Each additional case gets its own red and green run. Stage only listed changes with `git add --`. For new ignored docs use `git add -f --` with the exact path. Inspect `git diff --cached --check` and the staged diff. Use the single subject below and verify `git log -1 --format=fuller` after every commit. Set identity once in the execution shell.

```sh
export GIT_AUTHOR_NAME=jefedcreator GIT_COMMITTER_NAME=jefedcreator
export GIT_AUTHOR_EMAIL=jefedcreator@users.noreply.github.com
export GIT_COMMITTER_EMAIL=jefedcreator@users.noreply.github.com
```

## File map and order

B1–B3 own `src/backend/services/invoice/`, the dashboard, invoice UI and numbered chat. B4–B5 add one ranked suggestion and clarify summary values. B6 is separately gated assistant work. Use the [payment migration](./2026-12-28-bachs-payments.md) as the owner of provider readiness, status and duplicate-charge handling.

---

### Task 1 — Compute a fresh balance and local due date once

**Files**

Create `src/backend/services/invoice/follow-up.ts` and `follow-up.test.ts`. Modify `src/server/documents.ts` and `src/server/documents.test.ts` to share the current public eligibility predicate. Reuse `src/backend/services/assistant/clock.ts`, `src/server/share.ts` and `src/backend/services/dashboard/index.ts`.

**Interfaces**

Export `daysLate(dueAt: Date | null, now: Date): number | null`, `balanceOf(total: Prisma.Decimal, paid: Prisma.Decimal): Prisma.Decimal` and `readFollowUp(businessId: string, slug: string, now: Date)`. Return a discriminated result with kind ready, settled, void, unavailable or checking. Unknown and foreign slugs receive the same 404.

- [ ] **1. Add a failing check.**

```ts
it("rolls overdue at Lagos midnight and ignores missing due dates", () => {
  const now = new Date("2026-12-27T23:00:00Z")
  expect(daysLate(new Date("2026-12-25T00:00:00Z"),now)).toBe(3)
  expect(daysLate(null,now)).toBeNull()
  expect(daysLate(now,now)).toBe(0)
  expect(balanceOf(new Prisma.Decimal("25000"),new Prisma.Decimal("10000")).toFixed(2)).toBe("15000.00")
})
```

- [ ] **2. Run** `yarn test src/backend/services/invoice/follow-up.test.ts src/server/documents.test.ts`. Expect failure because no common balance helper exists.

- [ ] **3.** Use lagosDay from the existing clock. Compare dates as calendar days. Display due today and future dates using dueAt separately.

```ts
export function daysLate(dueAt: Date | null, now: Date) {
  if (!dueAt) return null
  const day = (d: Date) => Date.parse(lagosDay(d) + "T00:00:00Z")
  return Math.max(0,(day(now)-day(dueAt))/86400000)
}
export function balanceOf(total: Prisma.Decimal, paid: Prisma.Decimal) {
  return Prisma.Decimal.max(0,total.minus(paid))
}
```

- [ ] **4.** Load by businessId and slug together. Select only invoiceNumber, clientName, publicId, total, amountPaid, dueAt, status, updatedAt, currency and relevant receipt public IDs. Read payment readiness via the same server function as the customer document. Bind to the Bachs readiness and pending-attempt checks when available. Keep provider details server-side.

- [ ] **5.** Only SENT, PARTIALLY_PAID and OVERDUE with positive balance and a usable payment page can produce ready. Return the exact gross, amount paid, outstanding, dueAt, daysLate, customer name, invoice number, version based on updatedAt and publicLink('invoice', publicId). Do not use the PDF url. For settled return the receipt link if present. Hold actions during unresolved checkout, void or missing setup. Test future, undated, overpaid, disabled merchant, processing, void, changed amount and another tenant.

- [ ] **6. Verify** `yarn test src/backend/services/invoice/follow-up.test.ts src/server/documents.test.ts` passes.
- [ ] **7. Commit** `git commit -m "feat: share current invoice balances and reminder eligibility"` following the scoped procedure above.

### Task 2 — Offer an editable reminder from Today and Invoices

**Files**

Create `src/app/api/invoices/[slug]/follow-up/route.ts` and `route.test.ts`, `src/components/invoices/follow-up-dialog.tsx` and `src/utils/reminder.ts` with `reminder.test.ts`. Modify `src/utils/api.ts`, `src/types/index.ts`, `src/components/dashboard/dashboard-page-client.tsx`, `src/components/invoices/{invoice-row,invoices-page-client}.tsx` and `src/components/invoices/invoice-row.test.tsx`.

**Interfaces**

Use B1 readFollowUp and export `reminderText(name: string, number: string, paid: string | null, left: string, link: string): string`. Client API `api.invoices.followUp(slug: string)` reads the authenticated GET. Derive data from `Awaited<ReturnType<typeof readFollowUp>>`.

- [ ] **1. Add a failing check.**

```ts
it("prepares the remaining balance for owner review", () => {
  const link = "https://example.test/invoices/public1"
  const draft = reminderText("Kemi","INV-1039","NGN 10,000","NGN 15,000",link)
  expect(draft).toContain("NGN 15,000")
  expect(draft.endsWith(link)).toBe(true)
  expect(reminderText("Kemi","INV-1039",null,"NGN 25,000",link)).not.toContain("thank you")
})
```

- [ ] **2. Run** `yarn test src/utils/reminder.test.ts src/app/api/invoices src/components/invoices`. Expect failure because the reminder formatter and route are missing.

- [ ] **3.** Reuse slugParamValidator, authMiddleware and pathParamValidatorMiddleware in order. Guard missing businesses, use the existing error envelope, return Cache-Control private, no-store. Test 401, invalid slug, a foreign owner, changed balance and no private provider data.

```ts
type Path = z.output<typeof slugParamValidator>
export const GET = withMiddleware<null,Path,null>(async request => {
  const business = request.user!.business
  if (!business) throw new NotFoundException("Business not found")
  const data = await readFollowUp(business.id,request.params!.slug,new Date())
  return NextResponse.json({status:200,message:"Invoice checked",data},
    {headers:{"Cache-Control":"private, no-store"}})
},[authMiddleware,pathParamValidatorMiddleware(slugParamValidator)])
```

- [ ] **4.** Use formatMoney with the actual invoice currency. Provide editable greeting and wording. Keep the amount and current link in a locked final line. Compose the complete draft from the approved text and those fields.

```ts
export function reminderText(name:string, number:string, paid:string|null, left:string, link:string) {
  const greeting = paid ? "Hi "+name+", thank you for "+paid+"." : "Hi "+name+","
  return greeting+" The balance on "+number+" is "+left+". You can pay here "+link
}
```

- [ ] **5.** Add Prepare reminder beside the outstanding amount on Today and the existing invoice card. Retain Open invoice, PDF and Record payment with distinct labels. Fetch on open. Before sharing refetch the invoice and compare version, status and balance. If changed, invalidate the draft and show the updated state. Offer an explicit second tap on the refreshed text for native sharing or copying. Do not call a payment mutation when opening, dismissing or sharing.

- [ ] **6.** Handle denied clipboard, native share cancellation and offline state. Allow manual selection only of a freshly checked draft. Invalidate dashboard and invoice queries on changed status and refetch on focus after online payments. If settled, remove the task and offer the existing receipt if available. Test focus return, rapid taps and closing without a write. Count a prepared or copied draft only for the observed operation.

- [ ] **7. Verify** `yarn test src/utils/reminder.test.ts src/app/api/invoices src/components/invoices` passes.
- [ ] **8. Commit** `git commit -m "feat: let owners review and share outstanding invoice reminders"` following the scoped procedure above.

### Task 3 — Extend menu 4 safely on both chat channels

**Files**

Modify `src/backend/services/messaging/engine/index.ts`, `src/backend/services/messaging/dispatch/index.ts` and their `index.test.ts` files. Create `src/backend/services/messaging/engine/unpaid.ts` and `unpaid.test.ts`. Modify `src/app/(app)/invoices/page.tsx` and `src/components/invoices/invoices-page-client.tsx`. Preserve `src/utils/menu.ts` numbering.

**Interfaces**

Export `pickedSlug(slugs: string[], reply: string): string | null`. Store only invoice slugs and the selected slug in the corresponding ChatSession context. Reuse B1 and B2.

- [ ] **1. Add a failing check.**

```ts
it("maps menu replies to the exact listed invoice", () => {
  expect(pickedSlug(["b","a"],"2")).toBe("a")
  for (const answer of ["0","3","2x","1.5",""]) expect(pickedSlug(["a","b"],answer)).toBeNull()
})
```

- [ ] **2. Run** `yarn test src/backend/services/messaging/engine src/backend/services/messaging/dispatch src/utils/menu.test.ts`. Expect failure because unpaid selection is missing.

- [ ] **3.** Replace the terminal UNPAID response with the numbered list. Reuse unpaidInvoices for the oldest ten, disclose truncation and link to the authenticated unpaid list. Empty results return MAIN_MENU. Extend Draft with unpaidSlugs and selectedInvoiceSlug. Validate stored context before use.

```ts
export function pickedSlug(slugs: string[], reply: string) {
  const value = reply.trim()
  return /^[1-9]\d*$/.test(value) ? slugs[Number(value)-1] ?? null : null
}
```

- [ ] **4.** Implement explicit states inside the current route switch. Fetch B1 again on every selection. Scope every read to the linked business. Avoid saving text or payment links in context.

```text
MAIN_MENU → 4 → UNPAID_PICK
UNPAID_PICK → valid number → UNPAID_ACTION
UNPAID_ACTION → 1 → owner-only draft and authenticated edit link
UNPAID_ACTION → 2 → current customer invoice page
UNPAID_ACTION → 3 → authenticated owner review screen
menu / 0 / cancel → existing reset logic
```

Show invoice number, total, paid, outstanding and local lateness. Invalid input repeats available choices. Stale sessions and deleted or paid invoices must return safe instructions. Preserve the assistant's existing exact approval, cancellation and clarification precedence.

- [ ] **5.** Build fixed-origin links to /invoices?focus=<encoded slug>&action=reminder or action=record. Validate the action allowlist and slug. Resolve by owner independently of the current page of results, preserve the safe sign-in return and open the existing dialog. Record only after explicit review and submission via PaymentModal. No mutation from a GET, chat selection or link preview.

- [ ] **6.** Extend both channel tests for a partially paid Kemi invoice, newly settled balance, invalid or expired choice, replayed message ID, accidental yes, another merchant, missing payment setup, active assistant draft, menu restoration and no customer sends. Assert services, products and both still expose their original slots 5–7.

- [ ] **7. Verify** `yarn test src/backend/services/messaging/engine src/backend/services/messaging/dispatch src/utils/menu.test.ts` passes.
- [ ] **8. Commit** `git commit -m "feat: add owner-controlled collections to the numbered chat menu"` following the scoped procedure above.


### Task 4 — Show one explainable next action in Today and menu 6

**Files**

Create `src/backend/services/dashboard/next-action.ts` and `next-action.test.ts`. Modify `src/backend/services/dashboard/index.ts` and its tests, `src/types/index.ts`, `src/components/dashboard/dashboard-page-client.tsx`, `src/backend/services/messaging/dispatch/index.ts` and its tests. Verify `src/server/dashboard.ts` and `src/app/api/dashboard/route.ts` still return the same data. Modify `src/components/{bookings/bookings-page-client,orders/orders-page-client,products/products-page-client}.tsx` for focused records.

**Interfaces**

Export `chooseAction(rows: Candidate[], dismissed?: string): Candidate | null`. Add `dashboardService.nextAction(businessId: string, now: Date): Promise<Candidate | null>` and `DashboardData.nextAction`. Menu 6 and Today consume that exact result.

- [ ] **1. Add a failing check.**

```ts
it("prioritises near bookings over balances and stock", () => {
  const rows: Candidate[] = [
    {key:"s",kind:"stock",at:1,label:"Two left",href:"/products"},
    {key:"b",kind:"booking",at:7,label:"Starts soon",href:"/bookings"},
    {key:"i",kind:"invoice",at:2,label:"Overdue",href:"/invoices"}
  ]
  expect(chooseAction(rows)?.key).toBe("b")
  expect(chooseAction(rows,"b")?.key).toBe("i")
  expect(chooseAction([])).toBeNull()
})
```

- [ ] **2. Run** `yarn test src/backend/services/dashboard src/backend/services/messaging/dispatch`. Expect failure because ranking is undefined.

- [ ] **3.** Use shared candidate types in src/types/index.ts and a deterministic sort. The following order and 60-minute window are initial product hypotheses.

```ts
export type Candidate = {
  key:string, kind:"booking"|"order"|"invoice"|"stock", at:number, label:string, href:string
}
const priority = {booking:0, order:1, invoice:2, stock:3}
export function chooseAction(rows:Candidate[], dismissed?:string) {
  return rows.filter(row => row.key !== dismissed).sort((a,b) =>
    priority[a.kind]-priority[b.kind] || a.at-b.at || a.key.localeCompare(b.key))[0] ?? null
}
```

- [ ] **4.** Build candidates before applying display limits. Query bookingsInRange for confirmed events starting within the next hour, paid open orders with paidAt before today's Lagos midnight, unpaid invoices with positive balances due before today and active tracked low-stock options. Include pickup, check-in, checkout and return where applicable. Use due date, event time, paid time and stock quantity respectively for within-kind ordering. Break ties by stable scoped key. Verify B1 before offering any reminder.

- [ ] **5.** Use the appropriate owner page with an encoded focus value and resolve the selected record under the signed-in business even when outside the list page. Show the evidence in the label. Example wording is “INV-1039 has NGN 15,000 left, due 25 Dec.” Never link to a PDF for collection. Menu 6 appends the same action and authenticated URL. Leave standalone summary totals intact.

- [ ] **6.** Offer Hide for today on the web. Store only the scoped candidate key and Lagos day locally and suppress that card until day rollover or the underlying version changes. Do not promise cross-device dismissal. Keep menu 6 read-only. Validate empty states, confirmed versus pending, midnight crossover, orders paid today, paused and made-to-order stock, no cross-tenant data and prompt disappearance after completion.

- [ ] **7. Verify** `yarn test src/backend/services/dashboard src/backend/services/messaging/dispatch` passes.
- [ ] **8. Commit** `git commit -m "feat: prioritise one verifiable action in daily summaries"` following the scoped procedure above.

### Task 5 — Distinguish money received from item estimates

**Files**

Modify `src/backend/services/dashboard/index.ts` and `index.test.ts`, `src/components/dashboard/{dashboard-page-client,revenue-bars}.tsx`, `src/backend/services/messaging/dispatch/index.ts` and `src/backend/services/assistant/tools/reads.ts` with existing tests. Add `src/backend/services/dashboard/comparison.ts` and `comparison.test.ts`. Update `src/types/index.ts` and `PRODUCT.md`.

**Interfaces**

Use summaryForPeriod for receipts and payments, lagosDay and periodRange for boundaries. Export `priorWindow(range: PeriodRange): PeriodRange`. Return previous and current totals only when comparable.

- [ ] **1. Add a failing check.**

```ts
it("compares the same elapsed part of the prior Lagos week", () => {
  const from = new Date("2026-12-27T23:00:00Z")
  const to = new Date("2026-12-28T11:00:00Z")
  expect(priorWindow({from,to}).to.toISOString()).toBe("2026-12-21T11:00:00.000Z")
})
```

- [ ] **2. Run** `yarn test src/backend/services/dashboard src/backend/services/assistant/tools src/backend/services/messaging/dispatch`. Expect failure because priorWindow is missing.

- [ ] **3.** Clamp current week at now. Subtract seven Lagos days from each boundary. Test a year boundary and a zero prior total.

```ts
export function priorWindow(range:PeriodRange):PeriodRange {
  const earlier = (value:Date) => new Date(value.getTime()-7*86400000)
  return {from:earlier(range.from),to:earlier(range.to)}
}
```

- [ ] **4.** Use payments once and only standalone receipts where paymentId is null. Check historical currency via linked invoice, receipt or order. Payment lacks its own currency. Exclude unresolved or mixed-currency comparisons with an explicit unavailable state. Avoid collapsing multiple unpaid currencies into one value. Never infer historical receipts from today's catalog price. Test a price change, product invoice plus order, partial settlement, standalone receipt and a payment-linked receipt.

- [ ] **5.** Label item breakdown as estimated activity when based on current service price. Display ‘Money received’ with date range and actual gross values. No profit or net claim. If prior is zero display the two values without a percentage. Keep marketing and chat labels consistent. Verify current-day totals remain visible when comparison is unavailable.

- [ ] **6. Verify** `yarn test src/backend/services/dashboard src/backend/services/assistant/tools src/backend/services/messaging/dispatch` passes.
- [ ] **7. Commit** `git commit -m "fix: distinguish receipts from estimated item values"` following the scoped procedure above.

### Task 6 — Make assistant entry, voice and approval clear after release verification

**Files**

Modify `src/components/app-chrome.tsx`, `src/components/assistant/{assistant-panel,message-list,voice-status,draft-card}.tsx`, `src/components/assistant/{message-list,draft-card}.test.tsx` and `src/components/landing/landing-page.tsx` only after release. Create `src/utils/assistant-examples.ts` and `assistant-examples.test.ts`. Update `docs/assistant-operations.md` and `PRODUCT.md` with verified evidence.

**Interfaces**

Pass BusinessSells from the app chrome to AssistantPanel. Export `examplesFor(sells: BusinessSells): string[]`. Reuse existing setText, useVoiceRecorder and explicit draft actions.

- [ ] **1. Add a failing check.**

```ts
it("uses supported business tasks", () => {
  expect(examplesFor("PRODUCTS")).toContain("Which orders should I send out?")
  expect(examplesFor("SERVICES")).not.toContain("Which orders should I send out?")
  expect(examplesFor("BOTH")).toContain("What bookings do I have today?")
})
```

- [ ] **2. Run** `yarn test src/utils/assistant-examples.test.ts src/components/assistant`. Expect failure because the business-specific examples are missing.

- [ ] **3.** Implement suggestions behind the release boundary. Clicking one sets text and focuses the existing field. Preserve existing unsent text and disable suggestion replacement while recording or processing. Do not trigger a request on selection.

```ts
export function examplesFor(sells:BusinessSells) {
  return ["Which invoices are unpaid?",
    ...(sells==="PRODUCTS" ? [] : ["What bookings do I have today?"]),
    ...(sells==="SERVICES" ? [] : ["Which orders should I send out?"])]
}
```

- [ ] **4.** Retain VoiceStatus and keyboard cancellation. Add elapsed recording feedback and a clear stop/discard state without retaining audio. Keep typing available if the mic is denied. Show the approved data-use explanation before sending a first request. Explain voice-to-text and text processing, what can be shared with the provider, retention and the numbered-menu alternative. Block public voice promotion until the actual data notice, device tests, provider checks and channel checks in assistant-operations are complete.

- [ ] **5.** Show the captured details, correction, replacement draft and explicit approval. Use action-specific web labels such as Create invoice when the owner still needs to share the link. Preserve the existing typed chat commands and strict approval semantics. Test no automatic write, no approval from voice, stale replacement, price change, duplicate tap and an unavailable provider.

- [ ] **6.** Run yarn eval:assistant on local fixtures, yarn test, yarn typecheck, yarn lint and yarn build. Use only the isolated integration database for yarn test:assistant:integration. Keep paid live evaluation and real channel acceptance separate. Compare invoice completion time, corrections, abandonment and unintended writes per C2. Any unintended write blocks release. If evidence fails, retain the guided experience and existing marketing.

- [ ] **7. Verify** `yarn test src/utils/assistant-examples.test.ts src/components/assistant` passes.
- [ ] **8. Commit** `git commit -m "feat: add editable assistant starters and clearer recording feedback"` following the scoped procedure above.
