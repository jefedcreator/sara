"use client";

import { Plus } from "@phosphor-icons/react/dist/ssr";
import { useSearchParams } from "next/navigation";
import { useQueryStates } from "nuqs";
import { useEffect, useRef, useState } from "react";
import type { Page, ReceiptDto, ServiceDto } from "@/types";

import { DOCUMENT_GRID, DocumentCardSkeleton } from "@/components/documents/document-card";
import { DocumentModal } from "@/components/documents/document-modal";
import { useCustomerQuery } from "@/hooks/queries/use-customers";
import { useReceiptsQuery } from "@/hooks/queries/use-receipts";
import { useDocumentComposer } from "@/hooks/use-document-composer";
import { Button, Notice, Pager } from "@/primitives";
import { errorMessage } from "@/utils/axios";
import { cn } from "@/utils/cn";
import { publicPath } from "@/utils/public-links";
import { receiptsParams } from "@/utils/url-state";

import { ReceiptRow } from "./receipt-row";

interface ReceiptsPageClientProps {
  currency: string;
  services: ServiceDto[];
  publicBaseUrl: string;
  initial: { page: number; data: Page<ReceiptDto> };
}

/**
 * Proof of payment. Online payments get one automatically; cash and
 * transfers are added here (or from an invoice's "Record payment").
 */
export function ReceiptsPageClient({ currency, services, publicBaseUrl, initial }: ReceiptsPageClientProps) {
  const [{ page }, setUrl] = useQueryStates(receiptsParams, { history: "push" });
  const query = useReceiptsQuery(page, initial);
  const composer = useDocumentComposer("receipt", currency);
  const rows = query.data?.data ?? [];
  const [notice, setNotice] = useState<string | null>(null);

  // A customer page can open this screen with `?compose=1&customer=<id>`.
  const searchParams = useSearchParams();
  const compose = searchParams.get("compose") === "1";
  const customerIdParam = searchParams.get("customer");
  const prefill = useCustomerQuery(compose ? (customerIdParam ?? "") : "");
  const composed = useRef<string | null>(null);

  useEffect(() => {
    if (!compose || !customerIdParam || composed.current === customerIdParam) return;
    if (prefill.data) {
      composed.current = customerIdParam;
      composer.start(undefined, prefill.data);
      return;
    }
    if (prefill.isError) {
      composed.current = customerIdParam;
      setNotice(errorMessage(prefill.error));
    }
  }, [compose, customerIdParam, prefill.data, prefill.isError, prefill.error, composer]);

  return (
    <div className="grid grid-cols-1 gap-6">
      <header className="flex flex-wrap items-end justify-between gap-5">
        <div>
          <h1 className="font-display text-[clamp(1.9rem,1.3rem+2.2vw,3rem)] leading-[1.06] font-normal tracking-[-0.035em]">
            Receipts
          </h1>
          <p className="text-muted mt-2 max-w-[52ch] text-pretty">
            Online payments get a receipt automatically. Add one here for cash or a transfer.
          </p>
        </div>
        <Button onClick={composer.start}>
          <Plus weight="bold" />
          New receipt
        </Button>
      </header>

      {notice ? <Notice tone="danger">{notice}</Notice> : null}

      {query.isPending ? (
        <div className={DOCUMENT_GRID}>
          {Array.from({ length: 3 }, (_, i) => (
            <DocumentCardSkeleton key={i} />
          ))}
        </div>
      ) : query.isError ? (
        <Notice tone="danger">Receipts didn&apos;t load. Refresh to try again.</Notice>
      ) : rows.length === 0 ? (
        <p className="rounded-card bg-surface text-muted px-5 py-6 text-[15px]">
          No receipts yet. They appear here when customers pay online or you record a manual sale.
        </p>
      ) : (
        <ul className={cn(DOCUMENT_GRID, query.isPlaceholderData && "opacity-60")}>
          {rows.map((receipt) => (
            <li key={receipt.id} className="grid grid-cols-1">
              <ReceiptRow
                receipt={receipt}
                link={`${publicBaseUrl}${publicPath("receipt", receipt.publicId)}`}
                onEdit={() => composer.start(receipt)}
              />
            </li>
          ))}
        </ul>
      )}

      <Pager
        page={page}
        totalPages={query.data?.totalPages ?? 1}
        onChange={(next) => void setUrl({ page: next })}
      />

      <DocumentModal {...composer.modal} services={services.filter((s) => s.isActive)} />
    </div>
  );
}
