import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import {
  messageRetentionCutoffDay,
  REMOVED_MESSAGE_SUBJECT,
  REMOVED_RECIPIENT,
} from "@/modules/communications/message-retention-domain";
import { loadHeldRecords, lockHeldRecords, type HeldRecords } from "@/modules/legal-holds/held-records";

/**
 * Message history retention (#179, owner decision): sent messages are deleted after one year. An event's messages are
 * deleted only when the event also ended more than a year ago. What is never touched: anything still waiting or being
 * sent, anything under a legal hold, the do-not-send and opt-out lists, the audit log, invoices and payments, drafts and
 * templates.
 *
 * Deleting a row must never cause a resend. Sweeps that act once on an event or a period keep their own marks or only
 * look at current dates; the three places that would still depend on an old row are handled below (the invoice send
 * record, the only record of a bounce or complaint, and the held parent sign-up notice), where the row stays with its
 * content removed.
 */

export const MESSAGE_RETENTION_BATCH = 500;

type Db = Prisma.TransactionClient;

export type MessageRetentionCounts = {
  messages: number;
  messagesBlanked: number;
  deliveryAttempts: number;
  providerEvents: number;
  attachments: number;
  scheduledRecipients: number;
  clubMessages: number;
};

const EMPTY: MessageRetentionCounts = {
  messages: 0, messagesBlanked: 0, deliveryAttempts: 0, providerEvents: 0, attachments: 0, scheduledRecipients: 0, clubMessages: 0,
};

/** What the active legal holds keep, as ids, addresses and names. */
type Kept = {
  eventIds: string[];
  registrationIds: string[];
  accountIds: string[];
  userIds: string[];
  emails: string[];
  names: string[];
  /** A hold on a person is active: history that can't be tied to anyone is kept too. */
  anyPerson: boolean;
};

async function keptByHolds(db: Db, held: HeldRecords): Promise<Kept> {
  const eventIds = [...held.eventIds];
  const personIds = [...held.personIds];
  const kept: Kept = { eventIds, registrationIds: [], accountIds: [], userIds: [], emails: [], names: [], anyPerson: held.people.length > 0 };
  if (!kept.anyPerson) return kept;
  const inPeople = { personId: { in: personIds } };
  const rosterRows = { rosterMember: { personId: { in: personIds } } };
  const [people, registrations, accounts, users, parents, guardians, contacts, youth] = await Promise.all([
    db.person.findMany({ where: { id: { in: personIds } }, select: { normalizedEmail: true } }),
    db.registration.findMany({ where: { OR: [{ accountHolderPersonId: { in: personIds } }, { attendees: { some: inPeople } }] }, select: { id: true } }),
    db.attendeeAccountPersonLink.findMany({ where: inPeople, select: { accountId: true, account: { select: { email: true } } } }),
    db.userPersonLink.findMany({ where: inPeople, select: { userId: true, user: { select: { email: true } } } }),
    db.clubRosterParent.findMany({ where: rosterRows, select: { email: true } }),
    db.clubRosterGuardian.findMany({ where: rosterRows, select: { email: true } }),
    db.clubRosterMemberContact.findMany({ where: rosterRows, select: { email: true } }),
    db.youthAccount.findMany({ where: inPeople, select: { parentEmail: true } }),
  ]);
  kept.registrationIds = registrations.map((row) => row.id);
  kept.accountIds = accounts.map((row) => row.accountId);
  kept.userIds = users.map((row) => row.userId);
  kept.emails = [...new Set([
    ...people.map((row) => row.normalizedEmail),
    ...accounts.map((row) => row.account.email),
    ...users.map((row) => row.user.email),
    ...parents.map((row) => row.email),
    ...guardians.map((row) => row.email),
    ...contacts.map((row) => row.email),
    ...youth.map((row) => row.parentEmail),
  ].flatMap((email) => (email?.trim() ? [email.trim().toLowerCase()] : [])))];
  kept.names = [...new Set(held.people.flatMap((person) => person.names.map((name) => `${name.firstName} ${name.lastName}`.trim().replace(/\s+/g, " ").toLowerCase())))]
    .filter((name) => name !== "");
  return kept;
}

const list = (values: readonly string[]) => Prisma.join([...values]);
const sqlTrue = Prisma.sql`TRUE`;

