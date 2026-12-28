"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Spinner } from "@/primitives";
import {
  paymentStatusText,
  startBoundedRefreshPoll,
} from "@/utils/payment-status";

const DEFAULT_INTERVAL_MS = 3000;
const DEFAULT_MAX_TRIES = 20;

interface AwaitConfirmationProps {
  /** Customer-facing status link to preserve when confirmation is delayed. */
  statusPath?: string;
  intervalMs?: number;
  maxTries?: number;
}

/**
 * Revalidates the current server page on a bounded interval while a payment
 * is still being confirmed. Stops automatically on unmount (including when
 * the server renders a terminal state) or after `maxTries`.
 */
export function AwaitConfirmation({
  statusPath,
  intervalMs = DEFAULT_INTERVAL_MS,
  maxTries = DEFAULT_MAX_TRIES,
}: AwaitConfirmationProps = {}) {
  const router = useRouter();
  const routerRef = useRef(router);
  const [gaveUp, setGaveUp] = useState(false);
  routerRef.current = router;

  useEffect(() => {
    if (gaveUp) return;
    return startBoundedRefreshPoll({
      refresh: () => routerRef.current.refresh(),
      onTimeout: () => setGaveUp(true),
      intervalMs,
      maxTries,
    });
  }, [gaveUp, intervalMs, maxTries]);

  if (gaveUp) {
    return (
      <div className="grid gap-2 text-[15px]" role="status">
        <p className="text-ink max-w-[46ch] font-medium">
          {paymentStatusText("review")}
        </p>
        <p className="text-muted max-w-[46ch] text-sm">
          Keep this status link to check back later.{" "}
          {statusPath ? (
            <>
              <a
                href={statusPath}
                className="text-accent-ink font-semibold underline decoration-current underline-offset-4"
              >
                Check status again
              </a>
              {" · "}
            </>
          ) : null}
          <Link
            href="/support"
            className="text-accent-ink font-semibold underline decoration-current underline-offset-4"
          >
            Contact support
          </Link>
        </p>
      </div>
    );
  }

  return (
    <p
      className="text-accent-ink flex items-center gap-2.5 text-[15px] font-semibold"
      role="status"
    >
      <Spinner />
      {paymentStatusText("checking")}
    </p>
  );
}
