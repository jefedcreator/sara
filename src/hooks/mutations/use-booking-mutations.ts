import { useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import type { PublicBookingInput } from "@/types";

import { api } from "@/utils/api";

/**
 * Creates the booking, then hands the customer to hosted checkout.
 * Reuses a stable UUID `Idempotency-Key` across retries of the same form
 * values and generates a new key whenever any input field changes.
 */
export function useCreatePublicBookingMutation() {
  const attemptKeyRef = useRef<{ signature: string; key: string } | null>(null);

  return useMutation({
    mutationFn: (input: PublicBookingInput) => {
      const signature = JSON.stringify(input);
      if (attemptKeyRef.current?.signature !== signature) {
        attemptKeyRef.current = { signature, key: crypto.randomUUID() };
      }
      return api.public.book(input, attemptKeyRef.current.key);
    },
    onSuccess: ({ paymentUrl }) => {
      attemptKeyRef.current = null;
      window.location.assign(paymentUrl);
    },
  });
}
