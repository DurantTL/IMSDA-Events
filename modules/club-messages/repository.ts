import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { normalizeEmailAddress } from "@/modules/communications/email-preferences";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { resolveClubMessageAudience } from "@/modules/club-messages/audience";
import {
  CLUB_MESSAGES_FEATURE_KEY,
  CLUB_MESSAGE_TEMPLATE_KEY,
  canSendClubMessages,
  clubMessageContentHash,
  clubMessageDay,
  displayLeftOutCount,
  clubMessageEmail,
  clubMessageIdempotencyKey,
  summarizeDeliveryStatuses,
  didNotArrive,
  type ClubMessageDeliveryState,
  type ClubMessageAudience,
  type ClubMessageDeliverySummary,
} from "@/modules/club-messages/domain";
import type { ClubMessageSendInput } from "@/modules/club-messages/schemas";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Club messages (#1691). The callers (the page, the route handlers) have already checked the club role; every function
 * here also needs the feature switched on and, for a preview or a send, the director or deputy capability again, so a
 * write can never go through on the strength of a page that hid a button.
 *
 * Sending is not a new path: it queues ordinary outbox rows (template CLUB_MESSAGE, one per person) in the same
 * transaction that records the message, and the one delivery worker sends them, applying address suppression and an
 * opt-out of all announcements right before the provider call, exactly as for every other email. The daily limit is the
 * unique key on (club, conference-local day) on `ClubMessage`, so the database refuses a second message the same day,
 * even from two requests at once. A repeat of the same client request id returns the first result.
 */

export type ClubMessageActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export class ClubMessageError extends Error {
  constructor(public readonly code: "FEATURE_OFF" | "NOT_ALLOWED" | "DAILY_LIMIT" | "NO_RECIPIENTS" | "EMAIL_NOT_CONFIGURED" | "REQUEST_CONFLICT", message: string) {
    super(message);
    this.name = "ClubMessageError";
  }
}

type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];

export async function clubMessagesAvailable(organizationId: string): Promise<boolean> {
  return isClubFeatureEnabled(organizationId, CLUB_MESSAGES_FEATURE_KEY);
}

function actorFields(actor: ClubMessageActor) {
  return "accountId" in actor ? { accountId: actor.accountId, userId: null } : { accountId: null, userId: actor.userId };
}

function auditActor(actor: ClubMessageActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

/** Inside a read or write: the actor's capability includes messages, the club is an active club and the feature is on. */
async function guard(tx: Pick<Tx, "organization" | "clubOptionalFeature">, organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">) {
  if (!canSendClubMessages(capabilities)) throw new ClubMessageError("NOT_ALLOWED", "Your club role doesn't include this. Ask your club director.");
  const club = await tx.organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true, name: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubMessageError("FEATURE_OFF", "That page could not be found.");
  const feature = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_MESSAGES_FEATURE_KEY } },
    select: { id: true },
  });
  if (!feature) throw new ClubMessageError("FEATURE_OFF", "That page could not be found.");
  return { clubName: club.name };
}

export type ClubMessagePreview = {
  /** People the message will reach. A count only: no address or name is returned. */
  recipientCount: number;
  /** People in the audience left out (opted out, or an address that cannot receive email): shown only from 3 up, else 0, so a small number cannot point at one person. */
  leftOutCount: number;
  /** Whether the club already sent its message today (conference time), so a send now would be refused. */
  alreadySentToday: boolean;
  /** The subject and text exactly as the recipients will get them. */
  email: { subject: string; bodyText: string };
};

