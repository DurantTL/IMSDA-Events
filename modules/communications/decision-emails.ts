import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { AccountEmailNotConfiguredError, getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { suppressionNote } from "@/modules/communications/delivery-hold";
import { loadEventEmailSettings } from "@/modules/communications/effective-delivery";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { processQueuedMessageIdsAfterCommit } from "@/modules/communications/messaging-repository";
import { keptByHolds } from "@/modules/communications/message-retention";
import { lockHeldRecords } from "@/modules/legal-holds/held-records";
import { lodgingRecipient } from "@/modules/lodging/notices";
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

export type EventDecisionEmailKey = "MERCHANDISE_ORDER_CANCELLED" | "DAY_PASS_ORDER_CANCELLED" | "MEAL_ORDER_CANCELLED";

/**
 * The same email for an order on an event: it uses the event's sender and delivery setting and goes to the order's
 * registration contact, or to `buyer` when the order has no registration. Queued in the caller's transaction; returns
 * the id to deliver after it commits, or null when there is nobody to send to or delivery is off.
 */
export async function queueEventDecisionEmail(tx: Prisma.TransactionClient, input: {
  eventId: string;
  registrationId: string | null;
  buyer?: DecisionRecipient | null;
  templateKey: EventDecisionEmailKey;
  /** What was cancelled, such as "Your meal order was cancelled". The event's name is added to the subject. */
  heading: string;
  paragraphs: string[];
  reason: string;
  decisionKey: string;
  metadata: Record<string, string>;
}): Promise<string | null> {
  const registrant = input.registrationId ? await lodgingRecipient(tx, input.eventId, input.registrationId) : null;
  const recipient = registrant?.email ? registrant : input.buyer ?? null;
  const email = recipient?.email.trim().toLowerCase();
  if (!recipient || !email) return null;
  const eventName = registrant?.eventName ?? (await tx.event.findUnique({ where: { id: input.eventId }, select: { name: true } }))?.name ?? "the event";
  const settings = (await loadEventEmailSettings(tx, input.eventId))
    ?? { deliveryMode: "LOCAL_CAPTURE" as const, senderName: (await loadBranding(tx)).productName, senderEmail: null, replyToEmail: null };
  const holdNote = suppressionNote(settings);
  const message = await tx.messageOutbox.create({
    data: {
      eventId: input.eventId,
      registrationId: registrant ? input.registrationId : null,
      templateKey: input.templateKey,
      recipientKind: "REGISTRANT",
      recipientEmail: email,
      recipientName: recipient.name.trim() || null,
      senderNameSnapshot: settings.senderName,
      senderEmailSnapshot: settings.senderEmail,
      replyToEmailSnapshot: settings.replyToEmail,
      subjectSnapshot: plain(`${input.heading}: ${eventName}`),
      bodyTextSnapshot: plain([
        recipient.name.trim() ? `Hello ${recipient.name.trim()},` : "Hello,",
        "",
        ...input.paragraphs.flatMap((paragraph) => [paragraph, ""]),
        ...(input.reason.trim() ? ["Reason:", input.reason.trim(), ""] : []),
        eventName,
      ].join("\n")),
      metadata: { ...input.metadata, trigger: input.templateKey, deliveryMode: settings.deliveryMode, realDelivery: settings.deliveryMode === "EXTERNAL_EMAIL" },
      idempotencyKey: input.decisionKey,
      correlationId: randomUUID(),
      status: holdNote === null ? "PENDING" : "SUPPRESSED",
      lastError: holdNote,
    },
    select: { id: true, status: true },
  });
  return message.status === "PENDING" ? message.id : null;
}

/**
 * A day pass buyer's details can be deleted (cleared by staff, or 90 days after the event). The cancellation email is a
 * second copy of the name, address and typed reason, so it and any retried copy of it go in the same transaction, sent or
 * not. As for all message history (site rule A17), a message under a legal hold is kept.
 */
export async function removeDayPassCancelEmails(tx: Prisma.TransactionClient, eventId: string, orderIds: readonly string[]) {
  if (orderIds.length === 0) return;
  const select = { id: true, recipientEmail: true, recipientName: true, subjectSnapshot: true, bodyTextSnapshot: true } as const;
  let found = await tx.messageOutbox.findMany({
    where: { eventId, templateKey: "DAY_PASS_ORDER_CANCELLED", OR: orderIds.map((id) => ({ metadata: { path: ["dayPassOrderId"], equals: id } })) },
    select,
  });
  const rows = [...found];
  // A retry is a new row with its own metadata, linked only to the one it copied; a retry can be retried again.
  while (found.length > 0) {
    found = await tx.messageOutbox.findMany({ where: { retryOfMessageId: { in: found.map((row) => row.id) }, id: { notIn: rows.map((row) => row.id) } }, select });
    rows.push(...found);
  }
  if (rows.length === 0) return;
  const kept = await keptByHolds(tx, await lockHeldRecords(tx));
  if (kept.eventIds.includes(eventId)) return;
  const ids = rows
    // The same tests message retention uses: the held person's address, or their name anywhere in what was written.
    .filter((row) => {
      const written = `${row.recipientName ?? ""} ${row.subjectSnapshot} ${row.bodyTextSnapshot}`.replace(/\s+/g, " ").toLowerCase();
      return !kept.emails.includes(row.recipientEmail.trim().toLowerCase()) && !kept.names.some((name) => written.includes(name));
    })
    .map((row) => row.id);
  if (ids.length === 0) return;
  await tx.messageProviderEvent.deleteMany({ where: { messageOutboxId: { in: ids } } });
  await tx.messageDeliveryAttempt.deleteMany({ where: { messageOutboxId: { in: ids } } });
  await tx.messageOutbox.deleteMany({ where: { id: { in: ids } } });
}

/** Best-effort delivery of event messages after the transaction commits. Never throws. */
export async function deliverEventDecisionEmail(messageId: string | null): Promise<void> {
  if (!messageId) return;
  try {
    await processQueuedMessageIdsAfterCommit([messageId]);
  } catch (error) {
    logError("A decision email could not be delivered now.", error, { messageId });
  }
}
