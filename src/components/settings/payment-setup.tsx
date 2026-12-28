"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import type { SetupInput } from "@/backend/validators/payment-setup.validator";
import { Button, Field, Input, Notice, Segmented, StatusPill } from "@/primitives";
import type { OwnerPaymentStatus } from "@/types";
import { api } from "@/utils/api";
import { errorMessage } from "@/utils/axios";
import { cn } from "@/utils/cn";

export type PaymentViewState =
  | "unstarted"
  | "pending"
  | "incomplete"
  | "restricted"
  | "active"
  | "failed_payout";

export type PaymentReturnMode = "return" | "refresh" | null;

type EntityType = SetupInput["entity"];

const ENTITY_OPTIONS = [
  { value: "individual", label: "Individual" },
  { value: "company", label: "Registered company" },
] as const satisfies readonly { value: EntityType; label: string }[];

/** Returns true when `next` points to the one-time chat linking flow (`/link`). */
export function isChatLinkPath(next: string): boolean {
  return next === "/link" || next.startsWith("/link?") || next.startsWith("/link/");
}

/** Maps OwnerPaymentStatus into the six distinct owner-facing UX states. */
export function resolvePaymentViewState(
  status: OwnerPaymentStatus,
): PaymentViewState {
  if (!status.connected && status.state === "NEW") {
    return "unstarted";
  }
  if (status.state === "VERIFYING") {
    return "pending";
  }
  if (status.state === "ACTION_REQUIRED" || status.state === "NEW") {
    return "incomplete";
  }
  if (status.state === "RESTRICTED" || status.state === "CLOSED") {
    return "restricted";
  }
  if (status.state === "ACTIVE" && (!status.payouts || !status.bankReady)) {
    return "failed_payout";
  }
  return "active";
}

/** Formats the agreed fee disclosure shown to owners before starting verification. */
export function formatFeeDisclosure(platformFeeBps?: number): string {
  if (platformFeeBps === undefined) {
    return "Standard Bachs payment processing fees apply to online payments and are collected by Bachs before payout.";
  }
  if (platformFeeBps === 0) {
    return "Sara charges 0% platform fee on online payments. Standard Bachs payment processing fees apply and are collected by Bachs before payout.";
  }
  const percent = (platformFeeBps / 100).toFixed(2).replace(/\.?0+$/, "");
  return `Sara charges a ${percent}% platform fee on online payments, plus standard Bachs payment processing fees collected by Bachs before payout.`;
}

function splitOwnerName(fullName: string | undefined): {
  firstName: string;
  lastName: string;
} {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: "" };
  return {
    firstName: parts[0]!,
    lastName: parts.slice(1).join(" "),
  };
}

/** Synchronous single-flight guard to prevent double-tap duplicate requests. */
export function createSingleFlightGuard() {
  let active = false;
  return {
    isActive: () => active,
    run: async <T,>(task: () => Promise<T>): Promise<T | null> => {
      if (active) return null;
      active = true;
      try {
        return await task();
      } finally {
        active = false;
      }
    },
  };
}

/** Executes a payment-status refresh and classifies offline/network failures for retry UI. */
export async function executePaymentRefresh(
  onRefresh: () => Promise<OwnerPaymentStatus>,
  options?: { isOffline?: boolean },
): Promise<
  | { ok: true; status: OwnerPaymentStatus }
  | { ok: false; error: string; retryAvailable: true }
> {
  try {
    const status = await onRefresh();
    return { ok: true, status };
  } catch (err) {
    const offline =
      options?.isOffline ??
      (typeof navigator !== "undefined" && navigator.onLine === false);
    return {
      ok: false,
      retryAvailable: true,
      error: offline
        ? "You appear to be offline. Reconnect and retry refreshing your payment status."
        : errorMessage(
            err,
            "We couldn't refresh your payment status. Check your connection and try again.",
          ),
    };
  }
}

/** Triggers a one-shot authenticated refresh when returning from Bachs (`?payments=return`). */
export async function triggerReturnRefreshOnce(
  returnedWith: PaymentReturnMode,
  alreadyTriggered: { current: boolean },
  runRefresh: () => Promise<void>,
): Promise<boolean> {
  if (returnedWith !== "return" || alreadyTriggered.current) {
    return false;
  }
  alreadyTriggered.current = true;
  await runRefresh();
  return true;
}

