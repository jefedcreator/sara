# Clerzo and Sara · Product and UX comparison

27 December 2026 · Nigerian small businesses · [Priorities and sales experiments](./_summary.md)

The [implementation index](./superpowers/specs/2026-12-28-clerzo-to-sara-design.md) maps these findings to three plans for [the first sale](./superpowers/plans/2026-12-28-sara-first-sale.md), [owner actions](./superpowers/plans/2026-12-28-sara-owner-actions.md) and [commercial tests](./superpowers/plans/2026-12-28-sara-commercial-tests.md). The [Bachs migration](./superpowers/plans/2026-12-28-bachs-payments.md) owns provider changes and settlement verification.

**Clerzo makes keeping records look easy. Sara can make getting paid look easy.** Both can help a seller remember an invoice. Sara can also give the customer a way to pay the balance, issue a receipt and tell the seller what to do next. That customer interaction gives Sara a stronger story for a business selling through DMs.

Consider a stylist who sells wigs and installs them. She needs to know who paid, which length is available and whether Friday is free. Her customer needs to choose a length or time and pay. Sara can serve both sides. An owner primarily trying to understand supplier spend and debts has a clearer reason to choose Clerzo today.

## Two things to resolve before driving traffic

1. **Verify the money split before accepting real payments.** [Sara's Paystack service](../src/backend/services/paystack/index.ts#L6) describes a 99% merchant share and a 1% platform share. [Business creation](../src/app/api/business/route.ts#L148) passes no override, so the [subaccount request](../src/backend/services/paystack/index.ts#L215) sends `percentage_charge: 99`. [Paystack defines this field](https://paystack.com/docs/api/subaccount/) as the main account's percentage. Under [its documented split rules](https://paystack.com/docs/payments/split-payments/), a ₦25,000 payment would allocate ₦24,750 to the platform and ₦250 to the merchant before fees, the reverse of the comment. This is a code finding. No live settlement was inspected.

   Reconcile a sandbox payment for each of [invoices](../src/backend/services/invoice/payment.ts#L77), [bookings](../src/backend/services/booking/index.ts#L139) and [orders](../src/backend/services/order/index.ts#L436). Check gross, both allocations, fee payer and net amount. Review any existing subaccount configuration separately. A change to creation defaults would only affect new accounts. Also remove raw bank response logging from onboarding before real use.

   **Pricing implication.** All three paths set the platform as fee bearer. At [Paystack's published Nigerian local rate](https://paystack.com/pricing) of 1.5% + ₦100, processing ₦25,000 would cost ₦475. Even the intended 1% platform share of ₦250 would fall ₦225 short of that fee. This example assumes standard local pricing and excludes other costs. Confirm the actual contract and fee allocation before advertising a rate.
2. **Replace sample proof and unfinished pricing.** On the [deployment listed in the repo](https://sara.84-12-92-46.sslip.io/), Pricing scrolls to a closed FAQ. Opening it reveals an internal placeholder. The page presents ₦48.2M collected, 3,100+ businesses and a receipt time under five seconds as facts. [PRODUCT.md](../PRODUCT.md) identifies all three as samples. Remove them until verified. Use an explicitly labelled example showing the customer payment page, receipt and updated balance. If pricing is undecided, explain the actual access terms and offer a way to ask about fees before linking a bank.

## What a buyer sees

| Decision | Clerzo's public evidence | Sara's current evidence | Implication |
|---|---|---|---|
| Where do I start? | [Mobile download](https://www.clerzo.com/download), desktop QR option and [web sign-in](https://app.clerzo.com/signin) with email, Google or Apple. An invite path is visible. | A sticky WhatsApp action with a prefilled greeting, one-time link, social sign-in, business details and Mono bank linking. Instagram and web also support owners. | Keep the familiar entry point. Explain the browser and bank steps before the first tap. |
| What do I do first? | The [iPhone screenshots](https://apps.apple.com/ng/app/clerzo-sales-stock-invoices/id6827747942) show sample requests around the composer. One message becomes a structured record. | A numbered menu changes by business type. Creating an invoice includes a review step and a message the owner can forward. | Put one relevant task in front of the full menu. Keep the menu available for discovery and recovery. |
| How do I collect money? | Invoice cards show sharing, download, editing and marking paid. Debt views separate money owed in both directions. | A customer can pay the remaining invoice amount online. Owners can record partial payments. Sara creates receipts for online payments. | Demonstrate the difference between recording a payment and giving someone a way to pay. |
| Can a customer book or buy? | The reviewed materials demonstrate internal records and invoices. I found no equivalent public demonstration of appointment availability, customer checkout or dispatch. | Service links offer available times with calendar checks. Product links handle variants, stock holds, pickup or delivery, payment and order status. One product per checkout. | Lead with a paid appointment or a paid order. Avoid implying a full storefront or customer-side WhatsApp booking. |
| What needs attention? | Examples include cost changes, overdue balances, repeat purchases and stock forecasts. The app shows date ranges and expense totals. | Today shows receipts and payments in revenue, unpaid amounts, bookings, orders and low stock. Menu 6 gives revenue and the unpaid count. Customer records include spend and balances. | Add a short explanation and one action to the existing data. |
| What can I record? | [Google Play](https://play.google.com/store/apps/details?id=com.clerzo.app) describes voice, text, supplier receipt scanning, expenses, stock, questions over records and Pro team roles. | Sara issues receipts. No supplier receipt capture, general expense ledger, supplier balances or product cost basis was found. Voice and plain English are implemented but explicitly [unreleased](../docs/assistant-operations.md). | Income and bookings have immediate sales value. Expense capture deserves a separate test before investing in accounting features. |
| Can I trust the assistant? | The [FAQ](https://www.clerzo.com/#faqs) describes corrections and an audit trail. The iOS release notes describe an explanation of AI data sharing before first chat and recording feedback. | The staged assistant shows calculations for review, allows changes and requires explicit approval. A spoken yes cannot approve. | Show a correction in the demo when released. Use precise action labels, especially when creating a link leaves sharing to the owner. |

## What to learn from the interface

**Use one example throughout.** Clerzo's [walkthrough](https://www.clerzo.com/#how-it-works) progresses from a short input to a structured restock and then examples of insights. The iPhone invoice has actions beside the result. This is persuasive because the owner can picture the next tap. Some marketing examples also illustrate the risk of disconnected mockups. A debt graphic labels 5,000 paid out of 10,000 as 33%. Sara should calculate every amount from one internally consistent example.

**Spend the first screen on evidence.** In a 375 × 812 browser, Clerzo's initial cookie notice covered much of the phone demo. Sara kept the WhatsApp button visible, but the top of its approximately 26-second video began around pixel 631, below a partner row. A visitor could tap before seeing the invoice. Move the partner row down. Show a readable, static payment result beside the main action, with the full recording available on tap. Keep Sara's familiar WhatsApp styling and a readable reduced-motion state.

**Finish the story.** Sara's [recording](../src/components/landing/hero-demo.tsx) reaches the customer's invoice page. The landing page separately illustrates booking and partial payment. Connect those pieces for one customer. Show a payable balance, then a payment confirmation, then what changed for the seller. Keep the business name, amount and item consistent. Make any example link open a safe preview instead of copying a sample URL for a visitor to send.

**Give merchants equal visibility.** The [page metadata](../src/app/page.tsx) and [navigation](../src/components/landing/landing-nav.tsx) emphasise services. The product already supports [checkout](../src/components/public/checkout-sheet.tsx) and [order tracking](../src/components/public/order-page.tsx). A simple switch between “I take bookings” and “I sell products” can change the example without duplicating the page. Keep both available for hybrid businesses.

## How Clerzo packages the sale

The [live pricing section](https://www.clerzo.com/#pricing) offers Free and Pro. I tested monthly and annual billing on mobile and desktop. New accounts are offered 14 days of Pro without a card. Free allows one business, ten updates a day, five invoices and five receipts per month, with basic reporting. Pro advertises higher volume, receipt scanning, deeper analysis, custom invoices, multiple businesses and roles. The store description qualifies unlimited use with fair use.

| Source | Observed Pro pricing |
|---|---|
| [Web](https://www.clerzo.com/#pricing) | $5 monthly or $48 yearly, a 20% annual saving |
| [Nigerian App Store](https://apps.apple.com/ng/app/clerzo-sales-stock-invoices/id6827747942) | ₦7,900 and ₦79,900 listed as purchases. The public price rows do not label billing periods. |

The free plan lets a buyer experience the core promise. The paid plan addresses volume, analysis and delegation. Sara's equivalent paid moment could be an owner who repeatedly follows up balances or manages repeat customers. Test willingness to pay after a successful collection. Keep transaction fees visible separately. A competitor's listing price provides no evidence of demand at that price.

## Evidence and limits

Reviewed the current homepage directly, its interactive pricing controls, [terms](https://www.clerzo.com/terms), [privacy page](https://www.clerzo.com/privacy), sign-in, store listings and six published iPhone screenshots. Older indexed pages showed a different offer. The Nigerian iOS listing had too few ratings for a review overview. These are vendor claims and public observations. No logged-in Clerzo workflow, AI accuracy, conversion rate or retention was independently measured.

Sara's [documented deployment](../deploy/README.md) and checkout of the repository at `e2881f8` differ in hero copy and FAQs. Browser observations refer to that deployment. Capability assessments also use the [support guide](../src/components/support/support-content.ts), [dashboard](../src/backend/services/dashboard/index.ts), [chat implementation](../src/backend/services/messaging/engine/index.ts), [schema](../prisma/schema.prisma) and [release notes](../docs/assistant-verification-2026-11-06.md). No account was created, message sent or payment initiated. Temporary captures were kept outside Git under `/tmp/sara-clerzo-review/`. The linked primary sources are the durable references.