/** The column's calendar day in `zone` is before the cutoff day. Columns hold UTC. */
function before(column: Prisma.Sql, zone: Prisma.Sql | string, cutoffDay: string) {
  return Prisma.sql`(${column} AT TIME ZONE 'UTC' AT TIME ZONE ${zone})::date < ${cutoffDay}::date`;
}

/** No event, or one that ended more than a year ago by its own time zone. */
function eventOver(eventId: Prisma.Sql, cutoffDay: string) {
  return Prisma.sql`NOT EXISTS (SELECT 1 FROM "Event" e WHERE e."id" = ${eventId}
    AND NOT ${before(Prisma.sql`e."endsAt"`, Prisma.sql`e."timezone"`, cutoffDay)})`;
}

/** The event a message belongs to, with `r` joined as its registration. */
const messageEventId = Prisma.sql`COALESCE(m."eventId", r."eventId", m."metadata"->>'eventId')`;
const messageFrom = Prisma.sql`FROM "MessageOutbox" m LEFT JOIN "Registration" r ON r."id" = m."registrationId"`;

function messageNotHeld(kept: Kept) {
  const parts: Prisma.Sql[] = [sqlTrue];
  if (kept.eventIds.length) parts.push(Prisma.sql`COALESCE(${messageEventId}, '') NOT IN (${list(kept.eventIds)})`);
  if (kept.registrationIds.length) parts.push(Prisma.sql`COALESCE(m."registrationId", '') NOT IN (${list(kept.registrationIds)})`);
  if (kept.accountIds.length) parts.push(Prisma.sql`COALESCE(m."accountAttendeeId", '') NOT IN (${list(kept.accountIds)})`);
  if (kept.userIds.length) parts.push(Prisma.sql`COALESCE(m."accountUserId", '') NOT IN (${list(kept.userIds)})`);
  if (kept.emails.length) parts.push(Prisma.sql`lower(btrim(m."recipientEmail")) NOT IN (${list(kept.emails)})`);
  // A message about a held person that went to someone else.
  for (const name of kept.names) {
    parts.push(Prisma.sql`strpos(lower(concat_ws(' ', m."recipientName", m."subjectSnapshot", m."bodyTextSnapshot")), ${name}) = 0`);
  }
  return Prisma.join(parts, " AND ");
}

/** A sent invoice's record of who it went to. It belongs to the invoice, so the row stays. */
const invoiceRecord = Prisma.sql`EXISTS (SELECT 1 FROM "InvoiceDeliveryRecipient" i WHERE i."messageOutboxId" = m."id")`;

/**
 * The latest bounce or complaint for an address that the do-not-send list does not already cover. Sending audiences read
 * it from this row, so the address, the status and its time stay.
 */
const onlyBounceRecord = Prisma.sql`(
  COALESCE(m."providerDeliveryStatus"::text, '') IN ('BOUNCED', 'COMPLAINED') AND m."providerStatusAt" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "EmailAddressSuppression" s WHERE s."normalizedEmail" = lower(m."recipientEmail")
    AND (s."reenabledAt" IS NULL OR s."reenabledAt" >= m."providerStatusAt"))
  AND NOT EXISTS (SELECT 1 FROM "MessageOutbox" n WHERE lower(n."recipientEmail") = lower(m."recipientEmail")
    AND n."providerDeliveryStatus" IS NOT NULL AND n."providerStatusAt" > m."providerStatusAt"))`;

/** The held sign-up notice is found by its row, so it stays while its event still has sign-ups that would raise it. */
const heldSignupNotice = Prisma.sql`(
  m."templateKey"::text = 'PARENT_SIGNUPS_HELD'
  AND EXISTS (SELECT 1 FROM "ClubParentSubmission" p WHERE p."eventId" = split_part(m."idempotencyKey", ':', 2)
    AND p."status"::text IN ('DECLINED', 'PENDING')))`;

const mustStay = Prisma.sql`(${invoiceRecord} OR ${onlyBounceRecord} OR ${heldSignupNotice})`;

/** A message that is past its keep time. `m` and `r` are joined by `messageFrom`. */
function expiredMessage(cutoffDay: string, kept: Kept, now: Date) {
  return Prisma.sql`
    m."status"::text NOT IN ('PENDING', 'PROCESSING')
    AND ${before(Prisma.sql`GREATEST(m."createdAt", m."sentAt", m."capturedAt", m."failedAt")`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${eventOver(messageEventId, cutoffDay)}
    AND NOT EXISTS (SELECT 1 FROM "MessageOutboxFile" f WHERE f."messageOutboxId" = m."id" AND f."linkExpiresAt" > ${now})
    AND ${messageNotHeld(kept)}
    AND NOT (m."subjectSnapshot" = ${REMOVED_MESSAGE_SUBJECT} AND ${mustStay})`;
}

