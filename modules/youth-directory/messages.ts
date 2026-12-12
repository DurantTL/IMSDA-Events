import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { isEmail } from "@/lib/field-validation";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { findActiveAddressSuppressions } from "@/modules/communications/effective-delivery";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { announcementOptOutFor, normalizeEmailAddress } from "@/modules/communications/email-preferences";
import { loadAnnouncementOptOuts } from "@/modules/communications/email-preferences-repository";
import { clubYearFor, effectiveClassLevel } from "@/modules/club-rosters/domain";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { loadBranding } from "@/modules/system-admin/branding";
import { youthDirectoryViewerFor, type YouthDirectoryViewer } from "@/modules/youth-directory/access";
import { filterYouth, type YouthDirectoryRow, type YouthFilters } from "@/modules/youth-directory/domain";
import {
  YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY,
  YOUTH_MESSAGES_PER_DAY,
  YOUTH_MESSAGING_OFF_NOTE,
  displayYouthLeftOut,
  messageFilterRecord,
  messageFilters,
  youthDirectorMessagingEnabled,
  youthMessageContentHash,
  youthMessageEmail,
  youthMessageIdempotencyKey,
  type YouthMessageSendInput,
} from "@/modules/youth-directory/messages-domain";

/**
 * Messages from the conference youth director to families who agreed to direct contact (#1685).
 *
 * Who is reached is decided here, on the server, from the database, at the moment of the preview and again inside the
 * transaction that queues a send: an active club roster youth for this club year, in the chosen group, whose stored
 * direct contact answer is AGREED right now. A family that declined, removed it, or was never asked is never in the
 * audience, whatever the page showed earlier. The addresses are the parent contacts on the roster (the same ones permission
 * slips use). They never leave the server, are never logged and never go into an audit entry: callers get counts.
 *
 * Sending is not a new path. It queues ordinary outbox rows (template YOUTH_DIRECTOR_MESSAGE, one per address) and the one
 * delivery worker sends them, applying address suppression and an opt-out of all announcements right before the provider
 * call. A send happens only when a person presses Send: the preview is a separate read that writes nothing, and nothing
 * here schedules or repeats a send. The routes check Youth Admin access on every request and this module checks it again.
 */

type Client = Pick<PrismaClient, "clubRosterMember" | "emailAnnouncementOptOut" | "emailAddressSuppression"> | Prisma.TransactionClient;
type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];

export class YouthMessageError extends Error {
  constructor(public readonly code: "NOT_ALLOWED" | "NO_RECIPIENTS" | "DAILY_LIMIT" | "EMAIL_NOT_CONFIGURED" | "REQUEST_CONFLICT" | "MESSAGING_OFF" | "GROUP_CHANGED", message: string) {
    super(message);
    this.name = "YouthMessageError";
  }
}

function cleanEmail(value: string | null | undefined) {
  const email = normalizeEmailAddress(value ?? "");
  return email && isEmail(email) ? email : null;
}

export type YouthMessageAudience = {
  /** One entry per distinct address, in a stable order. Server side only: callers return counts, never this list. */
  recipients: Array<{ email: string; name: string; memberIds: string[] }>;
  /** Distinct valid addresses left out: an opt-out of announcements, or an address that cannot receive email. */
  skipped: number;
  /** Youth in the chosen group. */
  youthInGroup: number;
  /** Youth in the chosen group whose family agreed right now. */
  youthAgreed: number;
  /** Agreed youth with no usable parent email on the roster. */
  youthWithoutAddress: number;
};

/**
 * The families a message to this group reaches. Reads the current club year's active youth, keeps those in the group by
 * the directory's own filter rules, then only the ones whose family agreed (`directContact` AGREED, read now).
 */
