# Sara First Sale Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an owner see and try a coherent booking, product or invoice example before setting up payments, then share one real link when ready.

**Architecture:** Use one pure example model for server-rendered evidence and a read-only walkthrough. Keep setup paths in the existing owner surfaces and route payment setup through the Bachs work.

**Tech Stack:** Next.js App Router, React, Tailwind, TanStack Query, TypeScript, Vitest and react-dom/server.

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

A1 owns `src/components/landing/` and payment disclosures. A2–A3 add `src/utils/sale-example.ts` and `src/app/preview/page.tsx`. A4–A5 connect the existing owner pages and verify the journey. A1–A3 ship independently of provider activation. A4–A5 use the [Bachs readiness contract](./2026-12-28-bachs-payments.md).

---

### Task 1 — Remove unsubstantiated proof and make costs reachable

**Files**

Modify `src/components/landing/landing-page.tsx`, `src/components/landing/landing-nav.tsx`, `src/components/support/support-content.ts`, `src/app/api/business/route.ts` and its `route.test.ts` if sensitive logging remains. Create `src/components/landing/landing-page.test.tsx`. Update `PRODUCT.md`.

**Interfaces**

Keep LandingPage and LANDING_FAQ. Use supportMailto from `src/utils/support.ts`. Retain #pricing on an always visible section.

- [ ] **1. Add a failing check.**

```tsx
import { renderToStaticMarkup } from "react-dom/server"
it("shows the cost answer without sample traction", () => {
  const html = renderToStaticMarkup(<LandingPage />)
  expect(html).not.toMatch(/48\.2M|3,100\+|&lt;5s|Pricing details go here/)
  expect(html).toContain('<section id="pricing"')
  expect(html).toContain("mailto:support@interacti.xyz")
})
```

- [ ] **2. Run** `yarn test src/components/landing/landing-page.test.tsx src/app/api/business/route.test.ts`. Expect failure because the Stats strip and unfinished pricing answer render.

- [ ] **3.** Remove the whole STATS section and its constants. Replace the collapsed pricing item, preserve a single pricing anchor and add a nearby text link from the hero. Show the unconfirmed state until commercial terms are approved. Avoid free or instant-payment promises.

- [ ] **4.** Render the interim answer using existing landing typography. Retain support contact when published terms replace it.

```tsx
<section id="pricing" aria-labelledby="cost-heading">
  <h2 id="cost-heading">What does Sara cost?</h2>
  <p>Pricing is being confirmed. Ask about fees before you set up payments.</p>
  <a href={supportMailto("Sara support")}>Ask about fees</a>
</section>
```

The approved version must disclose subscription, processing charge, Sara fee, any separate payout fee, fee payer and an example net receipt. C1 validates the arithmetic against signed-off evidence.

- [ ] **5.** Audit account creation for console output of monoCode, account details and raw provider errors. Delete these statements where present. Exercise successful and rejected setup with fake sentinel strings and a console spy. Assert no sentinel reaches logs or a failure envelope. Keep the covered change when merging Bachs task 5.

- [ ] **6.** Replace the three-message promise with the actual sequence of WhatsApp message, one-time sign-in, business profile, chat connection and payment verification. Match the deployed order. Describe optional verification only after the decoupled flow exists. Check pricing from both nav layouts and keyboard focus below the sticky header.

- [ ] **7. Verify** `yarn test src/components/landing/landing-page.test.tsx src/app/api/business/route.test.ts` passes.
- [ ] **8. Commit** `git commit -m "fix: remove sample traction and explain payment setup"` following the scoped procedure above.

### Task 2 — Put the transaction result above the partner row

**Files**

Create `src/utils/sale-example.ts`, `src/utils/sale-example.test.ts`, `src/components/landing/sale-example.tsx` and `src/components/landing/sale-example.test.tsx`. Modify `src/app/page.tsx`, `src/utils/metadata.ts`, `src/components/landing/{landing-page,landing-nav,hero-demo}.tsx` and the test from A1.

**Interfaces**

Export `example(kind: ExampleKind)` and `ExampleKind = 'booking' | 'product' | 'invoice'`. Derive all customer and owner totals from the same fictional input.

- [ ] **1. Add a failing check.**

```ts
it("shows the same sale on both sides", () => {
  expect(example("invoice").balance).toBe(15000)
  expect(example("product").stockAfter).toBe(2)
  expect(example("booking").total).toBe(25000)
})
```

- [ ] **2. Run** `yarn test src/utils/sale-example.test.ts src/components/landing`. Expect failure because the example model is missing.

- [ ] **3.** Implement the fixture. Use integer naira here only. Calculate the balance before payment and the receipt after payment separately.

