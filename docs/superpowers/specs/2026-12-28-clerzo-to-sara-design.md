# Applying the Clerzo findings to Sara

28 December 2026 · Design and execution index · Source baseline `e72ae1f`

**Decision.** Demonstrate one paid customer interaction, help an owner get the next sale or outstanding balance, and test if repeated use justifies a subscription. Start with Nigerian stylists who also sell hair products. Retain service-only and product-only owners as separate comparison groups. These are hypotheses. The [research](../../clerzo.md) and [sales brief](../../_summary.md) remain the record of what was observed.

## Execution order

| Work | Start condition | Evidence for completion |
|---|---|---|
| [A · First sale](../plans/2026-12-28-sara-first-sale.md) A1–A3 | Can start immediately with fictional examples | Accurate first screen, public nonpaying preview, usable fee explanation and owner setup steps |
| [B · Owner actions](../plans/2026-12-28-sara-owner-actions.md) B1–B5 | Can develop with fixtures alongside A | One balance across web and chat, editable follow-up, no unintended write, actionable summary |
| [C · Commercial tests](../plans/2026-12-28-sara-commercial-tests.md) C1–C2 | Prepare before changing acquisition traffic | Task script, repeatable measurement and baseline using a safe control |
| A4–A5 and live payment-dependent parts of B | [Bachs plan](../plans/2026-12-28-bachs-payments.md) tasks 4–7 and 12 establish setup and readiness | Resume the original task after verification, preserve chat linking, block unsafe checkout |
| C3–C5 | Begin live measurement only after payment gate and consent | Recorded results or an explicit inconclusive outcome, commercial decision, discovery evidence |
| B6 | [Assistant operations](../../assistant-operations.md) release evidence | Verified correction, explicit approval, audio fallback and privacy explanation |

These IDs use the plan letter plus the task number. The three plans can be reviewed separately. Coordinate changes to landing copy, share actions, settings, onboarding, receipt links and payment readiness with Bachs tasks 5, 7 and 12. Run A and B tests again after the merge.

## Nonnegotiable boundaries

- **Money.** The [reported split issue](../../clerzo.md#two-things-to-resolve-before-driving-traffic) remains an investigation until actual configuration and settlements are checked. Reconcile any legacy traffic, remove sensitive onboarding logs and confirm the target provider's fee allocation. Bachs tasks 13–14 own sandbox and live evidence. No competing payment integration here. Avoid claims about live collection until the gate is met.
- **Truthful demos.** Label every example. Reuse the same customer, item and amounts across each journey. Never store a customer, reserve a real slot, decrement real stock, create a real invoice or send a message from a preview. Keep static evidence readable without animation.
- **Ownership.** Only the owner prepares and shares a reminder. An owner web action must recheck authorisation and a chat action must resolve the linked business. Opening a reminder never marks an invoice paid. No raw text, contact information, payment references or public document URLs in measurement records.
- **Accounting.** Use ledger entries for received money. Do not combine different currencies or double-count a payment and its receipt. Keep current service prices out of historical payment comparisons. Chargebacks, processor fees and discounts must not silently become revenue or profit.
- **Release.** Signed-in menus, service schedules, orders, offline payments, receipts and existing links remain usable without subscribing. Treat the pricing exercise as research. New billing, team roles, supplier payables, OCR and native apps require further evidence and separate design decisions.

## Source coverage

| Recommendation | Owner |
|---|---|
| Split verification, logs, pricing, unsupported proof and onboarding promise | A1, C1, existing Bachs plan |
| First screen, demo, metadata, products, switch, one consistent transaction | A2–A3 |
| Preview before financial setup and shortest path to a usable link | A3–A5 |
| Owner-controlled collections and payment safety across menu 4, Today and invoices | B1–B3 |
| One timely suggestion, dismissal, measured revenue comparisons | B4–B5 |
| Editable prompts, visible recording state, approval and AI explanation | B6 |
| Comprehension, tasks, traffic attribution, seven-day and repeat conversion | C1–C3 |
| Price, post-value trial, costs, renewals, continuing access | C4 |
| Supplier-cost discovery, later feature decisions and verified case study | C5 |

For each task record the commit, tests actually run, environment, unresolved risks and rollback outcome in the implementation review. A completed engineering task does not imply a positive experiment result.
