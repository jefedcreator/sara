# Selling Sara to businesses that work in DMs

27 December 2026 · [Clerzo comparison, sources and settlement risk](./clerzo.md)

## Implementation plans

Start with the [execution order and launch checks](./superpowers/specs/2026-12-28-clerzo-to-sara-design.md). The original recommendations follow below.

- [First sale](./superpowers/plans/2026-12-28-sara-first-sale.md) covers landing copy, read-only previews and setup through the first usable customer link.
- [Owner actions](./superpowers/plans/2026-12-28-sara-owner-actions.md) covers payment reminders, prioritised daily work and assistant acceptance.
- [Commercial tests](./superpowers/plans/2026-12-28-sara-commercial-tests.md) covers settlement evidence, owner interviews, conversion, repeat sales, pricing and a consented case study.

## Audience hypothesis

**First audience to test** — Nigerian stylists who book appointments and also sell hair products. One owner can demonstrate the two things that distinguish Sara from the bookkeeping workflow [Clerzo presents](https://www.clerzo.com/). A customer can reserve a real opening or order a specific product. Either way, the seller knows what was paid and what to prepare. This is an audience hypothesis to test alongside service-only and product-only owners.

## What the first screen could say

> **Turn WhatsApp enquiries into paid bookings and orders.**
>
> Share a link from Sara. Your customer picks a time or a product and pays in their browser. You see what’s paid, what’s owed and what to prepare.
>
> **Start on WhatsApp** · See how booking links work

Keep the existing primary action. Put a labelled example above the partner names. Show the customer and owner views back to back with the same amount. Place the fee explanation and setup expectations within reach of the first action. Test these two more specific openings on relevant campaign traffic.

| Visitor | Opening | What to demonstrate |
|---|---|---|
| Stylist taking bookings | “Let clients book and pay while you work.” | A client opens the braids link, chooses a free time and pays ₦25,000. The owner sees the confirmed appointment and the client has a receipt. |
| Seller taking orders | “Send the product link. Know exactly what to pack.” | A buyer picks an 18-inch wig and pickup. After payment, show the exact option, the stock change and a new pickup order. |

The scenes are illustrative. Keep payment actions disabled in demos. Use the actual numbered menu until [assistant acceptance checks](../docs/assistant-operations.md) are complete. Owners share links themselves. Customers use a browser and receive email updates.

## What to change first

| Priority | Change | How to tell it worked |
|---|---|---|
| Before paid acquisition | [Verify the payment split and fee economics](./clerzo.md), remove sample claims, publish approved terms and label the demo. Explain business setup and bank linking alongside sign-in. | Reconciled test payments. A prospect can say what the customer pays, what the seller receives and what setup entails. |
| First UX test | Replace the broad hero with the outcome and examples above. Preserve WhatsApp access on mobile. | More first paid transactions per eligible visitor. Track first inbound chats separately from CTA clicks. |
| First onboarding test | Let visitors preview an invoice or a checkout with sample data before connecting a bank. Keep live collection gated. | More sign-ins reach a usable payment link and a verified payment. Watch for lower bank-link completion or confusion about demo mode. |
| First retention feature | Add owner-controlled follow-up to unpaid invoices in menu 4 and Today. | More eligible balances paid within seven days, with no increase in duplicate or incorrect reminders. |
| Next iteration | Show one prioritised action alongside menu 6 and Today. | More owners return and complete another transaction in week two. Track actions completed, including marking an order ready. |
| After assistant verification | Offer editable examples relevant to the owner's business, voice recording feedback and a clear explanation of what goes to AI. Keep the numbered menu. | Compare time, corrections and abandonment for the same invoice task. Track unintended writes separately. |

### Show value before asking for bank access

The current [onboarding form](../src/components/onboarding/onboarding-client.tsx) goes from business details to Mono. [Business creation](../src/app/api/business/route.ts#L139) depends on that exchange. The landing page's three steps stop at sign-in. Start with a public, read-only preview that needs neither an account nor real customer data. A saved draft before bank linking would be a separate backend project.

After sign-in, explain what bank linking enables. Preserve progress when someone leaves to get their details. Once connected, open the shortest path for the selected task. For bookings, ask for one service, price, duration and available hours. For goods, ask for one item, price and pickup or delivery. For an invoice, accept a custom line without requiring a catalogue. Finish each path with a customer preview and share action.

### Let the owner act on money owed

The current [chat response](../src/backend/services/messaging/dispatch/index.ts#L234) lists a name, balance and invoice number. The [Today panel](../src/components/dashboard/dashboard-page-client.tsx#L114) can open a PDF. The [invoice screen](../src/components/invoices/invoice-row.tsx) already offers copy link and record payment. Bring the payable page to the moment when the owner is deciding whom to follow up with.

**Proposed example for menu 4**

> Kemi · INV-1039 · 3 days overdue
> NGN 25,000 invoiced · NGN 10,000 paid · **NGN 15,000 left**
>
> 1. Prepare reminder
> 2. Open invoice
> 3. Record a payment

**Editable draft for the owner to share**

> Hi Kemi, thanks for the ₦10,000 payment. The remaining balance for your bridal makeup is ₦15,000. You can pay it here [invoice link].

Recheck the balance before preparing the text. Never label undated invoices overdue. Respect partial payments, paid or void status and the local due date. Use the customer payment page, never the PDF. Keep the final send in the owner's hands. Record that a draft was prepared or a link copied. Neither event proves it was sent. After payment, remove the task and show the receipt.

### Make the summary useful between customers

Use the existing [dashboard data](../src/backend/services/dashboard/index.ts) to answer “What needs my attention?” Start with rules the owner can verify. A booking starting soon can take precedence over an overdue invoice. A paid pickup waiting since yesterday can outrank a slow-selling item with two left. Let the owner open the underlying record or dismiss the suggestion. Show a current balance and due date before offering a reminder.

Keep payment totals separate from sales estimates. Sara's period revenue uses payments and standalone receipts. Its service breakdown uses current service prices for confirmed bookings. Use recorded transaction values for historical comparisons. Avoid profit claims until costs and expenses are recorded reliably.

## What could be worth paying for

**Starter hypothesis.** Let owners complete the first paid booking, order or invoice and issue the associated receipt. Clearly disclose transaction charges before setup. Keep access to outstanding balances, receipts, corrections and existing customer links available even when a trial ends.

**Paid hypothesis.** Test a plan for repeated work such as a follow-up queue, reusable branded documents, weekly comparisons and a clear allowance for advanced assistant use once released. Include a useful manual follow-up in the starting experience. Test a trial after first value. Publish the naira subscription, processing charge, any Sara fee, expected merchant proceeds and what changes at expiry in one place. Confirm unit economics before quoting a price.

**Defer until demand is visible.** Ask owners to show their most recent supplier purchase, debt and missed sale. If they repeatedly switch to a notebook to track costs, prototype one expense entry with a date, category and optional link to an order. Show recorded inflows and outflows first. Supplier receipt scanning, full payables, team permissions and native apps each need separate evidence. A buyer asking for a receipt after checkout has a different need from an owner photographing a supplier bill.

## How to validate the pitch

1. **Comprehension.** Show the first phone screen briefly to owners from each segment. Ask what Sara would do, who uses WhatsApp, where payment happens and what it costs. Record misunderstandings before explaining anything.
2. **Task test.** Give a seller a partially paid invoice. Ask them to get the balance to the customer without help. Observe whether they choose the payable link, share a PDF or accidentally mark it paid. Then test a booking or pickup order in a sandbox.
3. **Commercial test.** After the settlement checks, compare the existing pitch against the specific paid-outcome pitch within each traffic source. Track landing visit → WhatsApp tap → first inbound message → linked account → bank linked → first usable link → customer opens link → verified payment within seven days → second paid transaction within 30 days. Exclude demos, test payments and duplicate callbacks. Report unattributed sessions separately. Use aggregate events without message text or customer details.
4. **Pricing test.** After a real collection, show a specific offer and ask which repeated task would justify it. Measure paid starts and subsequent renewals. Compare gross subscription and fee revenue with processing, messaging, AI and support costs. A higher click rate alone is insufficient.

A useful first case study follows one consenting seller from enquiry to payment. Show a redacted transaction, time to payment and the seller's own description of what changed. Keep simulated examples labelled until that evidence exists.
