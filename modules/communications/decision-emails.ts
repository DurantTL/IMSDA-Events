import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { AccountEmailNotConfiguredError, getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { directorGrantIsActive } from "@/modules/organizations/director-grants-domain";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * The one email that tells a person staff turned down, cancelled or returned what they asked for or sent in, with the
 * reason staff typed. Account email (no event sender): queued in the caller's transaction and delivered after it commits.
 * The reason goes in the body only, never into audit metadata. Only new decisions send it; saved reasons are never resent.
 */

export type DecisionEmailKey = "CLUB_FORM_DELETION_DECLINED" | "CONFERENCE_CLUB_ORDER_CANCELLED" | "ADVENTURER_REPORT_RETURNED";

export type DecisionRecipient = { email: string; name: string };

/** Typed text goes into a body delivery scans for `{{...}}` sentinels: braces are broken up so it can never look like one. */
const plain = (value: string) => value.replaceAll("{{", "{ {").replaceAll("}}", "} }");

/** The club's active director and deputy. */
export async function clubLeaderRecipients(tx: Prisma.TransactionClient, organizationId: string, now = new Date()): Promise<DecisionRecipient[]> {
  const grants = await tx.clubDirectorGrant.findMany({
    where: { organizationId, role: { in: ["DIRECTOR", "DEPUTY"] }, revokedAt: null, attendeeAccount: { disabledAt: null, status: "ACTIVE" } },
    select: { role: true, effectiveFrom: true, effectiveTo: true, revokedAt: true, attendeeAccount: { select: { displayName: true, email: true } } },
  });
  return grants.filter((grant) => directorGrantIsActive(grant, now)).map((grant) => ({ email: grant.attendeeAccount.email, name: grant.attendeeAccount.displayName }));
}

export async function queueDecisionEmails(tx: Prisma.TransactionClient, input: {
  templateKey: DecisionEmailKey;
  recipients: DecisionRecipient[];
  subject: string;
  /** What happened, in plain words. */
  paragraphs: string[];
  /** What staff typed. Blank leaves the line out. */
  reason: string;
  /** Unique for this one decision; the recipient's address is added to it. */
  decisionKey: string;
  metadata: Record<string, string>;
}): Promise<string[]> {
  const branding = await loadBranding(tx);
  let from;
  try {
    from = getAccountEmailSender(branding);
  } catch (error) {
    if (error instanceof AccountEmailNotConfiguredError) return [];
    throw error;
  }
  const reason = input.reason.trim();
  const bodyText = plain([
    "Hello,",
    "",
    ...input.paragraphs.flatMap((paragraph) => [paragraph, ""]),
    ...(reason ? ["Reason:", reason, ""] : []),
    branding.productName,
  ].join("\n"));
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const recipient of input.recipients) {
    const email = recipient.email.trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const message = await tx.messageOutbox.create({
      data: {
        eventId: null,
        templateKey: input.templateKey,
        recipientKind: "ACCOUNT",
        recipientEmail: email,
        recipientName: recipient.name.trim() || null,
        senderNameSnapshot: from.name,
        senderEmailSnapshot: from.address,
        replyToEmailSnapshot: from.replyTo,
        subjectSnapshot: plain(input.subject),
        bodyTextSnapshot: bodyText,
        metadata: { ...input.metadata, trigger: input.templateKey, accountEmail: true, realDelivery: true },
        idempotencyKey: `${input.decisionKey}:${email}`,
        correlationId: randomUUID(),
        status: "PENDING",
      },
      select: { id: true },
    });
    ids.push(message.id);
  }
  return ids;
}

/** Best-effort delivery after the transaction commits. Never throws; the outbox sweep retries what fails. */
export async function deliverDecisionEmails(messageIds: readonly string[]): Promise<void> {
  if (messageIds.length === 0 || !isAccountEmailConfigured()) return;
  try {
    await processAccountEmailQueue({ messageIds: [...messageIds] });
  } catch (error) {
    logError("A decision email could not be delivered now.", error, { count: messageIds.length });
  }
}