export async function resolveYouthMessageAudience(client: Client, filters: YouthFilters, now: Date): Promise<YouthMessageAudience> {
  const members = await client.clubRosterMember.findMany({
    where: { clubYear: clubYearFor(now), status: "ACTIVE", attendeeType: "YOUTH", organization: conferenceClubWhere() },
    orderBy: { id: "asc" },
    select: {
      id: true,
      attendeeType: true,
      classLevel: true,
      isTlt: true,
      schoolGrade: true,
      schoolType: true,
      churchMember: true,
      directContact: true,
      organizationId: true,
      parents: { orderBy: { position: "asc" }, select: { name: true, email: true } },
    },
  });
  // Only the fields the filters read; a name or an age is never loaded for a message.
  const rows = members.map((member): YouthDirectoryRow => ({
    id: member.id,
    name: "",
    clubId: member.organizationId,
    club: "",
    age: null,
    grade: member.schoolGrade,
    schoolType: member.schoolType,
    churchMember: member.churchMember,
    classLevel: effectiveClassLevel(member),
    directContact: member.directContact,
  }));
  const inGroup = new Set(filterYouth(rows, messageFilters(filters)).map((row) => row.id));
  const agreed = members.filter((member) => inGroup.has(member.id) && member.directContact === "AGREED");

  const found = new Map<string, { name: string; memberIds: string[] }>();
  let withoutAddress = 0;
  for (const member of agreed) {
    const addresses = member.parents.map((parent) => ({ email: cleanEmail(parent.email), name: parent.name })).filter((parent): parent is { email: string; name: string } => parent.email !== null);
    if (addresses.length === 0) withoutAddress += 1;
    for (const parent of addresses) {
      const entry = found.get(parent.email);
      if (!entry) found.set(parent.email, { name: parent.name.trim(), memberIds: [member.id] });
      else if (!entry.memberIds.includes(member.id)) entry.memberIds.push(member.id);
    }
  }
  const emails = [...found.keys()].sort();
  const base = { youthInGroup: inGroup.size, youthAgreed: agreed.length, youthWithoutAddress: withoutAddress };
  if (emails.length === 0) return { recipients: [], skipped: 0, ...base };

  // An event-less message honours an opt-out of ALL announcements, nothing else, and a suppressed address (a bounce or complaint).
  const [optOuts, suppressed] = await Promise.all([
    loadAnnouncementOptOuts(client, emails, "", ""),
    findActiveAddressSuppressions(client, emails),
  ]);
  const recipients: YouthMessageAudience["recipients"] = [];
  for (const email of emails) {
    if (announcementOptOutFor(optOuts, email, "", "") !== null || suppressed.has(email)) continue;
    const entry = found.get(email);
    recipients.push({ email, name: entry?.name ?? "", memberIds: entry?.memberIds ?? [] });
  }
  return { recipients, skipped: emails.length - recipients.length, ...base };
}

export type YouthMessagePreview = {
  /** Families (distinct addresses) the message will reach. A count only: no address or name is returned. */
  familyCount: number;
  /** Youth in the group whose family agreed, and youth in the group left out because they did not agree. */
  youthReached: number;
  youthNotAgreed: number;
  /** Agreed youth with no usable email on the roster, so no one at that address can be reached. */
  youthWithoutEmail: number;
  /** Addresses left out (opted out, or cannot receive email): shown only from 3 up, else 0. */
  leftOutCount: number;
  /** The subject and text exactly as the families will get them. */
  email: { subject: string; bodyText: string };
};

async function senderName(client: Pick<Tx, "user">, userId: string) {
  const user = await client.user.findUnique({ where: { id: userId }, select: { displayName: true } });
  return user?.displayName?.trim() ?? "";
}

/** Access is checked again here, from the database, so a removal applies even to a request already in flight. */
async function assertStillAllowed(viewer: YouthDirectoryViewer) {
  const role = await youthDirectoryViewerFor(viewer.user);
  if (!role) throw new YouthMessageError("NOT_ALLOWED", "Youth Admin or system administrator access is required.");
  return role;
}

