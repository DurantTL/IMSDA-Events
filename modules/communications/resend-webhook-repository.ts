import "server-only";

import { Prisma } from "@prisma/client";
import type { ResendWebhookEvent } from "@/integrations/email/resend-webhook";
import { isEmailPrimarySes } from "@/integrations/email/provider";
import { getPrisma } from "@/lib/prisma";
import { suppressAddress } from "@/modules/communications/email-suppression";
import { retireClubFormLinkForMessage } from "@/modules/club-forms/link-email";
import { retireClubMadeFormLinkForMessage } from "@/modules/club-made-forms/link-email";
import {
  mapResendDeliveryEvent,
  providerTransitionUpdate,
} from "@/modules/communications/provider-events";

export type ResendWebhookRecordResult = {
  duplicate: boolean;
  matchedMessageId: string | null;
  mappedStatus: string | null;
};

/**
 * The addresses a Resend event says to stop mailing (#1444): the recipients of a permanent bounce or a spam complaint.
 * A bounce whose type says it is not permanent, and any other event, suppresses nothing.
 */
export function resendSuppression(event: ResendWebhookEvent): { reason: "BOUNCE" | "COMPLAINT"; recipients: string[] } | null {
  const reason = event.type === "email.bounced" ? "BOUNCE" : event.type === "email.complained" ? "COMPLAINT" : null;
  if (!reason) return null;
  // A bounce that says it is not permanent (Resend: "Transient", "Undetermined") suppresses nothing. A complaint
  // always suppresses. A bounce with no type is treated as permanent (Resend's older payloads carry no type).
  const bounce = (event.data as { bounce?: { type?: unknown } }).bounce;
  const bounceType = typeof bounce?.type === "string" ? bounce.type.trim().toLowerCase() : null;
  if (reason === "BOUNCE" && bounceType !== null && bounceType !== "permanent") return null;
  const to = (event.data as { to?: unknown }).to;
  const recipients = (Array.isArray(to) ? to : [])
    .filter((value): value is string => typeof value === "string")
    // "Name <a@b.test>" or a bare address.
    .map((value) => (/<([^<>]+)>/.exec(value)?.[1] ?? value).trim().toLowerCase())
    .filter((value) => /^[^\s@<>]+@[^\s@<>]+$/.test(value));
  return recipients.length > 0 ? { reason, recipients: [...new Set(recipients)] } : null;
}

export async function recordResendWebhookEvent(
  providerEventId: string,
  event: ResendWebhookEvent,
): Promise<ResendWebhookRecordResult> {
  const prisma = getPrisma();
  const occurredAt = new Date(event.created_at);
  const providerMessageId = event.data.email_id;
  const transition = mapResendDeliveryEvent(event.type, occurredAt);

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.messageProviderEvent.findUnique({
        where: {
          provider_providerEventId: {
            provider: "RESEND",
            providerEventId,
          },
        },
        select: {
          messageOutboxId: true,
          mappedDeliveryStatus: true,
        },
      });
      if (existing) {
        return {
          duplicate: true,
          matchedMessageId: existing.messageOutboxId,
          mappedStatus: existing.mappedDeliveryStatus,
        };
      }

      const message = await tx.messageOutbox.findUnique({
        where: { providerMessageId },
        select: { id: true },
      });
      await tx.messageProviderEvent.create({
        data: {
          messageOutboxId: message?.id ?? null,
          provider: "RESEND",
          providerEventId,
          providerMessageId,
          eventType: event.type,
          mappedDeliveryStatus: transition?.status ?? null,
          occurredAt,
          // An event that matches no message yet is held only so it can be linked
          // when the send is recorded (email-delivery.ts). It may also belong to a
          // message whose event was deleted (#620), so it keeps what linking needs
          // (type, time, provider id) and not the recipient's address.
          payload: (message ? event : {
            type: event.type,
            created_at: event.created_at,
            data: { email_id: event.data.email_id },
          }) as Prisma.InputJsonValue,
        },
      });
      if (message && transition) {
        const applied = await tx.messageOutbox.updateMany({
          where: {
            id: message.id,
            OR: [
              { providerStatusAt: null },
              { providerDeliveryStatus: "ACCEPTED" },
              { providerStatusAt: { lte: transition.occurredAt } },
            ],
          },
          data: providerTransitionUpdate(transition),
        });
        // A bounce, failure or suppression means a club form link never reached its person (#610): withdraw it, but only
        // when this event actually applied (not an out-of-order one). A spam complaint arrives after delivery,
        // so it must not kill the parent's link. A message that carries no link matches nothing.
        if (applied.count > 0 && ["BOUNCED", "FAILED", "SUPPRESSED"].includes(transition.status)) {
          await retireClubFormLinkForMessage(tx, message.id, occurredAt);
          await retireClubMadeFormLinkForMessage(tx, message.id, occurredAt);
        }
      }
      // Resend and SES share one do-not-send list (#1444). Only while SES is the primary, so a late Resend report still
      // counts after the backup is switched off; a server that uses Resend alone keeps the behavior it had before.
      const suppression = isEmailPrimarySes() ? resendSuppression(event) : null;
      if (suppression) {
        for (const normalizedEmail of suppression.recipients) {
          await suppressAddress(tx, {
            normalizedEmail,
            reason: suppression.reason,
            provider: "RESEND",
            occurredAt,
            sourceProviderEventId: providerEventId,
            sourceMessageOutboxId: message?.id ?? null,
          });
        }
      }
      return {
        duplicate: false,
        matchedMessageId: message?.id ?? null,
        mappedStatus: transition?.status ?? null,
      };
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError
      && error.code === "P2002"
    ) {
      const existing = await prisma.messageProviderEvent.findUnique({
        where: {
          provider_providerEventId: {
            provider: "RESEND",
            providerEventId,
          },
        },
        select: {
          messageOutboxId: true,
          mappedDeliveryStatus: true,
        },
      });
      if (existing) {
        return {
          duplicate: true,
          matchedMessageId: existing.messageOutboxId,
          mappedStatus: existing.mappedDeliveryStatus,
        };
      }
    }
    throw error;
  }
}