/**
 * The next batch, oldest first. A copy (a retry or resend) waits until the message it copies is gone or blanked, so a
 * failed original is never left looking unsent because its later copy went first.
 */
async function removeMessages(db: Db, cutoffDay: string, kept: Kept, now: Date, batch: number, counts: MessageRetentionCounts) {
  const rows = await db.$queryRaw<Array<{ id: string; invoice: boolean; bounce: boolean; notice: boolean }>>(Prisma.sql`
    SELECT m."id", ${invoiceRecord} AS "invoice", ${onlyBounceRecord} AS "bounce", ${heldSignupNotice} AS "notice"
    ${messageFrom}
    WHERE ${expiredMessage(cutoffDay, kept, now)}
      AND (m."retryOfMessageId" IS NULL OR EXISTS (SELECT 1 FROM "MessageOutbox" o
        WHERE o."id" = m."retryOfMessageId" AND o."subjectSnapshot" = ${REMOVED_MESSAGE_SUBJECT}))
    ORDER BY m."createdAt", m."id"
    LIMIT ${batch}
    FOR UPDATE OF m SKIP LOCKED`);
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  counts.providerEvents += (await db.messageProviderEvent.deleteMany({ where: { messageOutboxId: { in: ids } } })).count;
  counts.deliveryAttempts += (await db.messageDeliveryAttempt.deleteMany({ where: { messageOutboxId: { in: ids } } })).count;

  const blank = rows.filter((row) => row.invoice || row.bounce || row.notice);
  const blankIds = blank.map((row) => row.id);
  if (blankIds.length > 0) {
    await db.messageOutboxFile.deleteMany({ where: { messageOutboxId: { in: blankIds } } });
    const data = {
      subjectSnapshot: REMOVED_MESSAGE_SUBJECT,
      bodyTextSnapshot: "",
      bodyHtmlSnapshot: null,
      preheaderSnapshot: null,
      recipientName: null,
      metadata: Prisma.DbNull,
      lastError: null,
    } satisfies Prisma.MessageOutboxUpdateManyMutationInput;
    await db.messageOutbox.updateMany({ where: { id: { in: blankIds } }, data });
    // A blanked row must never be retried.
    await db.messageOutbox.updateMany({ where: { id: { in: blankIds }, status: "FAILED" }, data: { status: "CANCELLED" } });
    // Only a bounce record needs the address. An invoice's own attachment is kept by its document.
    await db.messageOutbox.updateMany({
      where: { id: { in: blank.filter((row) => !row.bounce).map((row) => row.id) } },
      data: { recipientEmail: REMOVED_RECIPIENT },
    });
    await db.messageOutbox.updateMany({
      where: { id: { in: blank.filter((row) => !row.invoice).map((row) => row.id) } },
      data: { attachmentId: null },
    });
    counts.messagesBlanked += blankIds.length;
  }
  const deleteIds = rows.filter((row) => !blankIds.includes(row.id)).map((row) => row.id);
  counts.messages += (await db.messageOutbox.deleteMany({ where: { id: { in: deleteIds }, status: { notIn: ["PENDING", "PROCESSING"] } } })).count;
}

/** Provider notices that were never matched to a message. They can't be tied to anyone, so a person hold keeps them all. */
function expiredUnmatchedEvent(cutoffDay: string) {
  return Prisma.sql`p."messageOutboxId" IS NULL AND ${before(Prisma.sql`p."receivedAt"`, CONFERENCE_TIME_ZONE, cutoffDay)}`;
}

/**
 * Stored files of messages that no message points at any more. An invoice's PDF is part of the invoice and stays. With a
 * person under a hold, only a registration PDF of someone else can be told apart, so the rest stay.
 */