export interface PaymentSetupProps {
  status: OwnerPaymentStatus;
  businessName: string;
  currency: string;
  defaultEmail?: string;
  defaultOwnerName?: string;
  platformFeeBps?: number;
  returnedWith?: PaymentReturnMode;
  initialRefreshError?: string | null;
  variant?: "settings" | "onboarding";
  onSkip?: () => void;
  onNavigate?: (url: string) => void;
  onStart?: (input: Omit<SetupInput, "action">) => Promise<{ url: string }>;
  onResume?: () => Promise<{ url: string }>;
  onRefresh?: () => Promise<OwnerPaymentStatus>;
  onDashboard?: () => Promise<{ url: string }>;
}

const DEFAULT_START: NonNullable<PaymentSetupProps["onStart"]> = (input) =>
  api.business.startPayments(input);
const DEFAULT_RESUME: NonNullable<PaymentSetupProps["onResume"]> = () =>
  api.business.resumePayments();
const DEFAULT_REFRESH: NonNullable<PaymentSetupProps["onRefresh"]> = () =>
  api.business.refreshPayments();
const DEFAULT_DASHBOARD: NonNullable<PaymentSetupProps["onDashboard"]> = () =>
  api.business.paymentsDashboard();

export function PaymentSetup({
  status: initialStatus,
  businessName,
  currency,
  defaultEmail = "",
  defaultOwnerName = "",
  platformFeeBps,
  returnedWith = null,
  initialRefreshError = null,
  variant = "settings",
  onSkip,
  onNavigate,
  onStart = DEFAULT_START,
  onResume = DEFAULT_RESUME,
  onRefresh = DEFAULT_REFRESH,
  onDashboard = DEFAULT_DASHBOARD,
}: PaymentSetupProps) {
  const [status, setStatus] = useState<OwnerPaymentStatus>(initialStatus);
  const [pendingAction, setPendingAction] = useState<
    "start" | "resume" | "refresh" | "dashboard" | null
  >(null);
  const [error, setError] = useState<string | null>(initialRefreshError);
  const [refreshFailed, setRefreshFailed] = useState(
    Boolean(initialRefreshError),
  );
  const [returnChecked, setReturnChecked] = useState(false);

  const initialOwner = splitOwnerName(defaultOwnerName);
  const [entity, setEntity] = useState<EntityType>("individual");
  const [displayName, setDisplayName] = useState(businessName);
  const [firstName, setFirstName] = useState(initialOwner.firstName);
  const [lastName, setLastName] = useState(initialOwner.lastName);
  const [email, setEmail] = useState(defaultEmail);
  const [formErrors, setFormErrors] = useState<
    Partial<Record<"displayName" | "firstName" | "lastName" | "email", string>>
  >({});

  const guardRef = useRef(createSingleFlightGuard());
  const autoRefreshedRef = useRef(false);

  const navigate = useCallback(
    (url: string) => {
      if (onNavigate) {
        onNavigate(url);
      } else if (typeof window !== "undefined") {
        window.location.assign(url);
      }
    },
    [onNavigate],
  );

  const handleRefresh = useCallback(async () => {
    await guardRef.current.run(async () => {
      setError(null);
      setRefreshFailed(false);
      setPendingAction("refresh");
      try {
        const result = await executePaymentRefresh(onRefresh);
        if (result.ok) {
          setStatus(result.status);
          setReturnChecked(true);
        } else {
          setRefreshFailed(result.retryAvailable);
          setError(result.error);
        }
      } finally {
        setPendingAction(null);
      }
    });
  }, [onRefresh]);

  useEffect(() => {
    void triggerReturnRefreshOnce(returnedWith, autoRefreshedRef, handleRefresh);
  }, [returnedWith, handleRefresh]);

  const handleStart = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (guardRef.current.isActive()) return;

    const nextErrors: Partial<
      Record<"displayName" | "firstName" | "lastName" | "email", string>
    > = {};
    if (!displayName.trim()) {
      nextErrors.displayName = "Enter the business name customers will see";
    }
    if (!firstName.trim()) {
      nextErrors.firstName = "Enter the owner's first name";
    }
    if (!lastName.trim()) {
      nextErrors.lastName = "Enter the owner's last name";
    }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      nextErrors.email = "Enter a valid contact email";
    }

    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    await guardRef.current.run(async () => {
      setError(null);
      setRefreshFailed(false);
      setPendingAction("start");
      try {
        const { url } = await onStart({
          entity,
          displayName: displayName.trim(),
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: email.trim(),
        });
        navigate(url);
      } catch (err) {
        setError(
          errorMessage(
            err,
            "We couldn't start payment verification right now. Try again.",
          ),
        );
      } finally {
        setPendingAction(null);
      }
    });
  };

  const handleResume = async () => {
    await guardRef.current.run(async () => {
      setError(null);
      setRefreshFailed(false);
      setPendingAction("resume");
      try {
        const { url } = await onResume();
        navigate(url);
      } catch (err) {
        setError(
          errorMessage(
            err,
            "We couldn't open a new verification link right now. Try again.",
          ),
        );
      } finally {
        setPendingAction(null);
      }
    });
  };

  const handleDashboard = async () => {
    await guardRef.current.run(async () => {
      setError(null);
      setRefreshFailed(false);
      setPendingAction("dashboard");
      try {
        const { url } = await onDashboard();
        navigate(url);
      } catch (err) {
        setError(
          errorMessage(
            err,
            "We couldn't open your payout dashboard right now. Try again.",
          ),
        );
      } finally {
        setPendingAction(null);
      }
    });
  };

  const viewState = resolvePaymentViewState(status);
  const isBusy = pendingAction !== null;
  const isNgn = currency.trim().toUpperCase() === "NGN";
  const isClosed = status.state === "CLOSED";
  const feeDisclosure = formatFeeDisclosure(platformFeeBps);

  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      {returnedWith === "return" && pendingAction === "refresh" ? (
        <Notice>Checking your latest payment verification status…</Notice>
      ) : null}

      {returnedWith === "return" && returnChecked && !refreshFailed ? (
        <Notice>Payment status updated.</Notice>
      ) : null}

      {returnedWith === "refresh" ? (
        <Notice tone="neutral">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p>
              Your verification link expired. Tap below to get a fresh link and
              continue where you left off.
            </p>
            {status.connected && !isClosed && isNgn ? (
              <Button
                variant="primary"
                size="sm"
                className="w-full sm:w-auto"
                onClick={handleResume}
                disabled={isBusy}
                isLoading={pendingAction === "resume"}
              >
                Get a new verification link
              </Button>
            ) : null}
          </div>
        </Notice>
      ) : null}

      {error ? (
        <Notice tone="danger">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p>{error}</p>
            {refreshFailed ? (
              <Button
                variant="secondary"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => void handleRefresh()}
                disabled={isBusy}
                isLoading={pendingAction === "refresh"}
              >
                Retry refresh
              </Button>
            ) : null}
          </div>
        </Notice>
      ) : null}

      {!isNgn ? (
        <Notice tone="danger">
          Online payments are currently available for NGN businesses only. Your
          existing {currency} profile and records remain unchanged. Contact{" "}
          <Link
            href="/support"
            className="font-semibold underline underline-offset-4"
          >
            support
          </Link>{" "}
          for guidance.
        </Notice>
      ) : null}

      {viewState === "unstarted" ? (
        <div className="grid min-w-0 grid-cols-1 gap-5">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone="muted">Not set up</StatusPill>
            <p className="text-muted text-sm">
              Verify your business with Bachs to accept NGN card and bank
              transfer payments.
            </p>
          </div>

          <div
            className={cn(
              "border-line rounded-card border p-4 text-sm leading-relaxed",
              variant === "settings" ? "bg-canvas" : "bg-surface",
            )}
          >
            <p className="text-ink font-semibold">Agreed fees</p>
            <p className="text-muted mt-1 text-pretty">{feeDisclosure}</p>
          </div>

          <form
            noValidate
            onSubmit={handleStart}
            className="grid min-w-0 grid-cols-1 gap-4"
          >
            <div className="grid gap-1.5">
              <p className="text-ink-2 text-sm leading-[1.3] font-semibold">
                Business type
              </p>
              <Segmented
                label="Business type"
                value={entity}
                options={ENTITY_OPTIONS}
                onChange={setEntity}
              />
            </div>

            <Field
              id="payment-display-name"
              label="Business name on receipts"
              error={formErrors.displayName}
            >
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={isBusy || !isNgn}
                autoComplete="organization"
              />
            </Field>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field
                id="payment-first-name"
                label="Owner first name"
                error={formErrors.firstName}
              >
                <Input
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  disabled={isBusy || !isNgn}
                  autoComplete="given-name"
                />
              </Field>
              <Field
                id="payment-last-name"
                label="Owner last name"
                error={formErrors.lastName}
              >
                <Input
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  disabled={isBusy || !isNgn}
                  autoComplete="family-name"
                />
              </Field>
            </div>

            <Field
              id="payment-email"
              label="Contact email"
              error={formErrors.email}
            >
              <Input
                type="email"
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={isBusy || !isNgn}
                autoComplete="email"
              />
            </Field>

            <div className="mt-1 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Button
                type="submit"
                size={variant === "onboarding" ? "lg" : "md"}
                className="w-full sm:w-auto"
                disabled={isBusy || !isNgn}
                isLoading={pendingAction === "start"}
              >
                Set up online payments
              </Button>
              {variant === "onboarding" && onSkip ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  className="w-full sm:w-auto"
                  onClick={onSkip}
                  disabled={isBusy}
                >
                  Skip for now
                </Button>
              ) : null}
            </div>
          </form>
        </div>
      ) : null}

      {viewState === "pending" ? (
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone="muted">Under review</StatusPill>
          </div>
          <p className="text-muted text-[15px] text-pretty">
            Bachs is reviewing your verification details. Online payments will
            turn on as soon as verification finishes.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => void handleRefresh()}
              disabled={isBusy}
              isLoading={pendingAction === "refresh"}
            >
              Refresh status
            </Button>
            {isNgn ? (
              <Button
                variant="dark"
                className="w-full sm:w-auto"
                onClick={handleResume}
                disabled={isBusy}
                isLoading={pendingAction === "resume"}
              >
                Continue setup
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {viewState === "incomplete" ? (
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone="danger">Action needed</StatusPill>
          </div>
          <p className="text-muted text-[15px] text-pretty">
            More details are needed before you can accept online payments.
            Resume verification with Bachs to finish setting up your payout
            account.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            {isNgn ? (
              <Button
                variant="primary"
                className="w-full sm:w-auto"
                onClick={handleResume}
                disabled={isBusy}
                isLoading={pendingAction === "resume"}
              >
                Resume setup
              </Button>
            ) : null}
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => void handleRefresh()}
              disabled={isBusy}
              isLoading={pendingAction === "refresh"}
            >
              Refresh status
            </Button>
          </div>
        </div>
      ) : null}

      {viewState === "restricted" ? (
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone="danger">
              {isClosed ? "Closed" : "Restricted"}
            </StatusPill>
          </div>
          <p className="text-muted text-[15px] text-pretty">
            {isClosed
              ? "This payment account is closed and cannot accept online payments. Contact support for help."
              : "Online payments are currently restricted on this account. Update your verification details with Bachs or contact support for help."}
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            {!isClosed && isNgn ? (
              <Button
                variant="primary"
                className="w-full sm:w-auto"
                onClick={handleResume}
                disabled={isBusy}
                isLoading={pendingAction === "resume"}
              >
                Update account details
              </Button>
            ) : null}
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => void handleRefresh()}
              disabled={isBusy}
              isLoading={pendingAction === "refresh"}
            >
              Refresh status
            </Button>
            <Link
              href="/support"
              className="text-accent-ink hover:text-ink text-sm font-semibold underline underline-offset-4"
            >
              Contact support
            </Link>
          </div>
        </div>
      ) : null}

      {viewState === "failed_payout" ? (
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone="danger">Payout issue</StatusPill>
          </div>
          <p className="text-muted text-[15px] text-pretty">
            Your account is verified, but payouts are paused or your NGN payout
            bank account needs attention. Update your payout bank details so
            settlements can go through.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            {isNgn ? (
              <Button
                variant="primary"
                className="w-full sm:w-auto"
                onClick={handleResume}
                disabled={isBusy}
                isLoading={pendingAction === "resume"}
              >
                Update payout bank
              </Button>
            ) : null}
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => void handleRefresh()}
              disabled={isBusy}
              isLoading={pendingAction === "refresh"}
            >
              Refresh status
            </Button>
          </div>
        </div>
      ) : null}

      {viewState === "active" ? (
        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone="accent">Active</StatusPill>
          </div>
          <p className="text-muted text-[15px] text-pretty">
            Your payment account is active and ready for NGN card and bank
            transfer payouts.
            {!status.canCollect
              ? " Online checkout will go live once checkout access is enabled for your account."
              : ""}
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <Button
              variant="dark"
              className="w-full sm:w-auto"
              onClick={handleDashboard}
              disabled={isBusy}
              isLoading={pendingAction === "dashboard"}
            >
              Open payout dashboard
            </Button>
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => void handleRefresh()}
              disabled={isBusy}
              isLoading={pendingAction === "refresh"}
            >
              Refresh status
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
