import { type Metadata } from "next";

import { AppError } from "@/components/app-error";
import { ProductsPageClient } from "@/components/products/products-page-client";
import {
  getBusinessPaymentReady,
  getProducts,
  requireBusiness,
  toBusinessProfile,
} from "@/server";
import { cardMetadata } from "@/utils/metadata";
import { appBaseUrl } from "@/utils/url";

export const metadata: Metadata = cardMetadata("products", {
  path: "/products",
  index: false,
});

export default async function ProductsPage() {
  const { business } = await requireBusiness("/products");

  let products, isPaymentReady;
  try {
    [products, isPaymentReady] = await Promise.all([
      getProducts(business.id),
      getBusinessPaymentReady(business.id),
    ]);
  } catch (error) {
    console.error("[products] failed to load:", error);
    return <AppError title="Your products didn't load." />;
  }

  const profile = toBusinessProfile(business, isPaymentReady);

  return (
    <ProductsPageClient
      initialProducts={products}
      currency={profile.currency}
      publicBaseUrl={appBaseUrl()}
      isPaymentReady={profile.isPaymentReady}
      offersDelivery={profile.offersDelivery}
      offersPickup={profile.offersPickup}
    />
  );
}
