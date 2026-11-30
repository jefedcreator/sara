import { ArrowUpRight, EnvelopeSimple } from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";
import Link from "next/link";

import {
  FAQ_ANSWER,
  FAQ_SUMMARY,
  WRAP,
} from "@/components/landing/page-styles";
import {
  SUPPORT_GROUPS,
  SUPPORT_INTRO,
  SUPPORT_TIP,
} from "@/components/support/support-content";
import { Button, Wordmark } from "@/primitives";
import { cn } from "@/utils/cn";
import { SUPPORT_EMAIL, supportMailto } from "@/utils/support";

export const metadata: Metadata = {
  title: "Support · Sara",
  description:
    "Get help running your business on Sara: write to support, or find quick answers about bookings, orders, invoices and your account.",
};

const mailto = supportMailto("Sara support");

export default function SupportPage() {
  return (
    <div className="bg-canvas text-ink min-h-dvh">
      <header className="border-line border-b">
        <div className={cn(WRAP, "flex h-16 items-center")}>
          <Wordmark href="/" />
        </div>
      </header>

      <main className={cn(WRAP, "max-w-3xl py-12 md:py-20")}>
        <h1 className="font-display text-[clamp(2.6rem,1.4rem+5.4vw,5.1rem)] leading-[1.02] font-[360] tracking-[-0.04em] text-balance">
          How can we help?
        </h1>
        <p className="text-muted mt-4 max-w-[52ch] text-lg text-pretty">
          {SUPPORT_INTRO}
        </p>

        <a
          href={mailto}
          className="border-line bg-surface hover:bg-accent-soft rounded-panel mt-8 flex w-full items-center gap-3 border px-4 py-5 no-underline transition-colors sm:gap-4 sm:p-6"
        >
          <span className="bg-accent-soft text-accent-ink grid size-10 shrink-0 place-items-center rounded-full">
            <EnvelopeSimple className="size-5" aria-hidden="true" />
          </span>
          <span className="min-w-0">
            <span className="text-ink block font-semibold">Email support</span>
            <span className="text-accent-ink block wrap-anywhere">
              {SUPPORT_EMAIL}
            </span>
          </span>
          <ArrowUpRight
            className="text-accent-ink ml-auto size-5 shrink-0"
            aria-hidden="true"
          />
        </a>
        <p className="text-muted mt-4 max-w-[60ch] text-pretty">
          {SUPPORT_TIP}
        </p>

        <section
          id="faqs"
          aria-labelledby="support-faqs"
          className="mt-16 scroll-mt-6 md:mt-20"
        >
          <h2
            id="support-faqs"
            className="font-display text-[clamp(1.9rem,1.3rem+2.2vw,3rem)] leading-[1.06] font-normal tracking-[-0.035em]"
          >
            FAQs
          </h2>
          <div className="mt-8 grid gap-10">
            {SUPPORT_GROUPS.map(({ id, title, items, link }) => (
              <section key={id} aria-labelledby={id}>
                <h3
                  id={id}
                  className="font-display mb-4 text-xl font-medium tracking-[-0.02em]"
                >
                  {title}
                </h3>
                <div className="border-line border-t">
                  {items.map(({ q, a }) => (
                    <details key={q} className="group/faq border-line border-b">
                      <summary className={FAQ_SUMMARY}>{q}</summary>
                      <p className={FAQ_ANSWER}>{a}</p>
                    </details>
                  ))}
                </div>
                {link ? (
                  <Link
                    href={link.href}
                    className="text-accent-ink mt-2 inline-flex min-h-11 items-center font-semibold underline underline-offset-4"
                  >
                    {link.label}
                  </Link>
                ) : null}
              </section>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="still-need-help"
          className="rounded-panel bg-surface mt-16 p-6 sm:p-8"
        >
          <h2
            id="still-need-help"
            className="font-display text-2xl font-medium tracking-[-0.02em]"
          >
            Still need help?
          </h2>
          <p className="text-muted mt-2">Tell us where you got stuck.</p>
          <Button asChild variant="secondary" className="mt-4">
            <a href={mailto}>{SUPPORT_EMAIL}</a>
          </Button>
        </section>
      </main>
    </div>
  );
}
