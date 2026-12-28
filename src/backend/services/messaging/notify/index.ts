import { env } from "@/env";
import { db } from "@/server/db";
import { adapterFor } from "../channels/registry";
import { whatsAppAdapter } from "../channels/whatsapp";

/** Meta's "more than 24 hours since the customer last messaged" error. */
const OUTSIDE_WINDOW = 131047;

export interface NotifyDeliveryResult {
  attempted: number;
  delivered: number;
  failed: number;
  /**
   * True when at least one non-idempotent send ended in an uncertain state
   * (e.g., transport exception or partial multi-channel delivery) where a
   * blind retry could duplicate a message.
   */
  uncertain: boolean;
}

class OwnerNotifier {
  async notify(businessId: string, text: string): Promise<void> {
    await this.notifyStrict(businessId, text);
  }

  async notifyStrict(
    businessId: string,
    text: string,
  ): Promise<NotifyDeliveryResult> {
    const identities = await db.chatIdentity.findMany({
      where: { businessId },
      select: { channel: true, externalId: true },
    });

    if (identities.length === 0) {
      return { attempted: 0, delivered: 0, failed: 0, uncertain: false };
    }

    const outcomes = await Promise.all(
      identities.map(async (identity): Promise<"ok" | "rejected" | "uncertain"> => {
        try {
          const result = await adapterFor(identity.channel).send(
            identity.externalId,
            { text },
          );

          if (result.ok) {
            return "ok";
          }

          // Free text only reaches an owner who messaged Sara in the last 24
          // hours; past that WhatsApp takes a template and nothing else.
          const template = env.WHATSAPP_ALERT_TEMPLATE;
          if (
            result.code === OUTSIDE_WINDOW &&
            identity.channel === "WHATSAPP" &&
            template
          ) {
            const templateResult = await whatsAppAdapter.sendTemplate(
              identity.externalId,
              {
                name: template,
                language: env.WHATSAPP_ALERT_TEMPLATE_LANGUAGE || "en",
                // Meta refuses line breaks in a parameter.
                bodyParams: [text.replace(/\s*[\r\n]+\s*/g, " · ")],
              },
            );
            return templateResult.ok ? "ok" : "rejected";
          }

          return "rejected";
        } catch (error: any) {
          console.warn(
            `[OwnerNotifier] failed to notify ${identity.channel}:${identity.externalId}:`,
            error?.message ?? error,
          );
          return "uncertain";
        }
      }),
    );

    const delivered = outcomes.filter((o) => o === "ok").length;
    const failed = outcomes.length - delivered;
    const anyUncertain = outcomes.some((o) => o === "uncertain");
    const partialDelivery = delivered > 0 && failed > 0;

    return {
      attempted: identities.length,
      delivered,
      failed,
      uncertain: anyUncertain || partialDelivery,
    };
  }
}

export const ownerNotifier = new OwnerNotifier();