/** How many people a message to this audience reaches, and the words as they will be sent. Nothing is written. */
export async function previewClubMessage(
  organizationId: string,
  input: { audience: ClubMessageAudience; subject: string; body: string },
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubMessageActor,
  now = new Date(),
): Promise<ClubMessagePreview> {
  const prisma = getPrisma();
  const { clubName } = await guard(prisma, organizationId, capabilities);
  const sender = await loadSender(prisma, actor);
  const { productName } = await loadBranding(prisma);
  const [audience, sentToday] = await Promise.all([
    resolveClubMessageAudience(prisma, organizationId, input.audience, now),
    prisma.clubMessage.findUnique({ where: { organizationId_sentOn: { organizationId, sentOn: clubMessageDay(now) } }, select: { id: true } }),
  ]);
  return {
    recipientCount: audience.recipients.length,
    leftOutCount: displayLeftOutCount(audience.skipped),
    alreadySentToday: sentToday !== null,
    email: clubMessageEmail({ subject: input.subject, body: input.body, clubName, senderName: sender.name, canReply: sender.replyTo !== null, productName }),
  };
}

/** Whether the club already sent its message today (conference time), for the page's wording before a send is tried. */
export async function clubMessageSentToday(organizationId: string, now = new Date()): Promise<boolean> {
  const row = await getPrisma().clubMessage.findUnique({ where: { organizationId_sentOn: { organizationId, sentOn: clubMessageDay(now) } }, select: { id: true } });
  return row !== null;
}

export type ClubMessageSendResult = {
  messageId: string;
  recipientCount: number;
  /** Shown only from 3 up, else 0 (see `ClubMessagePreview.leftOutCount`). */
  leftOutCount: number;
  /** True when this request id had already been sent: nothing new was queued. */
  replayed: boolean;
};

type Sender = { name: string; replyTo: string | null };

/** The sender's display name and own address (for the reply-to), from their account; a staff act-as has a name and no reply-to. */
export async function loadSender(tx: Pick<Tx, "attendeeAccount" | "user">, actor: ClubMessageActor): Promise<Sender> {
  if ("accountId" in actor) {
    const account = await tx.attendeeAccount.findUnique({ where: { id: actor.accountId }, select: { displayName: true, email: true } });
    return { name: account?.displayName?.trim() ?? "", replyTo: account?.email ? normalizeEmailAddress(account.email) : null };
  }
  const user = await tx.user.findUnique({ where: { id: actor.userId }, select: { displayName: true } });
  return { name: user?.displayName?.trim() ?? "", replyTo: null };
}

