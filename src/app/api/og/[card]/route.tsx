import { z } from "zod";
import {
  pathParamValidatorMiddleware,
  withMiddleware,
} from "@/backend/middleware";
import { pageCard } from "@/server/og";
import { CARDS, isCardKey } from "@/utils/metadata";

const routePathSchema = z.object({ card: z.string().optional() });

/*
 * The fixed page cards (CARDS in utils/metadata), one per key, rendered at
 * build. Pages point at these through cardMetadata(); content cards (a
 * booking link, an invoice) are opengraph-image files next to their page.
 */

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(CARDS).map((card) => ({ card }));
}

export const GET = withMiddleware<null, z.output<typeof routePathSchema>, null>(
  async (request) => {
    const card = request.params?.card;
    if (!card || !isCardKey(card))
      return new Response("Not found", { status: 404 });
    return pageCard(card);
  },
  [pathParamValidatorMiddleware(routePathSchema)],
);
