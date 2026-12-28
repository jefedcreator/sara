import { type Metadata } from "next";

import { AppError } from "@/components/app-error";
import { SettingsPageClient } from "@/components/settings/settings-page-client";
import {
  getBusinessHours,
  getClosures,
  getOwnerPaymentStatus,
  requireBusiness,
  toBusinessProfile,
} from "@/server";
import { cardMetadata } from "@/utils/metadata";

export const metadata: Metadata = cardMetadata("settings", {
  path: "/settings",
  index: false,
});

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { user, business } = await requireBusiness("/settings");
  const { calendar, payments } = await searchParams;

  let hours, closures, paymentInfo;
  try {
    [hours, closures, paymentInfo] = await Promise.all([
      getBusinessHours(business.id),
      getClosures(business.id),
      getOwnerPaymentStatus(business.id),
    ]);
  } catch (error) {
    console.error("[settings] failed to load:", error);
    return <AppError title="Your settings didn't load." />;
  }

  return (
    <SettingsPageClient
      profile={toBusinessProfile(business, paymentInfo.status.canCollect)}
      ownerName={user.name ?? ""}
      initialPaymentStatus={paymentInfo.status}
      platformFeeBps={paymentInfo.platformFeeBps}
      paymentsReturn={
        payments === "return" || payments === "refresh" ? payments : null
      }
      initialHours={hours}
      initialClosures={closures}
      calendarReturn={
        calendar === "connected" || calendar === "failed" ? calendar : null
      }
    />
  );
}