function expiredAttachment(cutoffDay: string, kept: Kept) {
  const parts: Prisma.Sql[] = [sqlTrue];
  if (kept.eventIds.length) parts.push(Prisma.sql`COALESCE(a."eventId", '') NOT IN (${list(kept.eventIds)})`);
  if (kept.anyPerson) {
    parts.push(Prisma.sql`EXISTS (SELECT 1 FROM "RegistrationPdfDocument" d WHERE d."attachmentId" = a."id"
      ${kept.registrationIds.length ? Prisma.sql`AND d."registrationId" NOT IN (${list(kept.registrationIds)})` : Prisma.empty})`);
  }
  return Prisma.sql`
    ${before(Prisma.sql`a."createdAt"`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${eventOver(Prisma.sql`a."eventId"`, cutoffDay)}
    AND NOT EXISTS (SELECT 1 FROM "InvoiceVersionDocument" i WHERE i."attachmentId" = a."id")
    AND ${Prisma.join(parts, " AND ")}`;
}

/** Addresses and names on the approved list of a finished scheduled email. The row stays, for the schedule's counts. */
function expiredScheduledRecipient(cutoffDay: string, kept: Kept) {
  const parts: Prisma.Sql[] = [sqlTrue];
  if (kept.eventIds.length) parts.push(Prisma.sql`s."eventId" NOT IN (${list(kept.eventIds)})`);
  if (kept.registrationIds.length) parts.push(Prisma.sql`s."registrationId" NOT IN (${list(kept.registrationIds)})`);
  if (kept.emails.length) parts.push(Prisma.sql`lower(btrim(s."recipientEmail")) NOT IN (${list(kept.emails)})`);
  for (const name of kept.names) parts.push(Prisma.sql`strpos(lower(s."recipientName"), ${name}) = 0`);
  return Prisma.sql`
    s."recipientEmail" NOT LIKE 'removed:%' AND s."outboxMessageId" IS NULL
    AND b."status"::text IN ('COMPLETED', 'CANCELLED', 'FAILED')
    AND ${before(Prisma.sql`GREATEST(s."updatedAt", b."sendAt")`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${eventOver(Prisma.sql`s."eventId"`, cutoffDay)}
    AND ${Prisma.join(parts, " AND ")}`;
}

/** A club's own record of an email it sent (subject and text), once its messages are gone. */
function expiredClubMessage(cutoffDay: string, kept: Kept) {
  const parts: Prisma.Sql[] = [sqlTrue];
  for (const name of kept.names) parts.push(Prisma.sql`strpos(lower(concat_ws(' ', c."subject", c."bodyText")), ${name}) = 0`);
  return Prisma.sql`
    ${before(Prisma.sql`c."createdAt"`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${Prisma.join(parts, " AND ")}`;
}

/** The message rows removal and blanking happen in, with the hold table locked first. */
async function runStep(cutoffDay: string, now: Date, batch: number, counts: MessageRetentionCounts, step: (db: Db, kept: Kept) => Promise<void>) {
  await getPrisma().$transaction(async (tx) => {
    const kept = await keptByHolds(tx, await lockHeldRecords(tx));
    await step(tx, kept);
  }, { timeout: 60_000, maxWait: 10_000 });
}

/**
 * One bounded, idempotent run; the scheduled sweep calls it on every pass until nothing is left. Audits counts only,
 * never an address, a subject or a message id.
 */
export async function deleteExpiredMessageHistory(now = new Date(), options: { batch?: number } = {}): Promise<MessageRetentionCounts> {
  const batch = options.batch ?? MESSAGE_RETENTION_BATCH;
  const cutoffDay = messageRetentionCutoffDay(now, CONFERENCE_TIME_ZONE);
  const counts = { ...EMPTY };

  await runStep(cutoffDay, now, batch, counts, async (tx, kept) => {
    await removeMessages(tx, cutoffDay, kept, now, batch, counts);
    if (!kept.anyPerson) {
      counts.providerEvents += await tx.$executeRaw(Prisma.sql`DELETE FROM "MessageProviderEvent" WHERE "id" IN (
        SELECT p."id" FROM "MessageProviderEvent" p WHERE ${expiredUnmatchedEvent(cutoffDay)} ORDER BY p."receivedAt" LIMIT ${batch})`);
    }
    counts.scheduledRecipients += await tx.$executeRaw(Prisma.sql`
      UPDATE "ScheduledEmailRecipient" SET "recipientEmail" = 'removed:' || "id", "recipientName" = ''
      WHERE "id" IN (SELECT s."id" FROM "ScheduledEmailRecipient" s JOIN "ScheduledEmailBatch" b ON b."id" = s."batchId"
        WHERE ${expiredScheduledRecipient(cutoffDay, kept)} LIMIT ${batch})`);
    counts.clubMessages += await tx.$executeRaw(Prisma.sql`DELETE FROM "ClubMessage" WHERE "id" IN (
      SELECT c."id" FROM "ClubMessage" c WHERE ${expiredClubMessage(cutoffDay, kept)}
        AND NOT EXISTS (SELECT 1 FROM "ClubMessageDelivery" d WHERE d."messageId" = c."id") LIMIT ${batch})`);
  });

  // Apart from the rest: the database only allows this once its migration is in, and a refusal must not undo the above.
  await runStep(cutoffDay, now, batch, counts, async (tx, kept) => {
    await tx.$executeRaw`SELECT set_config('imsda.message_retention', 'on', true)`;
    counts.attachments += await tx.$executeRaw(Prisma.sql`DELETE FROM "MessageAttachment" WHERE "id" IN (
      SELECT a."id" FROM "MessageAttachment" a WHERE ${expiredAttachment(cutoffDay, kept)}
        AND NOT EXISTS (SELECT 1 FROM "MessageOutbox" m WHERE m."attachmentId" = a."id") LIMIT ${batch})`);
  });

  if (Object.values(counts).some((count) => count > 0)) {
    await writeAuditLog({
      action: "MESSAGE_HISTORY_EXPIRED",
      entityType: "MessageOutbox",
      entityId: "retention",
      summary: "Deleted message history after the retention period.",
      metadata: { cutoffDay, ...counts },
    });
  }
  return counts;
}

