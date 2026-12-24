import "server-only";

import { randomUUID } from "node:crypto";
import type { MessageTemplateKey, Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getAccountEmailSender } from "@/modules/communications/account-email";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import type { loadBranding } from "@/modules/system-admin/branding";

/** Queues one automatic-charge email in the club's name, inside the caller's transaction (#2366). */
export async function queueAutopayEmail(
  tx: Prisma.TransactionClient,
  input: {
    branding: Awaited<ReturnType<typeof loadBranding>>;
    templateKey: MessageTemplateKey;
    to: string;
    clubName: string;
    content: { subject: string; bodyText: string };
    organizationId: string;
    idempotencyKey: string;
    metadata?: Record<string, string>;
  },
): Promise<string> {
  const sender = getAccountEmailSender(input.branding);
  const message = await tx.messageOutbox.create({
    data: {
      eventId: null,
      templateKey: input.templateKey,
      recipientKind: "ACCOUNT",
      recipientEmail: input.to,
      recipientName: null,
      senderNameSnapshot: input.clubName.slice(0, 120),
      senderEmailSnapshot: sender.address,
      replyToEmailSnapshot: sender.replyTo,
      subjectSnapshot: input.content.subject,
      bodyTextSnapshot: input.content.bodyText,
      metadata: { trigger: input.templateKey, accountEmail: true, realDelivery: true, organizationId: input.organizationId, ...input.metadata },
      idempotencyKey: input.idempotencyKey,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  return message.id;
}

/** Sends what was just queued; what does not go now stays queued for the sweep. */
export async function deliverAutopayEmails(messageIds: string[]): Promise<void> {
  if (messageIds.length === 0) return;
  try {
    await processAccountEmailQueue({ messageIds, limit: Math.min(messageIds.length, EMAIL_DELIVERY_BATCH_SIZE) });
  } catch (error) {
    logError("Automatic charge emails were queued but could not be delivered immediately", error);
  }
}
