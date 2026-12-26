import "server-only";

import { randomUUID } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { logError, logInfo } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { supportReplyEmailContent } from "@/modules/support/problem-report-copy-content";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Email one reply to the one person who sent the request. A system administrator wrote it, so there is no public rate
 * limit. Best-effort: the reply is already saved, and the result says what happened to the email.
 */
export async function sendSupportReplyEmail(input: {
  reportId: string;
  replyId: string;
  reference: string;
  reply: string;
  completed: boolean;
  recipient: string | null;
  canReadOnline: boolean;
}): Promise<"sent" | "queued" | "failed" | "skipped"> {
  const address = input.recipient?.trim().toLowerCase();
  if (!address) return "skipped";
  try {
    if (!isAccountEmailConfigured()) {
      logInfo("A support reply was not emailed because account email is not configured.", { reference: input.reference });
      return "skipped";
    }
    const branding = await loadBranding();
    const sender = getAccountEmailSender(branding);
    const link = input.canReadOnline ? new URL("/support", getServerEnv().APP_BASE_URL).toString() : null;
    const content = supportReplyEmailContent({ reference: input.reference, reply: input.reply, completed: input.completed, productName: branding.productName, link });
    const message = await getPrisma().messageOutbox.create({
      data: {
        eventId: null,
        templateKey: "SUPPORT_REQUEST_REPLY",
        recipientKind: "ACCOUNT",
        recipientEmail: address,
        recipientName: null,
        senderNameSnapshot: sender.name,
        senderEmailSnapshot: sender.address,
        replyToEmailSnapshot: sender.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        bodyHtmlSnapshot: content.bodyHtml,
        metadata: { trigger: "SUPPORT_REQUEST_REPLY", reportId: input.reportId, accountEmail: true, realDelivery: true },
        idempotencyKey: `support-reply:${input.replyId}`,
        correlationId: randomUUID(),
        status: "PENDING",
      },
      select: { id: true },
    });
    try {
      const result = await processAccountEmailQueue({ messageIds: [message.id], limit: 1 });
      if (result.sentIds.includes(message.id)) return "sent";
      if (result.failedIds.includes(message.id)) return "failed";
      // A suppressed address (an earlier bounce or complaint) is in neither list, and will never be sent.
      const row = await getPrisma().messageOutbox.findUnique({ where: { id: message.id }, select: { status: true } });
      return row?.status === "SUPPRESSED" ? "failed" : "queued";
    } catch (error) {
      // Saved in the outbox; the sweep tries again.
      logError("A support reply could not be delivered now.", error, { reference: input.reference });
      return "queued";
    }
  } catch (error) {
    logError("A support reply could not be queued.", error, { reference: input.reference });
    return "skipped";
  }
}