/**
 * What the sweep would remove in all, over as many runs as it takes. Reads only: counts, no address or content. Stored
 * files are counted when every message that uses them is due too.
 */
export async function previewExpiredMessageHistory(now = new Date()): Promise<MessageRetentionCounts & { cutoffDay: string }> {
  const db = getPrisma();
  const cutoffDay = messageRetentionCutoffDay(now, CONFERENCE_TIME_ZONE);
  const kept = await keptByHolds(db, await loadHeldRecords(db));
  const due = Prisma.sql`SELECT m."id" ${messageFrom} WHERE ${expiredMessage(cutoffDay, kept, now)}`;
  const number = async (query: Prisma.Sql) => Number((await db.$queryRaw<Array<{ count: bigint }>>(query))[0]?.count ?? 0);
  const [messages, messagesBlanked, deliveryAttempts, matchedEvents, unmatchedEvents, attachments, scheduledRecipients, clubMessages] = await Promise.all([
    number(Prisma.sql`SELECT count(*) AS count ${messageFrom} WHERE ${expiredMessage(cutoffDay, kept, now)} AND NOT ${mustStay}`),
    number(Prisma.sql`SELECT count(*) AS count ${messageFrom} WHERE ${expiredMessage(cutoffDay, kept, now)} AND ${mustStay}`),
    number(Prisma.sql`SELECT count(*) AS count FROM "MessageDeliveryAttempt" t WHERE t."messageOutboxId" IN (${due})`),
    number(Prisma.sql`SELECT count(*) AS count FROM "MessageProviderEvent" p WHERE p."messageOutboxId" IN (${due})`),
    kept.anyPerson ? 0 : number(Prisma.sql`SELECT count(*) AS count FROM "MessageProviderEvent" p WHERE ${expiredUnmatchedEvent(cutoffDay)}`),
    number(Prisma.sql`SELECT count(*) AS count FROM "MessageAttachment" a WHERE ${expiredAttachment(cutoffDay, kept)}
      AND NOT EXISTS (SELECT 1 FROM "MessageOutbox" o WHERE o."attachmentId" = a."id" AND o."id" NOT IN (${due}))`),
    number(Prisma.sql`SELECT count(*) AS count FROM "ScheduledEmailRecipient" s JOIN "ScheduledEmailBatch" b ON b."id" = s."batchId"
      WHERE (s."outboxMessageId" IS NULL AND ${expiredScheduledRecipient(cutoffDay, kept)})`),
    number(Prisma.sql`SELECT count(*) AS count FROM "ClubMessage" c WHERE ${expiredClubMessage(cutoffDay, kept)}
      AND NOT EXISTS (SELECT 1 FROM "ClubMessageDelivery" d WHERE d."messageId" = c."id" AND d."outboxMessageId" NOT IN (${due}))`),
  ]);
  return { cutoffDay, messages, messagesBlanked, deliveryAttempts, providerEvents: matchedEvents + unmatchedEvents, attachments, scheduledRecipients, clubMessages };
}
