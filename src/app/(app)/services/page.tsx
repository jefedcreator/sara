import { type Metadata } from "next";

import { appBaseUrl } from "@/utils/url";
import { AppError } from "@/components/app-error";
import { ServicesPageClient } from "@/components/services/services-page-client";
import {
  getBusinessPaymentReady,
  getServices,
  requireBusiness,
  toBusinessProfile,
} from "@/server";
import { cardMetadata } from "@/utils/metadata";

export const metadata: Metadata = cardMetadata("services", {
  path: "/services",
  index: false,
});

export default async function ServicesPage() {
  const { business } = await requireBusiness("/services");

  let services, isPaymentReady;
  try {
    [services, isPaymentReady] = await Promise.all([
      getServices(business.id),
      getBusinessPaymentReady(business.id),
    ]);
  } catch (error) {
    console.error("[services] failed to load:", error);
    return <AppError title="Your services didn't load." />;
  }

  const profile = toBusinessProfile(business, isPaymentReady);

  return (
    <ServicesPageClient
      initialServices={services}
      currency={profile.currency}
      publicBaseUrl={appBaseUrl()}
      isPaymentReady={profile.isPaymentReady}
    />
  );
}
