import "server-only";

import { randomUUID } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { logError, logInfo } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { supportReplyCopyContent, supportReplyEmailContent, type CopiedAdult } from "@/modules/support/problem-report-copy-content";
import { findSupportYouth } from "@/modules/support/support-youth";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { loadBranding } from "@/modules/system-admin/branding";

export type SupportReplyEmailResult = { email: "sent" | "queued" | "failed" | "skipped" | "held"; copiedTo: CopiedAdult | null };

type Content = { subject: string; bodyText: string; bodyHtml: string };

/** Queue one reply email and try to send it now. */
async function deliver(recipient: string, content: Content, idempotencyKey: string, reportId: string, reference: string): Promise<"sent" | "queued" | "failed" | "skipped"> {
  try {
    const sender = getAccountEmailSender(await loadBranding());
    const message = await getPrisma().messageOutbox.create({
      data: {
        eventId: null,
        templateKey: "SUPPORT_REQUEST_REPLY",
        recipientKind: "ACCOUNT",
        recipientEmail: recipient,
        recipientName: null,
        senderNameSnapshot: sender.name,
        senderEmailSnapshot: sender.address,
        replyToEmailSnapshot: sender.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        bodyHtmlSnapshot: content.bodyHtml,
        metadata: { trigger: "SUPPORT_REQUEST_REPLY", reportId, accountEmail: true, realDelivery: true },
        idempotencyKey,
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
      logError("A support reply could not be delivered now.", error, { reference });
      return "queued";
    }
  } catch (error) {
    logError("A support reply could not be queued.", error, { reference });
    return "skipped";
  }
}

/**
 * Email one reply to the person who sent the request. Signed-in staff wrote it, so there is no public rate limit.
 * Best-effort: the reply is already saved, and the result says what happened to the email.
 *
 * A youth director request from someone under 18 is never a one-to-one email: a parent, else the club director, gets
 * the same reply first. The replier may choose a different adult. When no adult can be reached, or the age check fails,
 * nothing is emailed ("held").
 */
export async function sendSupportReplyEmail(input: {
  reportId: string;
  replyId: string;
  reference: string;
  reply: string;
  completed: boolean;
  recipient: string | null;
  canReadOnline: boolean;
  youthCheck?: { accountId: string | null; email: string | null } | null;
  /** The adult the replier chose. Only that address is copied, never the automatic one. */
  copyTo?: string | null;
}): Promise<SupportReplyEmailResult> {
  const address = input.recipient?.trim().toLowerCase();
  if (!address) return { email: "skipped", copiedTo: null };
  let link: string | null;
  let productName: string;
  try {
    if (!isAccountEmailConfigured()) {
      logInfo("A support reply was not emailed because account email is not configured.", { reference: input.reference });
      return { email: "skipped", copiedTo: null };
    }
    productName = (await loadBranding()).productName;
    link = input.canReadOnline ? new URL("/support", getServerEnv().APP_BASE_URL).toString() : null;
  } catch (error) {
    logError("A support reply could not be queued.", error, { reference: input.reference });
    return { email: "skipped", copiedTo: null };
  }

  let copiedTo: CopiedAdult | null = null;
  if (input.youthCheck) {
    const chosen = input.copyTo?.trim().toLowerCase() || null;
    try {
      let adults: { email: string; relation: CopiedAdult }[] = [];
      let name: string | null = null;
      let recognized = false;
      if (chosen) {
        // A choice stands alone: it never falls back to the adult the replier chose to leave out.
        const own = canonicalEmail(chosen) === canonicalEmail(address);
        const youth = await findSupportYouth(input.youthCheck, new Date(), { everyAdult: true });
        if (own || await findSupportYouth({ accountId: null, email: chosen })) return { email: "held", copiedTo: null };
        name = youth?.name ?? null;
        recognized = Boolean(youth);
        adults = [{ email: chosen, relation: youth?.adults.find((adult) => adult.email === chosen)?.relation ?? "adult" }];
      } else {
        const youth = await findSupportYouth(input.youthCheck);
        // A reply already addressed to their parent or director needs no copy.
        if (youth && !youth.adults.some((adult) => adult.email === address)) {
          if (youth.adults.length === 0) return { email: "held", copiedTo: null };
          name = youth.name;
          recognized = true;
          adults = youth.adults;
        }
      }
      if (adults.length > 0) {
        const content = supportReplyCopyContent({ reference: input.reference, reply: input.reply, productName, name, recognized });
        for (const [index, adult] of adults.entries()) {
          const result = await deliver(adult.email, content, `support-reply-copy:${input.replyId}:${index}`, input.reportId, input.reference);
          if (result === "sent" || result === "queued") copiedTo ??= adult.relation;
        }
        if (!copiedTo) return { email: "held", copiedTo: null };
      }
    } catch (error) {
      logError("A support reply was held because the sender's age could not be checked.", error, { reference: input.reference });
      return { email: "held", copiedTo: null };
    }
  }

  const content = supportReplyEmailContent({ reference: input.reference, reply: input.reply, completed: input.completed, productName, link, copiedTo });
  return { email: await deliver(address, content, `support-reply:${input.replyId}`, input.reportId, input.reference), copiedTo };
}
