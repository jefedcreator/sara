export type SupportItem = { q: string; a: string };

export type SupportGroup = {
  id: string;
  title: string;
  items: SupportItem[];
  link?: { href: string; label: string };
};

export const SUPPORT_INTRO =
  "Get help running your business on Sara. Write to us or find a quick answer below.";

export const SUPPORT_TIP =
  "Include the email on your account, your business name, what you were trying to do, a screenshot if you can, and the booking, order or invoice it is about.";

export const SUPPORT_GROUPS: SupportGroup[] = [
  {
    id: "getting-started",
    title: "Getting started",
    items: [
      {
        q: "How do I create a Sara account?",
        a: "Open Sign in and choose Google, Facebook or Instagram. Sara creates an account the first time you sign in.",
      },
      {
        q: "How do I connect my WhatsApp chat?",
        a: "Message Sara on WhatsApp and open the one-time link Sara sends back. Sign in and finish setting up your business if you are new, then follow the prompts to connect your chat. If the link expires, message Sara for a fresh one.",
      },
      {
        q: "What do I need to set up my business?",
        a: "Enter your business name, choose whether you sell services, products or both, and finish payment setup in Settings to verify your connected account and bank details for payouts.",
      },
    ],
    link: { href: "/signin", label: "Sign in to Sara" },
  },
  {
    id: "bookings-and-orders",
    title: "Bookings & orders",
    items: [
      {
        q: "Why is a time missing from my booking page?",
        a: "Sara checks your working hours, days off, existing bookings and busy time on your connected Google Calendar. An unpaid booking can also hold the time for 30 minutes.",
      },
      {
        q: "How do I move or cancel a booking?",
        a: "Open Bookings in your dashboard and choose the booking to reschedule or cancel it. Sara emails the customer about the change if the booking has an email address.",
      },
      {
        q: "Why can't customers buy my product online?",
        a: "Check that your payment setup is active and pickup or delivery is turned on in Settings. Then check that the product is active and, if you track stock, that the option your customer wants is in stock.",
      },
      {
        q: "How do I mark an order as ready?",
        a: "Open the order in Orders and mark it ready. It shows as Ready for pickup or Out for delivery. Once the customer receives it, mark it collected or delivered.",
      },
    ],
    link: { href: "/settings", label: "Open business settings" },
  },
  {
    id: "invoices-receipts-and-payments",
    title: "Invoices, receipts & payments",
    items: [
      {
        q: "How do customers pay an invoice online?",
        a: "Share the invoice with your customer. Once your connected payment account is active, they can use the Pay button on the invoice page to pay the remaining balance online. Collected funds are credited to your connected account before paying out to your bank.",
      },
      {
        q: "How do I record a payment made outside Sara?",
        a: "Open the invoice in your dashboard and record the amount you received. You can record a partial or full payment and choose whether to issue a receipt.",
      },
      {
        q: "Where can I find a customer's receipt?",
        a: "Open Receipts in your dashboard. Sara creates a receipt automatically when an online payment arrives. You can also create a manual receipt for cash or bank transfer sales.",
      },
    ],
  },
  {
    id: "account-and-privacy",
    title: "Account & privacy",
    items: [
      {
        q: "How do I change my business contact details?",
        a: "In Settings, open the Business section and update your name, phone, email or address, then choose Save business.",
      },
      {
        q: "Where do replies to customer emails go?",
        a: "Replies go to the email you saved in your business profile when one is set. You can check that address in the Business section of Settings.",
      },
      {
        q: "How do I stop syncing my Google Calendar?",
        a: "Open Settings, find Google Calendar and choose Disconnect. Sara stops using that calendar to check busy times.",
      },
    ],
    link: { href: "/settings", label: "Open account settings" },
  },
];