export async function sendClubMessage(
  organizationId: string,
  input: ClubMessageSendInput,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubMessageActor,
  now = new Date(),
): Promise<ClubMessageSendResult> {
  if (!isAccountEmailConfigured()) {
    throw new ClubMessageError("EMAIL_NOT_CONFIGURED", "Email can't be sent from this site right now, so nothing was sent and today's message is still available.");
  }
  const accountSender = getAccountEmailSender(await loadBranding());
  const prisma = getPrisma();
  const sentOn = clubMessageDay(now);
  const contentHash = clubMessageContentHash(input);
  // A repeat of a request id answers with the first result only when it says the same thing; otherwise it is refused.
  const replayOf = (row: { id: string; recipientCount: number; skippedCount: number; contentHash: string }) => {
    if (row.contentHash !== contentHash) throw new ClubMessageError("REQUEST_CONFLICT", "That request was already used for a different message. Reload the page and try again.");
    return { id: row.id, recipientCount: row.recipientCount, skippedCount: row.skippedCount, messageIds: [] as string[], replayed: true };
  };

  const outcome = await prisma.$transaction(async (tx) => {
    const { clubName } = await guard(tx, organizationId, capabilities);
    // A retry of the same send: the first result, nothing queued.
    const earlier = await tx.clubMessage.findUnique({
      where: { organizationId_requestId: { organizationId, requestId: input.requestId } },
      select: { id: true, recipientCount: true, skippedCount: true, contentHash: true },
    });
    if (earlier) return replayOf(earlier);

    const audience = await resolveClubMessageAudience(tx, organizationId, input.audience, now);
    if (audience.recipients.length === 0) {
      throw new ClubMessageError("NO_RECIPIENTS", "No one in that choice can get an email, so nothing was sent and today's message is still available.");
    }
    const sender = await loadSender(tx, actor);
    const { productName } = await loadBranding(tx);
    const who = actorFields(actor);
    const id = randomUUID();
    // The daily limit. ON CONFLICT DO NOTHING keeps the transaction usable: a conflict on (club, day) or on (club,
    // request id) writes nothing, and a concurrent send of either kind waits here for the first to commit.
    const claimed = await tx.clubMessage.createMany({
      data: [{
        id,
        organizationId,
        sentOn,
        requestId: input.requestId,
        contentHash,
        subject: input.subject,
        bodyText: input.body,
        audienceParents: input.audience.parents,
        audienceStaff: input.audience.staff,
        classLevels: input.audience.classLevels,
        recipientCount: audience.recipients.length,
        skippedCount: audience.skipped,
        sentByAccountId: who.accountId,
        sentByUserId: who.userId,
      }],
      skipDuplicates: true,
    });
    if (claimed.count === 0) {
      const same = await tx.clubMessage.findUnique({
        where: { organizationId_requestId: { organizationId, requestId: input.requestId } },
        select: { id: true, recipientCount: true, skippedCount: true, contentHash: true },
      });
      if (same) return replayOf(same);
      throw new ClubMessageError("DAILY_LIMIT", "Your club has already sent its message today. Try again tomorrow (Central time).");
    }

    const correlationId = randomUUID();
    const outboxIds: string[] = [];
    for (const recipient of audience.recipients) {
      const content = clubMessageEmail({ subject: input.subject, body: input.body, clubName, senderName: sender.name, canReply: sender.replyTo !== null, productName });
      const message = await tx.messageOutbox.create({
        data: {
          eventId: null,
          templateKey: CLUB_MESSAGE_TEMPLATE_KEY,
          recipientKind: "ACCOUNT",
          recipientEmail: recipient.email,
          recipientName: recipient.name.trim() || null,
          senderNameSnapshot: accountSender.name,
          senderEmailSnapshot: accountSender.address,
          replyToEmailSnapshot: sender.replyTo ?? accountSender.replyTo,
          subjectSnapshot: content.subject,
          bodyTextSnapshot: content.bodyText,
          metadata: { trigger: CLUB_MESSAGE_TEMPLATE_KEY, accountEmail: true, realDelivery: true, organizationId, clubMessageId: id } satisfies Prisma.InputJsonObject,
          idempotencyKey: clubMessageIdempotencyKey(id, recipient.email),
          correlationId,
          status: "PENDING",
        },
        select: { id: true },
      });
      outboxIds.push(message.id);
    }
    await tx.clubMessageDelivery.createMany({ data: outboxIds.map((outboxMessageId) => ({ messageId: id, outboxMessageId })) });
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_MESSAGE_SENT",
      entityType: "ClubMessage",
      entityId: id,
      summary: `Sent a club message to ${audience.recipients.length} ${audience.recipients.length === 1 ? "person" : "people"}.`,
      metadata: {
        organizationId,
        messageId: id,
        recipients: audience.recipients.length,
        skipped: audience.skipped,
        parents: input.audience.parents,
        staff: input.audience.staff,
        classFilters: input.audience.classLevels.length,
        ...audit.metadata,
      },
    }, tx);
    return { id, recipientCount: audience.recipients.length, skippedCount: audience.skipped, messageIds: outboxIds, replayed: false };
  }, { timeout: 30_000, maxWait: 10_000 });

  if (outcome.messageIds.length > 0) {
    try {
      // The rows are already committed; what does not go now stays queued for the scheduled sweep.
      await processAccountEmailQueue({ messageIds: outcome.messageIds, limit: Math.min(outcome.messageIds.length, EMAIL_DELIVERY_BATCH_SIZE) });
    } catch (error) {
      logError("A club message was queued but could not be delivered immediately", error, { organizationId, messageId: outcome.id });
    }
  }
  return { messageId: outcome.id, recipientCount: outcome.recipientCount, leftOutCount: displayLeftOutCount(outcome.skippedCount), replayed: outcome.replayed };
}

export type ClubMessageHistoryRow = {
  id: string;
  /** Conference time with its label, formatted on the server. */
  sentAtLabel: string;
  sentBy: string;
  subject: string;
  bodyText: string;
  audience: { parents: boolean; staff: boolean; classLevels: string[] };
  recipientCount: number;
  leftOutCount: number;
  delivery: ClubMessageDeliverySummary;
  /** Names (never addresses) of the people whose email failed or bounced, so the director can fix their contact details. */
  undelivered: string[];
};

