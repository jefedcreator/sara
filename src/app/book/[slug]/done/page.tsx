import { type Metadata } from "next";
import { redirect } from "next/navigation";

import { AwaitConfirmation } from "@/components/book/await-confirmation";
import { PublicError } from "@/components/public-error";
import { Button } from "@/primitives";
import { getBookingReceipt } from "@/server";
import { bookingWhen } from "@/utils/format";
import { pageMetadata } from "@/utils/metadata";
import { paymentStatusText } from "@/utils/payment-status";
import { publicPath } from "@/utils/public-links";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const PREVIEW: Record<string, (when: string) => string> = {
  CONFIRMED: (when) => `Booked and paid for ${when}.`,
  PENDING: (when) => `Confirming payment for ${when}.`,
  CANCELLED: (when) => `The booking for ${when} was cancelled.`,
};

/*
 * The customer's own confirmation, so never indexed. The card is the
 * service's (../opengraph-image.tsx), named outright: a child segment that
 * sets openGraph doesn't inherit its parent's image file.
 */
export async function generateMetadata({
  params,
  searchParams,
}: Props): Promise<Metadata> {
  const { slug } = await params;
  const { b } = await searchParams;
  const book = `/book/${encodeURIComponent(slug)}`;
  const path = `${book}/done`;
  const image = { url: `${book}/opengraph-image`, alt: "Book a time" };
  const booking =
    typeof b === "string" ? await getBookingReceipt(b).catch(() => null) : null;

  if (booking?.serviceSlug !== slug) {
    return pageMetadata({
      title: "Your booking · Sara",
      description: "Your booking confirmation.",
      path,
      image,
      index: false,
    });
  }
  const when = bookingWhen({
    bookingMode: booking.bookingMode,
    startTime: booking.startTime,
    endTime: booking.endTime,
    units: booking.units,
  });
  return pageMetadata({
    title: `${booking.serviceName} with ${booking.businessName}`,
    description: (PREVIEW[booking.status] ?? PREVIEW.CONFIRMED!)(when),
    path,
    image,
    index: false,
  });
}

/**
 * Post-checkout landing for booking links. Never treats redirect query params
 * as proof of payment; always reads the persisted booking and checkout attempt
 * state on the server.
 */
export default async function BookingDonePage({ params, searchParams }: Props) {
  const { slug } = await params;
  const query = await searchParams;
  const bookingSlug = typeof query.b === "string" ? query.b : null;
  const reference =
    typeof query.reference === "string"
      ? query.reference
      : typeof query.trxref === "string"
      ? query.trxref
      : null;

  if (reference) {
    const search = new URLSearchParams({ reference });
    if (bookingSlug) {
      search.set("b", bookingSlug);
    }
    redirect(`/api/webhooks/paystack?${search.toString()}`);
  }

  const booking = bookingSlug
    ? await getBookingReceipt(bookingSlug).catch((error: unknown) => {
        console.error("[book/done] lookup failed:", error);
        return null;
      })
    : null;

  // An unknown booking, or one for a different service than the URL claims.
  if (booking?.serviceSlug !== slug) {
    return (
      <PublicError
        title="We couldn't find that booking."
        body="If you paid, your confirmation email is on its way. You can also book again from the service's link."
      >
        <Button asChild variant="secondary">
          <a href={`/book/${encodeURIComponent(slug)}`}>Back to booking</a>
        </Button>
      </PublicError>
    );
  }

  const statusPath = publicPath("booking", booking.publicId);

  if (booking.status === "CONFIRMED" || booking.status === "COMPLETED") {
    redirect(statusPath);
  }

  const when = bookingWhen({
    bookingMode: booking.bookingMode,
    startTime: booking.startTime,
    endTime: booking.endTime,
    units: booking.units,
  });

  if (booking.paymentStatus === "review") {
    return (
      <PublicError
        title={paymentStatusText("review")}
        body={`${booking.serviceName} with ${booking.businessName}, ${when}. Keep your booking link to check back later.`}
      >
        <div className="flex flex-wrap gap-3">
          <Button asChild variant="secondary">
            <a href={statusPath}>View booking status</a>
          </Button>
          <Button asChild variant="ghost">
            <a href="/support">Get help</a>
          </Button>
        </div>
      </PublicError>
    );
  }

  if (booking.status === "CANCELLED") {
    return (
      <PublicError
        title="This booking was cancelled."
        body={`${booking.serviceName} with ${booking.businessName}, ${when}.${booking.canBookAgain ? " Pick another time if you'd still like to come." : ""}`}
      >
        {booking.canBookAgain ? (
          <Button asChild>
            <a href={`/book/${encodeURIComponent(slug)}`}>Pick another time</a>
          </Button>
        ) : null}
      </PublicError>
    );
  }

  if (booking.paymentStatus === "retry") {
    return (
      <PublicError
        title={paymentStatusText("retry")}
        body={`${booking.serviceName} with ${booking.businessName}, ${when}.`}
      >
        {booking.canBookAgain ? (
          <Button asChild>
            <a href={`/book/${encodeURIComponent(slug)}`}>Book again</a>
          </Button>
        ) : (
          <Button asChild variant="secondary">
            <a href={statusPath}>View booking</a>
          </Button>
        )}
      </PublicError>
    );
  }

  if (booking.status === "PENDING") {
    return (
      <PublicError
        title={paymentStatusText("checking")}
        body={`${booking.serviceName} with ${booking.businessName}, ${when}. This usually takes a few seconds.`}
      >
        <AwaitConfirmation statusPath={statusPath} />
      </PublicError>
    );
  }

  return (
    <PublicError
      title={paymentStatusText("paid")}
      body={`See you ${when}. Your confirmation is in your email, and you'll get a reminder the day before.`}
    >
      <>
        <p className="rounded-bubble border-line bg-canvas shadow-bubble w-fit max-w-full rounded-bl-[6px] border px-3.5 py-2.5 text-[14.5px] leading-normal">
          ✅ {booking.serviceName} with {booking.businessName}, {when}. Paid.
        </p>
        <div className="mt-6">
          <Button asChild variant="secondary">
            <a href={statusPath}>View your booking</a>
          </Button>
        </div>
      </>
    </PublicError>
  );
}