/** Messages to families work only while `YOUTH_DIRECTOR_MESSAGING=on`; otherwise nothing is previewed, queued or sent. */
function assertMessagingOn() {
  if (!youthDirectorMessagingEnabled()) throw new YouthMessageError("MESSAGING_OFF", YOUTH_MESSAGING_OFF_NOTE);
}

/** How many families a message to this group reaches, and the words as sent. Nothing is written or sent. */
export async function previewYouthMessage(
  viewer: YouthDirectoryViewer,
  input: { filters: YouthFilters; subject: string; body: string },
  now = new Date(),
): Promise<YouthMessagePreview> {
  await assertStillAllowed(viewer);
  assertMessagingOn();
  const prisma = getPrisma();
  const [audience, name, { productName }] = await Promise.all([
    resolveYouthMessageAudience(prisma, input.filters, now),
    senderName(prisma, viewer.user.id),
    loadBranding(prisma),
  ]);
  return {
    familyCount: audience.recipients.length,
    youthReached: audience.youthAgreed,
    youthNotAgreed: audience.youthInGroup - audience.youthAgreed,
    youthWithoutEmail: audience.youthWithoutAddress,
    leftOutCount: displayYouthLeftOut(audience.skipped),
    email: youthMessageEmail({ subject: input.subject, body: input.body, senderName: name, productName }),
  };
}

export type YouthMessageSendResult = {
  messageId: string;
  familyCount: number;
  leftOutCount: number;
  /** True when this request id had already been sent: nothing new was queued. */
  replayed: boolean;
};

/**
 * Queues one message per reachable address in one transaction (with its record and audit entry), then tries to deliver
 * right away; what is not sent now stays queued for the scheduled sweep. The audience is resolved again inside the
 * transaction from the stored consent, so consent removed since the preview is honoured. A repeat of the same request
 * id returns the first result; at most `YOUTH_MESSAGES_PER_DAY` messages go in any 24 hours.
 */
