const messages = {
  checking: "Checking your payment…",
  paid: "Payment received",
  retry: "Payment did not complete. Try again.",
  review: "We’re checking this payment. Please do not pay again.",
} as const;

export type PaymentStatus = keyof typeof messages;

export function paymentStatusText(status: PaymentStatus): string {
  return messages[status];
}

export type CheckoutAttemptSummary = {
  state: string;
  expiresAt?: string | null;
  holdUntil?: string | null;
};

const IN_FLIGHT_ATTEMPT_STATES = new Set(["CREATING", "OPEN", "UNKNOWN"]);
const RETRYABLE_ATTEMPT_STATES = new Set(["FAILED", "EXPIRED"]);

/**
 * True when an in-flight or ambiguous checkout attempt must block starting
 * another payment for the same resource.
 */
export function isCheckoutBlocked(
  attempt: CheckoutAttemptSummary | null | undefined,
): boolean {
  if (!attempt) return false;
  return IN_FLIGHT_ATTEMPT_STATES.has(attempt.state) || attempt.state === "REVIEW";
}

/**
 * True only when the latest attempt has a proven failure or expiry.
 */
export function isAttemptRetryable(
  attempt: CheckoutAttemptSummary | null | undefined,
): boolean {
  if (!attempt) return false;
  return RETRYABLE_ATTEMPT_STATES.has(attempt.state);
}

export function resolveBookingPaymentStatus(input: {
  bookingStatus: "PENDING" | "CONFIRMED" | "COMPLETED" | "CANCELLED";
  holdActive: boolean;
  attempt: CheckoutAttemptSummary | null | undefined;
}): PaymentStatus | null {
  const { bookingStatus, holdActive, attempt } = input;

  if (bookingStatus === "CONFIRMED" || bookingStatus === "COMPLETED") {
    return attempt?.state === "PAID" ? "paid" : null;
  }

  if (attempt?.state === "REVIEW") {
    return "review";
  }

  if (bookingStatus === "CANCELLED") {
    return attempt?.state === "PAID" ? "review" : null;
  }

  // PENDING
  if (attempt) {
    if (IN_FLIGHT_ATTEMPT_STATES.has(attempt.state) || attempt.state === "PAID") {
      return "checking";
    }
    if (RETRYABLE_ATTEMPT_STATES.has(attempt.state)) {
      return "retry";
    }
  }

  return holdActive ? "checking" : null;
}

export function resolveOrderPaymentStatus(input: {
  orderStatus: "AWAITING_PAYMENT" | "NEW" | "READY" | "COMPLETED" | "CANCELLED";
  attempt: CheckoutAttemptSummary | null | undefined;
}): PaymentStatus | null {
  const { orderStatus, attempt } = input;

  if (orderStatus === "NEW" || orderStatus === "READY" || orderStatus === "COMPLETED") {
    return attempt?.state === "PAID" ? "paid" : null;
  }

  if (attempt?.state === "REVIEW") {
    return "review";
  }

  if (orderStatus === "CANCELLED") {
    return attempt?.state === "PAID" ? "review" : null;
  }

  // AWAITING_PAYMENT
  if (attempt) {
    if (IN_FLIGHT_ATTEMPT_STATES.has(attempt.state) || attempt.state === "PAID") {
      return "checking";
    }
    if (RETRYABLE_ATTEMPT_STATES.has(attempt.state)) {
      return "retry";
    }
  }

  return "checking";
}

export function resolveInvoicePaymentStatus(input: {
  invoiceStatus: "DRAFT" | "SENT" | "PARTIALLY_PAID" | "PAID" | "VOID" | "OVERDUE";
  balance: number;
  attempt: CheckoutAttemptSummary | null | undefined;
}): PaymentStatus | null {
  const { invoiceStatus, balance, attempt } = input;

  if (attempt?.state === "REVIEW") {
    return "review";
  }

  if (invoiceStatus === "VOID") {
    return attempt?.state === "PAID" ? "review" : null;
  }

  if (attempt && IN_FLIGHT_ATTEMPT_STATES.has(attempt.state)) {
    return "checking";
  }

  if (invoiceStatus === "PAID" || balance <= 0) {
    return attempt?.state === "PAID" ? "paid" : null;
  }

  if (attempt?.state === "PAID") {
    // An individual payment landed, while a remaining balance is still due.
    return "paid";
  }

  if (attempt && RETRYABLE_ATTEMPT_STATES.has(attempt.state)) {
    return "retry";
  }

  return null;
}

/**
 * Runs bounded interval polling via `refresh()` until `maxTries` is reached
 * or the returned cleanup function is called (e.g. on unmount or terminal state).
 */
export function startBoundedRefreshPoll(options: {
  refresh: () => void;
  onTimeout: () => void;
  intervalMs: number;
  maxTries: number;
}): () => void {
  let tries = 0;
  let stopped = false;

  const timer = setInterval(() => {
    if (stopped) return;
    tries += 1;
    options.refresh();

    if (tries >= options.maxTries) {
      stopped = true;
      clearInterval(timer);
      options.onTimeout();
    }
  }, options.intervalMs);

  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
  };
}