const HISTORY_LIMIT = 100;

/** The club's sent messages, newest first, with who sent each and how delivery went. Never an address. */
export async function listClubMessages(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
): Promise<ClubMessageHistoryRow[]> {
  const prisma = getPrisma();
  await guard(prisma, organizationId, capabilities);
  const rows = await prisma.clubMessage.findMany({
    where: { organizationId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: HISTORY_LIMIT,
    select: {
      id: true, createdAt: true, subject: true, bodyText: true, audienceParents: true, audienceStaff: true, classLevels: true,
      recipientCount: true, skippedCount: true, sentByAccountId: true, sentByUserId: true,
    },
  });
  if (rows.length === 0) return [];
  const accountIds = [...new Set(rows.flatMap((row) => (row.sentByAccountId ? [row.sentByAccountId] : [])))];
  const userIds = [...new Set(rows.flatMap((row) => (row.sentByUserId ? [row.sentByUserId] : [])))];
  const [accounts, users, deliveries] = await Promise.all([
    accountIds.length ? prisma.attendeeAccount.findMany({ where: { id: { in: accountIds } }, select: { id: true, displayName: true } }) : Promise.resolve([]),
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true } }) : Promise.resolve([]),
    prisma.clubMessageDelivery.findMany({ where: { messageId: { in: rows.map((row) => row.id) } }, select: { messageId: true, outboxMessage: { select: { status: true, providerDeliveryStatus: true, recipientName: true } } } }),
  ]);
  const names = new Map<string, string>([...accounts, ...users].map((person) => [person.id, person.displayName]));
  const statuses = new Map<string, ClubMessageDeliveryState[]>();
  const undelivered = new Map<string, string[]>();
  for (const delivery of deliveries) {
    const state = { status: delivery.outboxMessage.status, providerDeliveryStatus: delivery.outboxMessage.providerDeliveryStatus };
    (statuses.get(delivery.messageId) ?? statuses.set(delivery.messageId, []).get(delivery.messageId)!).push(state);
    if (didNotArrive(state)) (undelivered.get(delivery.messageId) ?? undelivered.set(delivery.messageId, []).get(delivery.messageId)!).push(delivery.outboxMessage.recipientName?.trim() || "A parent or guardian");
  }
  return rows.map((row) => ({
    id: row.id,
    sentAtLabel: formatInConferenceTime(row.createdAt, { dateStyle: "medium", timeStyle: "short" }),
    sentBy: names.get(row.sentByAccountId ?? row.sentByUserId ?? "") ?? "A club leader",
    subject: row.subject,
    bodyText: row.bodyText,
    audience: { parents: row.audienceParents, staff: row.audienceStaff, classLevels: row.classLevels },
    recipientCount: row.recipientCount,
    leftOutCount: displayLeftOutCount(row.skippedCount),
    // Small "not sent" counts are not shown, like the left-out count, so they cannot point at one address.
    undelivered: (undelivered.get(row.id) ?? []).sort((a, b) => a.localeCompare(b)),
    delivery: (() => { const summary = summarizeDeliveryStatuses(statuses.get(row.id) ?? []); return { ...summary, suppressed: displayLeftOutCount(summary.suppressed) }; })(),
  }));
}

/** How many emails from the club's messages in the last 30 days failed or bounced, for the notice at the top of the page. */
export async function countUndeliveredClubMessages(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">, now = new Date()): Promise<number> {
  const prisma = getPrisma();
  await guard(prisma, organizationId, capabilities);
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  return prisma.clubMessageDelivery.count({
    where: {
      message: { organizationId, createdAt: { gte: since } },
      outboxMessage: {
        OR: [
          { status: "FAILED" },
          { status: { in: ["SENT", "CAPTURED"] }, providerDeliveryStatus: { in: ["BOUNCED", "FAILED"] } },
        ],
      },
    },
  });
}