```ts
export type ExampleKind = "booking" | "product" | "invoice"
const examples = {
  booking: {item:"Knotless braids", total:25000, paid:0, stock:null},
  product: {item:"18-inch wig", total:45000, paid:0, stock:3},
  invoice: {item:"Bridal makeup", total:25000, paid:10000, stock:null}
}
export function example(kind: ExampleKind) {
  const row = examples[kind]
  return {...row, kind, owner:"Tobi Beauty", customer:"Kemi", balance:row.total-row.paid,
    stockAfter:row.stock === null ? null : row.stock-1}
}
```

- [ ] **4.** Use the primary promise from the [brief](../../_summary.md#what-the-first-screen-could-say) for the candidate, “Turn WhatsApp enquiries into paid bookings and orders.” The control keeps “Your whole business, one chat away.” Both variants use the truthful disclosures from A1. For C3, read a fixed pitch from the page's awaited searchParams. Map `control` and `candidate` to the two headlines above. Default missing or invalid values to control for the study. For the later segment tests use `booking` for “Let clients book and pay while you work.” and `product` for “Send the product link. Know exactly what to pack.” Test repeated parameters and unknown values. Keep pitch assignment independent of the example switch. Accept only the three example kinds. Default to booking. Add buttons “I take bookings” and “I sell products” with aria-pressed. The invoice section opens the third example. Preserve both paths for hybrid owners.

- [ ] **5.** Show a compact Example result before Works with. Booking shows an available slot, receipt and confirmed appointment. Product shows the option, pickup, stock 3 → 2 and New order. Invoice shows NGN 10,000 received, NGN 15,000 remaining and a final NGN 15,000 receipt. Use formatMoney for UI amounts. Clearly separate each state. Update heading, metadata, social description and navigation to mention both appointments and product orders.

- [ ] **6.** Keep the WhatsApp CTA visible and the booking secondary link working. Make the existing recording tap-to-play with a labelled static poster. Treat the older recording as a separate example. Hide it if the payment or provider wording is obsolete. Verify a meaningful result is readable at 375 × 812 without waiting for video, also when scripts or autoplay are unavailable.

- [ ] **7. Verify** `yarn test src/utils/sale-example.test.ts src/components/landing` passes.
- [ ] **8. Commit** `git commit -m "feat: demonstrate paid appointments and orders on the first screen"` following the scoped procedure above.

### Task 3 — Offer a safe preview without an account

**Files**

Create `src/app/preview/page.tsx`, `src/components/landing/sale-preview.tsx` and `src/components/landing/sale-preview.test.tsx`. Modify `src/utils/sale-example.ts`, `src/components/landing/landing-page.tsx`, `src/components/landing/whats-app-chat.tsx` and remove `src/components/landing/copy-link-button.tsx` if unused.

**Interfaces**

Consume A2 example. Export `SalePreview({kind}: {kind: ExampleKind})` from the client component and `previewKind(value: unknown): ExampleKind` from `src/utils/sale-example.ts` for the server page. URL is /preview?kind=booking, product or invoice.

- [ ] **1. Add a failing check.**

```tsx
it.each(["booking","product","invoice"])("isolates %s from checkout", value => {
  const html = renderToStaticMarkup(<SalePreview kind={previewKind(value)} />)
  expect(html).toContain("Example only")
  expect(html).not.toMatch(/<form|href="[^"]*(checkout|\/api\/|\/invoices\/|\/book\/)/)
})
```

- [ ] **2. Run** `yarn test src/components/landing/sale-preview.test.tsx`. Expect failure because the preview component is missing.

- [ ] **3.** Read awaited searchParams server-side and set robots noindex. Ignore unrecognized values. Use local state to switch between customer and owner views, with the initial customer view rendered server-side.

```ts
export function previewKind(value: unknown): ExampleKind {
  return value === "product" || value === "invoice" ? value : "booking"
}
```

- [ ] **4.** Replace sample clipboard actions and realistic external example URLs with labelled internal preview links. Show “Example only · No money will move.” Use “See the result” for the simulation. Disable any decorative payment button and keep real signup outside the example. Include Back to Sara and the existing Start on WhatsApp destination.

- [ ] **5.** Test signed-out direct navigation, reload, invalid kind, reduced motion and tab order. Inspect network traffic for all three paths. Expect zero collection calls, cookies containing customer data, uploads, bookings, emails, chat sends or payment event counts. Count preview interactions only as demo events.

- [ ] **6. Verify** `yarn test src/components/landing/sale-preview.test.tsx` passes.
- [ ] **7. Commit** `git commit -m "feat: add read-only sale previews before signup"` following the scoped procedure above.

### Task 4 — Resume the owner’s chosen task after setup

**Files**

Create `src/utils/first-sale.ts`, `src/utils/first-sale.test.ts` and `src/components/dashboard/first-sale.tsx`. Modify `src/components/onboarding/onboarding-client.tsx`, `src/components/link/link-chat-client.tsx`, `src/components/dashboard/dashboard-page-client.tsx` and `src/components/settings/settings-page-client.tsx`.

**Interfaces**

Consume BusinessSells, profile.isPaymentReady and the existing safeNextPath. Export `firstTasks(sells: BusinessSells): ExampleKind[]`. Use the verified business mode after login. No assumption that browser storage survives a WhatsApp handoff.

- [ ] **1. Add a failing check.**

```ts
it("offers both tasks and a custom invoice", () => {
  expect(firstTasks("BOTH")).toEqual(["booking","product","invoice"])
  expect(firstTasks("PRODUCTS")).not.toContain("booking")
  expect(firstTasks("SERVICES")).not.toContain("product")
})
```

- [ ] **2. Run** `yarn test src/utils/first-sale.test.ts`. Expect failure because there is no action selector.

- [ ] **3.** Keep chat linking first when next points to /link. Leave the owner a Dashboard path on successful linking. Present “What would you like to do first?” only for incomplete setup. Avoid guessing the choice from the marketing URL.

```ts
export function firstTasks(sells: BusinessSells): ExampleKind[] {
  if (sells === "SERVICES") return ["booking","invoice"]
  if (sells === "PRODUCTS") return ["product","invoice"]
  return ["booking","product","invoice"]
}
```

- [ ] **4.** Retain only the selected kind in session storage scoped to the signed-in business. Clear on completion or sign-out. Do not store the chat token, hosted verification URL, customer details or bank data. Resume from saved services, products and fulfilment preferences after a reload. If storage is unavailable, offer task selection again.

- [ ] **5.** Use Settings for payment setup and existing verification state. Users can finish profiles, view examples or record offline money while waiting. Explain what remains and allow retry. Do not display a payable status from a redirect. Test an existing unverified owner, a newly linked owner, a mode change and an expired onboarding link.

- [ ] **6. Verify** `yarn test src/utils/first-sale.test.ts` passes.
- [ ] **7. Commit** `git commit -m "feat: resume first sale setup from the owner dashboard"` following the scoped procedure above.

### Task 5 — Get to one usable link and verify the handoff

**Files**

Modify `src/components/services/{services-page-client,service-modal}.tsx`, `src/components/products/{products-page-client,product-modal}.tsx`, `src/components/settings/{hours-section,selling-section}.tsx`, `src/components/invoices/invoices-page-client.tsx` and `src/components/dashboard/first-sale.tsx`. Extend `src/utils/first-sale.ts` and its test. Create `docs/first-sale-acceptance.md`.

**Interfaces**

Export `canShareForPayment(ready: boolean, valid: boolean): boolean`. Reuse existing service/product creation, invoice composer and publicLink, serviceLink and productLink from `src/server/share.ts` on the server. Use client-safe path builders on the client.

- [ ] **1. Add a failing check.**

```ts
it("requires both a usable resource and financial readiness", () => {
  expect(canShareForPayment(false,true)).toBe(false)
  expect(canShareForPayment(true,false)).toBe(false)
  expect(canShareForPayment(true,true)).toBe(true)
})
```

- [ ] **2. Run** `yarn test src/utils/first-sale.test.ts src/utils/selling.test.ts src/server/documents.test.ts`. Expect failure because the eligibility helper is absent.

- [ ] **3.** Implement `export const canShareForPayment = (ready: boolean, valid: boolean) => ready && valid`. Use the server's current public resource eligibility. Preserve access to nonpayable invoice copies. An honest unpaid document remains useful without online collection.

- [ ] **4.** Service path opens the existing service form, captures name, price and duration, then links to hours if unavailable. Check a real available slot before the paid-link success state. Product path captures name, price, option and sellable stock or made-to-order status. Offer pickup or delivery setup when neither is configured. Invoice path uses /invoices?compose=1 and a custom line without a catalog entry. Require an issued, unpaid invoice for online payment.

- [ ] **5.** Finish with customer preview and copy/share controls. Keep the owner in control. Deep-link to the missing step rather than repeating onboarding. Verify signup → link chat → configure → preview → share at 375px in each business mode with fake records. Include interrupted verification and denied clipboard. Record steps, observed outcome and any failure in the acceptance document.

- [ ] **6.** Run yarn typecheck, yarn test, yarn lint and yarn build. Compare to baseline. Run C1 before paid acquisition. If switching the hero back, retain the removal of sample stats, truthful setup copy and explicit fee information.

- [ ] **7. Verify** `yarn test src/utils/first-sale.test.ts src/utils/selling.test.ts src/server/documents.test.ts` passes.
- [ ] **8. Commit** `git commit -m "feat: guide owners from setup to a usable customer link"` following the scoped procedure above.