export async function sendYouthMessage(viewer: YouthDirectoryViewer, input: YouthMessageSendInput, now = new Date()): Promise<YouthMessageSendResult> {
  if (!isAccountEmailConfigured()) {
    throw new YouthMessageError("EMAIL_NOT_CONFIGURED", "Email can't be sent from this site right now, so nothing was sent.");
  }
  const role = await assertStillAllowed(viewer);
  assertMessagingOn();
  const accountSender = getAccountEmailSender(await loadBranding());
  const prisma = getPrisma();
  const contentHash = youthMessageContentHash(input);
  const replayOf = (row: { id: string; recipientCount: number; skippedCount: number; contentHash: string }) => {
    if (row.contentHash !== contentHash) throw new YouthMessageError("REQUEST_CONFLICT", "That request was already used for a different message. Reload the page and try again.");
    return { id: row.id, recipientCount: row.recipientCount, skippedCount: row.skippedCount, messageIds: [] as string[], replayed: true };
  };

  const outcome = await prisma.$transaction(async (tx) => {
    // One send at a time across the whole site, so two presses at once cannot both pass the daily count below.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"youth-director-message-send"}, 0))`;
    const earlier = await tx.youthDirectorMessage.findUnique({
      where: { requestId: input.requestId },
      select: { id: true, recipientCount: true, skippedCount: true, contentHash: true },
    });
    if (earlier) return replayOf(earlier);

    const sentRecently = await tx.youthDirectorMessage.count({ where: { createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) } } });
    if (sentRecently >= YOUTH_MESSAGES_PER_DAY) {
      throw new YouthMessageError("DAILY_LIMIT", `Youth director messages are limited to ${YOUTH_MESSAGES_PER_DAY} in 24 hours. Try again later.`);
    }
    const audience = await resolveYouthMessageAudience(tx, input.filters, now);
    if (audience.recipients.length === 0) {
      throw new YouthMessageError("NO_RECIPIENTS", "No family in that group can get an email, so nothing was sent.");
    }
    // The preview showed this many families. A group that grew since (more families agreed, or an opt-out ended) is refused;
    // a smaller one is fine, because fewer people than shown are reached.
    if (audience.recipients.length > input.familyCount) {
      throw new YouthMessageError("GROUP_CHANGED", "The group changed. Preview again.");
    }
    const name = await senderName(tx, viewer.user.id);
    const { productName } = await loadBranding(tx);
    const id = randomUUID();
    const claimed = await tx.youthDirectorMessage.createMany({
      data: [{
        id,
        requestId: input.requestId,
        contentHash,
        subject: input.subject,
        bodyText: input.body,
        filters: messageFilterRecord(input.filters),
        recipientCount: audience.recipients.length,
        skippedCount: audience.skipped,
        youthReached: audience.youthAgreed,
        sentByUserId: viewer.user.id,
      }],
      skipDuplicates: true,
    });
    if (claimed.count === 0) {
      // A concurrent press with the same request id won: answer with its result, queue nothing.
      const same = await tx.youthDirectorMessage.findUnique({ where: { requestId: input.requestId }, select: { id: true, recipientCount: true, skippedCount: true, contentHash: true } });
      if (same) return replayOf(same);
      throw new YouthMessageError("REQUEST_CONFLICT", "That could not be sent. Reload the page and try again.");
    }

    const correlationId = randomUUID();
    const content = youthMessageEmail({ subject: input.subject, body: input.body, senderName: name, productName });
    const outboxIds: string[] = [];
    for (const recipient of audience.recipients) {
      const message = await tx.messageOutbox.create({
        data: {
          eventId: null,
          templateKey: YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY,
          recipientKind: "ACCOUNT",
          recipientEmail: recipient.email,
          recipientName: recipient.name.trim() || null,
          senderNameSnapshot: accountSender.name,
          senderEmailSnapshot: accountSender.address,
          replyToEmailSnapshot: accountSender.replyTo,
          subjectSnapshot: content.subject,
          bodyTextSnapshot: content.bodyText,
          metadata: { trigger: YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY, accountEmail: true, realDelivery: true, youthDirectorMessageId: id, rosterMemberIds: recipient.memberIds } satisfies Prisma.InputJsonObject,
          idempotencyKey: youthMessageIdempotencyKey(id, recipient.email),
          correlationId,
          status: "PENDING",
        },
        select: { id: true },
      });
      outboxIds.push(message.id);
    }
    await writeAuditLog({
      actorUserId: viewer.user.id,
      action: "YOUTH_DIRECTOR_MESSAGE_SENT",
      entityType: "YouthDirectorMessage",
      entityId: id,
      summary: `Sent a youth director message to ${audience.recipients.length} ${audience.recipients.length === 1 ? "family address" : "family addresses"}.`,
      // Ids, counts and the directory's fixed filter choices only: no address, name or message text.
      metadata: {
        messageId: id,
        actorRole: role,
        recipients: audience.recipients.length,
        skipped: audience.skipped,
        youthInGroup: audience.youthInGroup,
        youthReached: audience.youthAgreed,
        youthNotAgreed: audience.youthInGroup - audience.youthAgreed,
        filters: messageFilterRecord(input.filters),
      },
    }, tx);
    return { id, recipientCount: audience.recipients.length, skippedCount: audience.skipped, messageIds: outboxIds, replayed: false };
  }, { timeout: 30_000, maxWait: 10_000 });

  if (outcome.messageIds.length > 0) {
    try {
      await processAccountEmailQueue({ messageIds: outcome.messageIds, limit: Math.min(outcome.messageIds.length, EMAIL_DELIVERY_BATCH_SIZE) });
    } catch (error) {
      logError("A youth director message was queued but could not be delivered immediately", error, { messageId: outcome.id });
    }
  }
  return { messageId: outcome.id, familyCount: outcome.recipientCount, leftOutCount: displayYouthLeftOut(outcome.skippedCount), replayed: outcome.replayed };
}
