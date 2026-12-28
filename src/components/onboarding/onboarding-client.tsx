"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { isAxiosError } from "axios";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { OwnerPaymentStatus, Sells } from "@/types";

import {
  businessSetupFormSchema,
  type BusinessSetupFormSchema,
} from "@/backend/validators/business.validator";
import {
  isChatLinkPath,
  PaymentSetup,
} from "@/components/settings/payment-setup";
import { SetupShell } from "@/components/setup-shell";
import { useCreateBusinessMutation } from "@/hooks/mutations/use-business-mutations";
import {
  ArrowDisc,
  Button,
  Field,
  Input,
  Notice,
  Segmented,
} from "@/primitives";
import { errorMessage } from "@/utils/axios";

const SELLING_OPTIONS = [
  { value: "SERVICES", label: "Services" },
  { value: "PRODUCTS", label: "Products" },
  { value: "BOTH", label: "Both" },
] as const satisfies readonly { value: Sells; label: string }[];

const UNSTARTED_STATUS: OwnerPaymentStatus = {
  connected: false,
  state: "NEW",
  enrolled: false,
  card: false,
  transfer: false,
  payouts: false,
  bankReady: false,
  canCollect: false,
  checkedAt: null,
};

interface OnboardingClientProps {
  next: string;
  defaultEmail: string;
  defaultOwnerName: string;
  platformFeeBps?: number;
}

/** Drops the "" an empty optional input leaves behind. */
function compact(values: BusinessSetupFormSchema) {
  return Object.fromEntries(
    Object.entries(values).filter(([, v]) => v !== ""),
  ) as Partial<BusinessSetupFormSchema> & { name: string };
}

/**
 * First run: save the NGN business profile first. If the owner came from a
 * one-time chat link (`/link`), finish chat linking immediately; otherwise
 * offer Bachs Connect payment verification or let them skip and finish later
 * in Settings.
 */
export function OnboardingClient({
  next,
  defaultEmail,
  defaultOwnerName,
  platformFeeBps,
}: OnboardingClientProps) {
  const router = useRouter();
  const [savedBusiness, setSavedBusiness] = useState<{
    name: string;
    email: string;
    currency: string;
  } | null>(null);
  const [sells, setSells] = useState<Sells>("SERVICES");
  const create = useCreateBusinessMutation();

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<BusinessSetupFormSchema>({
    resolver: zodResolver(businessSetupFormSchema),
    defaultValues: {
      name: "",
      phone: "",
      email: defaultEmail,
      address: "",
      city: "",
      state: "",
    },
  });

  if (savedBusiness) {
    return (
      <SetupShell
        step={2}
        title="Set up online payments."
        body="Verify your business with Bachs so customers can pay by card or bank transfer in NGN. You can also skip this for now and finish in Settings."
      >
        <PaymentSetup
          status={UNSTARTED_STATUS}
          businessName={savedBusiness.name}
          currency={savedBusiness.currency}
          defaultEmail={savedBusiness.email || defaultEmail}
          defaultOwnerName={defaultOwnerName}
          platformFeeBps={platformFeeBps}
          variant="onboarding"
          onSkip={() => {
            router.replace(next);
            router.refresh();
          }}
        />
      </SetupShell>
    );
  }

  const isWorking = create.isPending;

  return (
    <SetupShell
      step={1}
      title="Tell us about your business."
      body="Customers see your business name on your booking links and invoices. You can change any of this later."
    >
      <form
        noValidate
        autoComplete="off"
        onSubmit={handleSubmit((values) => {
          create.reset();
          create.mutate(
            {
              ...compact(values),
              sells,
              currency: "NGN",
              country: "Nigeria",
            },
            {
              onSuccess: (business) => {
                if (isChatLinkPath(next)) {
                  router.replace(next);
                  router.refresh();
                  return;
                }
                setSavedBusiness({
                  name: business.name,
                  email: business.email ?? values.email,
                  currency: business.currency,
                });
              },
              onError: (error) => {
                if (isAxiosError(error) && error.response?.status === 409) {
                  setError("name", {
                    message:
                      "That name is already on Sara. Add your area, like “Tobi Beauty Yaba”.",
                  });
                }
              },
            },
          );
        })}
        className="grid gap-4"
      >
        {create.isError &&
        !(isAxiosError(create.error) && create.error.response?.status === 409) ? (
          <Notice tone="danger">
            {errorMessage(
              create.error,
              "We couldn't save your business details. Please try again.",
            )}
          </Notice>
        ) : null}

        <Field id="name" label="Business name" error={errors.name?.message}>
          <Input autoComplete="organization" {...register("name")} />
        </Field>
        <div className="grid gap-1.5">
          <p className="text-ink-2 text-sm leading-[1.3] font-semibold">
            What do you sell?
          </p>
          <Segmented
            label="What do you sell?"
            value={sells}
            options={SELLING_OPTIONS}
            onChange={setSells}
          />
          <p className="text-muted text-[13px] leading-snug">
            You can change this later in Settings.
          </p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="phone"
            label="Phone (optional)"
            error={errors.phone?.message}
          >
            <Input type="tel" inputMode="tel" {...register("phone")} />
          </Field>
          <Field
            id="email"
            label="Email (optional)"
            error={errors.email?.message}
          >
            <Input type="email" inputMode="email" {...register("email")} />
          </Field>
        </div>
        <Field
          id="address"
          label="Address (optional)"
          hint="Used to work out distance for home-service bookings."
          error={errors.address?.message}
        >
          <Input {...register("address")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="city" label="City (optional)" error={errors.city?.message}>
            <Input {...register("city")} />
          </Field>
          <Field
            id="state"
            label="State (optional)"
            error={errors.state?.message}
          >
            <Input {...register("state")} />
          </Field>
        </div>
        <Button
          type="submit"
          size="lg"
          className="mt-2 w-full justify-between pr-2 sm:w-auto"
          isLoading={isWorking}
        >
          {isWorking ? "Saving your business…" : "Save and continue"}
          <ArrowDisc />
        </Button>
      </form>
    </SetupShell>
  );
}
