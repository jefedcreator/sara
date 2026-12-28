# Sara Commercial Tests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Decide which pitch, setup flow and repeat tasks earn paid usage, with explicit evidence and stop criteria.

**Architecture:** Start with a small opt-in observed study and offline calculations. Use anonymous per-participant milestones and report only aggregates. This initial plan requires no permanent tracking, new production schema or subscription checkout.

**Tech Stack:** Node, TypeScript, Zod, Vitest and existing Sara sandbox flows.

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

C1–C2 create release and study protocols under `docs/research/`. C3–C5 implement pure offline checks under `scripts/research/`. Prepare the scripts alongside [A](./2026-12-28-sara-first-sale.md) and [B](./2026-12-28-sara-owner-actions.md). Complete C1 before live traffic. Research outcomes may justify a future instrumented experiment. An observed pilot cannot establish population-wide conversion rates.

---

### Task 1 — Verify the economics behind the sales copy

**Files**

Create `docs/research/payment-proof.md`, `scripts/research/proceeds.ts` and `scripts/research/proceeds.test.ts`. Read [Bachs tasks 13–15](./2026-12-28-bachs-payments.md) and [original risk finding](../../clerzo.md#two-things-to-resolve-before-driving-traffic).

**Interfaces**

Export `proceeds(gross: number, platform: number, processing: number, payout: number): number` in integer kobo. Arguments after gross are merchant deductions only. Use the platform's actual costs separately in C4.

- [ ] **1. Add a failing check.**

```ts
it("subtracts a payout fee once from a batch", () => {
  expect(proceeds(5000000,50000,75000,5000)).toBe(4870000)
  expect(() => proceeds(10,0,11,0)).toThrow()
})
```

- [ ] **2. Run** `yarn test scripts/research/proceeds.test.ts`. Expect failure because no reconciliation function exists.

- [ ] **3.** Treat these values as fictional arithmetic fixtures. Keep fees separate across transaction and payout records. For this check use a fully settled batch without outstanding reserves.

```ts
export function proceeds(gross:number, platform:number, processing:number, payout:number) {
  if (![gross,platform,processing,payout].every(n => Number.isSafeInteger(n) && n >= 0))
    throw new Error("Use non-negative kobo")
  const net = gross-platform-processing-payout
  if (net < 0) throw new Error("Reconcile deductions")
  return net
}
```

- [ ] **4.** Document one row for each invoice, booking and product-order test and each supported collection method. Check actual gross, recipient, platform credit, processing fee, fee bearer, payout group, net bank credit and date against the approved contract. Reconcile reserves and reversals separately. Never put real merchant or customer details in Git.

```text
Stage | Sale kind | Method | Gross | Processing paid by | Processing | Sara share
Payout group | Bank fee | Expected credit | Observed credit | Difference | Review result
```

- [ ] **5.** Independently review legacy splits and raw logs before accepting payments. If there are legacy subaccounts, verify their configured allocations. A migration default cannot correct an existing account. No new Paystack transactions are required. Use the Bachs plan's sandbox and authorised live pilot checks for new payments. If a discrepancy exists or evidence is missing, keep acquisition paused and use the interim cost explanation in A1.

- [ ] **6.** Once approved, publish a worked naira sale with separate subscription, payment and payout fees and who pays each. Have a second reviewer compute the seller's net from the page and compare with the reconciled result. Require zero unexplained difference.

- [ ] **7. Verify** `yarn test scripts/research/proceeds.test.ts` passes.
- [ ] **8. Commit** `git commit -m "test: reconcile merchant proceeds before publishing payment claims"` following the scoped procedure above.

### Task 2 — Run comprehension and task studies before paid traffic

**Files**

Create `docs/research/owner-study.md`, `scripts/research/study.ts` and `scripts/research/study.test.ts`. Use the examples from A2 and the menu from B3.

**Interfaces**

Export `taskOutcome` below. Record unaided completion, help needed, errors, time and corrections separately for each task. No sessions recorded by default.

- [ ] **1. Add a failing check.**

```ts
it("counts an accidental payment as unsafe", () => {
  expect(taskOutcome(true,true,true)).toBe("unsafe")
  expect(taskOutcome(true,false,false)).toBe("assisted")
  expect(taskOutcome(false,false,false)).toBe("incomplete")
})
```

- [ ] **2. Run** `yarn test scripts/research/study.test.ts`. Expect failure because the study rubric is absent.

- [ ] **3.** Write the rubric and the moderator script. A task that caused an unintended write fails even when the requested outcome was eventually achieved.

```ts
export function taskOutcome(done:boolean,unaided:boolean,unintendedWrite:boolean) {
  if (unintendedWrite) return "unsafe"
  if (!done) return "incomplete"
  return unaided ? "unaided" : "assisted"
}
```

- [ ] **4.** Proposed first round is three consenting owners in each segment, service-only, product-only and hybrid. Include stylists selling hair products. Confirm permission before recruiting. Use fictional customers, a sandbox, no credentials observed and no recording of real conversations. Rotate which pitch is shown first. Avoid explaining the product before the first answers.

- [ ] **5.** Ask these prompts in order. Mark each answer accurate, uncertain or incorrect. Code the first obstacle verbatim only if anonymised and permitted.

1. Show the opening phone screen briefly, then hide it. “What could you do here? Who uses WhatsApp? Where does the customer pay? What would you receive and what would it cost?”
2. “Kemi has paid NGN 10,000 of NGN 25,000. Prepare something she can use to pay the rest.” Check the NGN 15,000 amount, website payment link, editable copy and no new payment. Stop before sending.
3. “Let a customer choose a braids appointment” or “Prepare the 18-inch wig for pickup.” Observe where setup stalls, whether a demo is mistaken for a transaction and what the owner expects the customer to see.
4. After B6 release acceptance, time the same invoice using numbered and conversational flows in counterbalanced order. Record abandons, corrections and unintended mutations.

- [ ] **6.** Any cross-owner access, false payment confirmation or unexpected send stops testing. A repeated misunderstanding in one segment prompts one targeted revision and another round. Report raw counts by segment and missing observations. Do not convert a small usability study into promotional percentages.

- [ ] **7. Verify** `yarn test scripts/research/study.test.ts` passes.
- [ ] **8. Commit** `git commit -m "docs: add a scored owner study for setup and collections"` following the scoped procedure above.

### Task 3 — Measure first payment, repeat use and reminder outcomes

**Files**

Create `scripts/research/funnel.ts`, `scripts/research/funnel.test.ts` and `docs/research/acquisition-protocol.md`. Use the [first-sale](./2026-12-28-sara-first-sale.md) landing variants and the [owner-action](./2026-12-28-sara-owner-actions.md) follow-up.

**Interfaces**

Export `conversion(days: number[], age: number)` for distinct verified customer payments measured in elapsed fractional days from the owner's first eligible visit. Return null until the observation window matures.

- [ ] **1. Add a failing check.**

```ts
it("keeps pending cohorts out and counts distinct repeats", () => {
  expect(conversion([2],4).first7).toBeNull()
  expect(conversion([7,30],30)).toEqual({first7:true,second30:true})
  expect(conversion([9],31)).toEqual({first7:false,second30:false})
  expect(conversion([],30)).toEqual({first7:false,second30:false})
})
```

- [ ] **2. Run** `yarn test scripts/research/funnel.test.ts`. Expect failure because there is no cohort calculation.

- [ ] **3.** Use a transient opt-in row for each participant. Assign a random study code, segment, allowlisted source, fixed variant and first-visit time. Keep contact information and event evidence separate from the analysis. Assign one variant per owner within each segment and traffic source using balanced randomized pairs. Record variant before revealing the first screen. No automatic matching of a visitor across WhatsApp and web. Use consented observation or mark unattributed. Never store phone numbers, message bodies, customer names, financial identifiers or live URLs in the analysis.

- [ ] **4.** Use the following event dictionary. A facilitator ticks observed milestones in the private study sheet. For payments have an authorised operator remove replayed callbacks, test records, imports, manual entries and repeated attempts for the same underlying sale before passing elapsed times to the calculation. A second part payment on one invoice is not a second sale.

| Event | Evidence |
|---|---|
| visit, whatsapp_tap | First eligible screen shown, then explicit tap |
| first_inbound, linked | Actual incoming chat observed, then identity successfully linked |
| payments_ready | Verified collection eligibility, independent of returning from onboarding |
| usable_link, customer_open | Payable resource shared by owner, then actual customer open excluding owner preview, crawlers and link cards |
| first_paid, repeat_paid | Verified payments for distinct sales. Log time relative to visit only |
| reminder_prepared, reminder_copied | Fresh draft produced or copy succeeded. Neither establishes delivery |
| action_opened, action_completed | Underlying record opened or later verified state change, such as order marked ready |

Report missing stages separately. A confirmed sale can be measured without inventing an unobserved intermediate click.

- [ ] **5.** Compute mature cohorts by source, segment and variant. Reject negative elapsed times and values beyond observation age.

```ts
export function conversion(days:number[], age:number) {
  if (!Number.isFinite(age) || age < 0 ||
      days.some(d => !Number.isFinite(d) || d < 0 || d > age)) throw new Error("Invalid window")
  return {
    first7:age < 7 ? null : days.some(d => d <= 7),
    second30:age < 30 ? null : days.filter(d => d <= 30).length >= 2
  }
}
```

Primary measure is owners with a first verified sale by day 7 divided by mature eligible visitors. Report second sale by day 30 on a visitor basis and separately among first-week converters. Exclude incomplete follow-up from observed rates and report attrition, plus a conservative sensitivity estimate counting losses as failures.

- [ ] **6.** Test the control and candidate with identical trust corrections, layout, CTA and traffic source. Then hold the winning pitch constant and test preview versus direct setup. Keep drop-off at verification and confusion about simulated payment as guardrails. Set a minimum useful improvement and a sample target using the baseline before a larger experiment. A pilot with insufficient evidence is inconclusive. Do not select by CTA taps.

- [ ] **7.** Separately assign eligible businesses to follow-up available versus existing workflow. Freeze eligible unpaid balances once per invoice at assignment. Compare settlement within seven days of assignment, money recovered capped at starting balance, incorrect drafts, duplicate prompts and accidental payments. Track returning owners with another transaction on days 8–14 and completed suggested actions. Never infer that reminders caused payments from copied drafts alone. Retain only aggregate results after the agreed study window.

- [ ] **8. Verify** `yarn test scripts/research/funnel.test.ts` passes.
- [ ] **9. Commit** `git commit -m "test: define acquisition and collections outcome measures"` following the scoped procedure above.


### Task 4 — Test a paid offer after the first successful collection

**Files**

Create `docs/research/pricing-test.md`, `scripts/research/contribution.ts` and `scripts/research/contribution.test.ts`. Use C1 merchant reconciliation and C3 mature cohorts.

**Interfaces**

Export `contribution(subscription: number, fees: number, costs: number[]): number` in kobo for one consistent observation period. Use actual platform costs only.

- [ ] **1. Add a failing check.**

```ts
it("includes processing and service costs even when the sale was large", () => {
  expect(contribution(0,25000,[47500,500,1000,1000])).toBe(-25000)
  expect(contribution(500000,25000,[50000])).toBe(475000)
})
```

- [ ] **2. Run** `yarn test scripts/research/contribution.test.ts`. Expect failure because the commercial cost model is missing.

- [ ] **3.** Compute contribution. Charge volume belongs to the merchant and never enters Sara revenue. Count unrecovered refunds and dispute costs once.

```ts
export function contribution(subscription:number, fees:number, costs:number[]) {
  const values = [subscription, fees, ...costs]
  if (values.some(n => !Number.isSafeInteger(n) || n < 0)) throw new Error("Check cost inputs")
  return subscription + fees - costs.reduce((sum,value) => sum+value,0)
}
```

- [ ] **4.** After a verified collection ask the owner to choose a repeated job worth paying for. Starter preserves the first booking/order/invoice, receipt, manual reminder, balances, corrections and existing customer links. Present one paid concept at a time, starting with a follow-up queue, then branded documents or weekly comparisons. Only discuss assistant allowances once verified. Label research concepts and avoid suggesting inactive features are available.

- [ ] **5.** Use one explicitly approved monthly NGN amount per offer, held fixed within the cohort. Display the trial start after first value, its end date, the recurring subscription, all transaction charges and post-trial access. If price or service is unapproved, run preference interviews only. Never use Clerzo's advertised prices as proof of willingness to pay.

- [ ] **6.** Collect first choice, objection and preference separately from actual paid starts. With a separately authorised operating offer, compare paid starts per eligible offer shown, first renewal per mature paying cohort, cancellations and contribution after processing, messaging, AI and support costs. No real billing evidence means the commercial outcome is unknown. Expand only if owners renew, contribution is positive and core payment completion remains healthy.

- [ ] **7. Verify** `yarn test scripts/research/contribution.test.ts` passes.
- [ ] **8. Commit** `git commit -m "test: model post-sale offers and contribution margins"` following the scoped procedure above.

### Task 5 — Evaluate expense demand and prepare credible proof

**Files**

Create `docs/research/decision-record.md`, `scripts/research/expense-concept.ts` and `scripts/research/expense-concept.test.ts`. Keep prototype data local to the study.

**Interfaces**

Export `cashMovement(inflows: number[], outflows: number[]): number` in integer kobo. This is an offline concept only. No new ledger tables or live feature.

- [ ] **1. Add a failing check.**

```ts
it("shows recorded cash movement without claiming profit", () => {
  expect(cashMovement([2500000],[300000,50000])).toBe(2150000)
  expect(cashMovement([],[20000])).toBe(-20000)
})
```

- [ ] **2. Run** `yarn test scripts/research/expense-concept.test.ts`. Expect failure because the offline concept calculation is missing.

- [ ] **3.** Ask participants to describe their last supplier purchase, unpaid supplier balance and missed sale. Ask where each was recorded, how often they switch tools, and what happened as a result. Keep examples redacted. Distinguish scanning an incoming supplier receipt from sending a customer receipt.

- [ ] **4.** Only show the expense concept if multiple independent owners describe recurring manual cost tracking. Prototype date, category, amount, currency and optional order link using synthetic data. Compare recorded inflow, recorded outflow and their difference per currency.

```ts
export function cashMovement(inflows:number[], outflows:number[]) {
  const total = (values:number[]) => values.reduce((sum,value) => {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid amount")
    return sum + value
  },0)
  return total(inflows)-total(outflows)
}
```

- [ ] **5.** Record separate evidence for scanning supplier receipts, two-way debts, team permissions and native applications. Identify workaround, frequency, cost and a reason for declining each. Keep each deferred until recurring demand justifies its own spec. Do not derive profitability from cash movement.

- [ ] **6.** Prepare the case-study checklist. Require specific publication consent, one redacted enquiry-to-payment example with the measured time interval, approved quote and review of the final wording. Avoid unsupported causal claims. Keep the simulated story labelled until evidence and authorisation exist. No publishing or participant contact is part of this plan.

- [ ] **7.** Run yarn test scripts/research and yarn typecheck. For each studied change record the cohort, eligible count, outcomes, evidence gaps, costs, safety issues and a decision of adopt, revise, defer or inconclusive. If evidence is unavailable, record that state. Preserve the current working experience and avoid premature pricing or feature claims.

- [ ] **8. Verify** `yarn test scripts/research/expense-concept.test.ts` passes.
- [ ] **9. Commit** `git commit -m "docs: define expense discovery and customer evidence criteria"` following the scoped procedure above.

## Handoff

Deliver the calculation tests and research protocol separately from the observed results. Before an authorised study keep the decision record empty of performance figures. For larger production experiments require a separate privacy and attribution design. If changing direction, retain A1's factual corrections and B's safeguards for payment status and owner control.
