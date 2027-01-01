import "server-only";

import { Prisma } from "@prisma/client";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { effectiveEventEnd, eventEndSelect } from "@/modules/attendee-event-retention/event-end";
import { recentlyRedated } from "@/modules/attendee-event-retention/sweep";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { localDateKey } from "@/modules/cancellation-policy/event-time";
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

export async function keptByHolds(db: Db, held: HeldRecords): Promise<Kept> {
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
  kept.names = [...new Set(held.people.flatMap((person) => person.names.map((name) => formatPersonName(name).replace(/\s+/g, " ").toLowerCase())))]
    .filter((name) => name !== "");
  return kept;
}

const list = (values: readonly string[]) => Prisma.join([...values]);
const textArray = (values: readonly string[]) => (values.length ? Prisma.sql`ARRAY[${list(values)}]::text[]` : Prisma.sql`ARRAY[]::text[]`);
const sqlTrue = Prisma.sql`TRUE`;

/** The column's calendar day in `zone` is before the cutoff day. Columns hold UTC. */
function before(column: Prisma.Sql, zone: Prisma.Sql | string, cutoffDay: string) {
  return Prisma.sql`(${column} AT TIME ZONE 'UTC' AT TIME ZONE ${zone})::date < ${cutoffDay}::date`;
}

/** Events that still keep their history: not over for a year yet, or with dates staff changed just now. */
type OpenEvents = { ids: string[]; oldestCreatedAt: Date | null };

async function openEvents(db: Db, cutoffDay: string, now: Date): Promise<OpenEvents> {
  const events = await db.event.findMany({ select: { id: true, createdAt: true, ...eventEndSelect } });
  const over = new Set(events.filter((event) => localDateKey(effectiveEventEnd(event), event.timezone) < cutoffDay).map((event) => event.id));
  const redated = over.size > 0 ? await recentlyRedated(db, [...over], now) : new Set<string | null>();
  const open = events.filter((event) => !over.has(event.id) || redated.has(event.id));
  return {
    ids: open.map((event) => event.id),
    oldestCreatedAt: open.reduce<Date | null>((oldest, event) => (!oldest || event.createdAt < oldest ? event.createdAt : oldest), null),
  };
}

function eventOver(eventId: Prisma.Sql, open: OpenEvents) {
  return Prisma.sql`NOT (COALESCE(${eventId}, '') = ANY(${textArray(open.ids)}))`;
}

/**
 * Emails that are about an event but are queued without one. Their event is found through the id in their metadata; when
 * that record is gone (a declined sign-up is removed after 90 days, say) the event is unknown.
 */
export const EVENT_EMAIL_TEMPLATE_KEYS = [
  "PARENT_SIGNUP_RECEIVED", "PARENT_SIGNUP_DECLINED", "PARENT_SIGNUPS_HELD", "VISITING_CLUB_INVITE", "VISITING_CLUB_APPROVED",
  "VISITING_CLUB_DECLINED", "STAFF_REGISTRATION_DRAFT_LINK", "MODULE_REQUEST_SUBMITTED", "MODULE_REQUEST_DECIDED",
  "LOCATION_WAITLIST_DIGEST", "BAPTISM_FOLLOW_UP",
] as const;
/** The instructor invite shares its template with club invites, so it is told apart by its trigger. */
const EVENT_EMAIL_TRIGGERS = ["HONOR_INSTRUCTOR_INVITED"] as const;

const metadataId = (table: string, key: string) =>
  Prisma.sql`(SELECT x."eventId" FROM ${Prisma.raw(`"${table}"`)} x WHERE x."id" = m."metadata"->>${key})`;

/** Every event a message belongs to, with `r` joined as its registration. */
const messageEventIds = Prisma.sql`(array_remove(ARRAY[
  m."eventId",
  r."eventId",
  m."metadata"->>'eventId',
  CASE WHEN m."templateKey"::text = 'PARENT_SIGNUPS_HELD' THEN split_part(m."idempotencyKey", ':', 2) END,
  ${metadataId("ClubParentSubmission", "submissionId")},
  ${metadataId("VisitingClubInvite", "inviteId")},
  ${metadataId("VisitingClubRequest", "requestId")},
  ${metadataId("ModuleRequest", "requestId")},
  ${metadataId("StaffRegistrationDraft", "staffRegistrationDraftId")},
  ${metadataId("HonorInstructor", "honorInstructorId")},
  (SELECT c."linkedEventId" FROM "DeadlineReminderBatch" d JOIN "CalendarEntry" c ON c."id" = d."calendarEntryId"
    WHERE d."id" = m."metadata"->>'deadlineReminderBatchId')
]::text[], NULL) || ARRAY(SELECT jsonb_array_elements_text(
  CASE WHEN jsonb_typeof(m."metadata"->'eventIds') = 'array' THEN m."metadata"->'eventIds' ELSE '[]'::jsonb END)))`;

/** A deadline reminder whose batch or calendar entry is gone: whether it was about an event can no longer be told. */
const lostReminderEntry = Prisma.sql`(m."metadata"->>'deadlineReminderBatchId' IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM "DeadlineReminderBatch" d JOIN "CalendarEntry" c ON c."id" = d."calendarEntryId"
  WHERE d."id" = m."metadata"->>'deadlineReminderBatchId'))`;

const unknownEvent = Prisma.sql`(
  (m."templateKey"::text IN (${list(EVENT_EMAIL_TEMPLATE_KEYS)}) OR COALESCE(m."metadata"->>'trigger', '') IN (${list(EVENT_EMAIL_TRIGGERS)})
    OR ${lostReminderEntry})
  AND cardinality(${messageEventIds}) = 0)`;

/**
 * Every event of the message has been over for a year. For an event email whose event is unknown: no event that still
 * keeps its history existed when it was sent, so none of them can be its event.
 */
function messageEventsOver(open: OpenEvents) {
  return Prisma.sql`NOT (${messageEventIds} && ${textArray(open.ids)})
    AND NOT (${unknownEvent} AND ${open.oldestCreatedAt ? Prisma.sql`m."createdAt" >= ${open.oldestCreatedAt}` : Prisma.sql`FALSE`})`;
}

/**
 * Each address's latest delivery status time and earliest stored bounce or complaint, as `a`. Grouped once for the whole
 * run: looked up row by row, a large outbox takes minutes. Rows whose address was removed are no one's.
 */
const messageFrom = Prisma.sql`FROM "MessageOutbox" m
  LEFT JOIN "Registration" r ON r."id" = m."registrationId"
  LEFT JOIN (SELECT lower(o."recipientEmail") AS "address", max(o."providerStatusAt") AS "latestAt",
      min(o."providerStatusAt") FILTER (WHERE o."providerDeliveryStatus"::text IN ('BOUNCED', 'COMPLAINED')) AS "bouncedAt"
    FROM "MessageOutbox" o
    WHERE o."providerDeliveryStatus" IS NOT NULL AND o."providerStatusAt" IS NOT NULL AND o."recipientEmail" <> ${REMOVED_RECIPIENT}
    GROUP BY 1) a ON a."address" = lower(m."recipientEmail")`;

function messageNotHeld(kept: Kept) {
  const parts: Prisma.Sql[] = [sqlTrue];
  if (kept.eventIds.length) {
    parts.push(Prisma.sql`NOT (${messageEventIds} && ${textArray(kept.eventIds)})`);
    // It may be the held event's.
    parts.push(Prisma.sql`NOT ${unknownEvent}`);
  }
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
 * it from this row, so the address, the status and its time stay. Needs `a` from `messageFrom`.
 */
const onlyBounceRecord = Prisma.sql`COALESCE(
  m."providerDeliveryStatus"::text IN ('BOUNCED', 'COMPLAINED') AND m."providerStatusAt" >= a."latestAt"
  AND NOT EXISTS (SELECT 1 FROM "EmailAddressSuppression" s WHERE s."normalizedEmail" = lower(m."recipientEmail")
    AND (s."reenabledAt" IS NULL OR s."reenabledAt" >= m."providerStatusAt")), FALSE)`;

/** The held sign-up notice is found by its row, so it stays while its event still has sign-ups that would raise it. */
const heldSignupNotice = Prisma.sql`(
  m."templateKey"::text = 'PARENT_SIGNUPS_HELD'
  AND EXISTS (SELECT 1 FROM "ClubParentSubmission" p WHERE p."eventId" = split_part(m."idempotencyKey", ':', 2)
    AND p."status"::text IN ('DECLINED', 'PENDING')))`;

/**
 * The row with an address's latest delivery status, while an older bounce or complaint for it is still stored. Removing
 * it would make the old bounce the latest one and hold the address back, so it stays until the older row has gone.
 */
const hidesOlderBounce = Prisma.sql`COALESCE(
  m."providerDeliveryStatus"::text NOT IN ('BOUNCED', 'COMPLAINED') AND m."providerStatusAt" >= a."latestAt"
  AND a."bouncedAt" <= m."providerStatusAt", FALSE)`;

/** Rows that lose their content and stay. */
const mustStay = Prisma.sql`(${invoiceRecord} OR ${onlyBounceRecord} OR ${heldSignupNotice} OR ${hidesOlderBounce})`;

/**
 * Already blanked and with nothing more to remove. An invoice row or held notice that kept its address while it was a
 * delivery status record loses the address later.
 */
const settled = Prisma.sql`(m."subjectSnapshot" = ${REMOVED_MESSAGE_SUBJECT} AND (${onlyBounceRecord} OR ${hidesOlderBounce}
  OR ((${invoiceRecord} OR ${heldSignupNotice}) AND m."recipientEmail" = ${REMOVED_RECIPIENT})))`;

/** A message that is past its keep time. `m` and `r` are joined by `messageFrom`. */
function expiredMessage(cutoffDay: string, kept: Kept, open: OpenEvents, now: Date) {
  return Prisma.sql`
    m."status"::text NOT IN ('PENDING', 'PROCESSING')
    AND ${before(Prisma.sql`GREATEST(m."createdAt", m."sentAt", m."capturedAt", m."failedAt")`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${messageEventsOver(open)}
    AND NOT EXISTS (SELECT 1 FROM "MessageOutboxFile" f WHERE f."messageOutboxId" = m."id" AND f."linkExpiresAt" > ${now})
    AND ${messageNotHeld(kept)}
    AND NOT ${settled}`;
}

/**
 * The next batch, oldest first. A copy (a retry or resend) waits until the message it copies is gone or blanked, so a
 * failed original is never left looking unsent because its later copy went first.
 */
async function removeMessages(db: Db, cutoffDay: string, kept: Kept, open: OpenEvents, now: Date, batch: number, counts: MessageRetentionCounts) {
  const rows = await db.$queryRaw<Array<{ id: string; invoice: boolean; bounce: boolean; notice: boolean; waits: boolean; eventIds: string[]; trigger: string | null; reminderBatchId: string | null }>>(Prisma.sql`
    SELECT m."id", ${invoiceRecord} AS "invoice", ${onlyBounceRecord} AS "bounce", ${heldSignupNotice} AS "notice", ${hidesOlderBounce} AS "waits",
      ${messageEventIds} AS "eventIds", m."metadata"->>'trigger' AS "trigger", m."metadata"->>'deadlineReminderBatchId' AS "reminderBatchId"
    ${messageFrom}
    WHERE ${expiredMessage(cutoffDay, kept, open, now)}
      AND (m."retryOfMessageId" IS NULL OR EXISTS (SELECT 1 FROM "MessageOutbox" o
        WHERE o."id" = m."retryOfMessageId" AND o."subjectSnapshot" = ${REMOVED_MESSAGE_SUBJECT}))
    ORDER BY m."createdAt", m."id"
    LIMIT ${batch}
    FOR UPDATE OF m SKIP LOCKED`);
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  counts.providerEvents += (await db.messageProviderEvent.deleteMany({ where: { messageOutboxId: { in: ids } } })).count;
  counts.deliveryAttempts += (await db.messageDeliveryAttempt.deleteMany({ where: { messageOutboxId: { in: ids } } })).count;

  const blank = rows.filter((row) => row.invoice || row.bounce || row.notice || row.waits);
  const blankIds = blank.map((row) => row.id);
  if (blankIds.length > 0) {
    await db.messageOutboxFile.deleteMany({ where: { messageOutboxId: { in: blankIds } } });
    for (const row of blank) {
      // Only the event and the kind of email stay, so the row keeps its event's clock and holds.
      const metadata = JSON.stringify({ ...(row.eventIds.length ? { eventIds: [...new Set(row.eventIds)] } : {}), ...(row.trigger ? { trigger: row.trigger } : {}), ...(row.reminderBatchId ? { deadlineReminderBatchId: row.reminderBatchId } : {}) });
      // Written in SQL so `updatedAt` stays: blanking must not bring an old bounce back to the top of a problem list.
      // A blanked row must never be retried. Only the delivery status of an address needs it. An invoice keeps its own attachment.
      await db.$executeRaw`UPDATE "MessageOutbox" SET
        "subjectSnapshot" = ${REMOVED_MESSAGE_SUBJECT}, "bodyTextSnapshot" = '', "bodyHtmlSnapshot" = NULL, "preheaderSnapshot" = NULL,
        "recipientName" = NULL, "lastError" = NULL, "metadata" = ${metadata}::jsonb,
        "status" = CASE WHEN "status" = 'FAILED' THEN 'CANCELLED'::"MessageOutboxStatus" ELSE "status" END,
        "recipientEmail" = CASE WHEN ${row.bounce || row.waits} THEN "recipientEmail" ELSE ${REMOVED_RECIPIENT} END,
        "attachmentId" = CASE WHEN ${row.invoice} THEN "attachmentId" ELSE NULL END
        WHERE "id" = ${row.id}`;
    }
    counts.messagesBlanked += blankIds.length;
  }
  const deleteIds = rows.filter((row) => !blankIds.includes(row.id)).map((row) => row.id);
  counts.messages += (await db.messageOutbox.deleteMany({ where: { id: { in: deleteIds }, status: { notIn: ["PENDING", "PROCESSING"] } } })).count;
}

/**
 * Provider notices that were never matched to a message. They can't be tied to anyone or to an event, so any active hold
 * keeps them all.
 */
function expiredUnmatchedEvent(cutoffDay: string) {
  return Prisma.sql`p."messageOutboxId" IS NULL AND ${before(Prisma.sql`p."receivedAt"`, CONFERENCE_TIME_ZONE, cutoffDay)}`;
}

const anyHold = (kept: Kept) => kept.anyPerson || kept.eventIds.length > 0;

/**
 * Stored files of messages that no message points at any more. An invoice's PDF and a registration's PDF are records of
 * their own and stay. A file can't be tied to a person, so a hold on one keeps them all; with an event hold, a file with
 * no event can't be tied either and stays.
 */
function expiredAttachment(cutoffDay: string, kept: Kept, open: OpenEvents) {
  const parts: Prisma.Sql[] = [sqlTrue];
  if (kept.anyPerson) parts.push(Prisma.sql`FALSE`);
  if (kept.eventIds.length) parts.push(Prisma.sql`a."eventId" IS NOT NULL AND a."eventId" NOT IN (${list(kept.eventIds)})`);
  return Prisma.sql`
    ${before(Prisma.sql`a."createdAt"`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${eventOver(Prisma.sql`a."eventId"`, open)}
    AND NOT EXISTS (SELECT 1 FROM "InvoiceVersionDocument" i WHERE i."attachmentId" = a."id")
    AND NOT EXISTS (SELECT 1 FROM "RegistrationPdfDocument" d WHERE d."attachmentId" = a."id")
    AND ${Prisma.join(parts, " AND ")}`;
}

/** The outbox row `o` has had its content removed. */
const blanked = Prisma.sql`o."subjectSnapshot" = ${REMOVED_MESSAGE_SUBJECT}`;

/**
 * Addresses and names on the approved list of a finished scheduled email. The row stays, for the schedule's counts.
 * `gone` says which outbox row `o` no longer needs them: a blanked one, and in a preview one that is due.
 */
function expiredScheduledRecipient(cutoffDay: string, kept: Kept, open: OpenEvents, gone: Prisma.Sql = blanked) {
  const parts: Prisma.Sql[] = [sqlTrue];
  if (kept.eventIds.length) parts.push(Prisma.sql`s."eventId" NOT IN (${list(kept.eventIds)})`);
  if (kept.registrationIds.length) parts.push(Prisma.sql`s."registrationId" NOT IN (${list(kept.registrationIds)})`);
  if (kept.emails.length) parts.push(Prisma.sql`lower(btrim(s."recipientEmail")) NOT IN (${list(kept.emails)})`);
  for (const name of kept.names) parts.push(Prisma.sql`strpos(lower(s."recipientName"), ${name}) = 0`);
  return Prisma.sql`
    s."recipientEmail" NOT LIKE 'removed:%'
    AND (s."outboxMessageId" IS NULL OR EXISTS (SELECT 1 FROM "MessageOutbox" o WHERE o."id" = s."outboxMessageId" AND (${gone})))
    AND b."status"::text IN ('COMPLETED', 'CANCELLED', 'FAILED')
    AND ${before(Prisma.sql`GREATEST(s."updatedAt", b."sendAt")`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${eventOver(Prisma.sql`s."eventId"`, open)}
    AND ${Prisma.join(parts, " AND ")}`;
}

/**
 * A message of a club's record that still needs it: delivery `d` to outbox row `o` that is not `gone`, or to a held
 * person's address.
 */
function clubDeliveryLeft(kept: Kept, gone: Prisma.Sql = blanked) {
  return Prisma.sql`SELECT 1 FROM "ClubMessageDelivery" d JOIN "MessageOutbox" o ON o."id" = d."outboxMessageId"
    WHERE d."messageId" = c."id" AND (NOT (${gone})${kept.emails.length ? Prisma.sql` OR lower(btrim(o."recipientEmail")) IN (${list(kept.emails)})` : Prisma.empty})`;
}

/** A club's own record of an email it sent (subject and text), once its messages are gone or blanked. */
function expiredClubMessage(cutoffDay: string, kept: Kept) {
  const parts: Prisma.Sql[] = [sqlTrue];
  for (const name of kept.names) parts.push(Prisma.sql`strpos(lower(concat_ws(' ', c."subject", c."bodyText")), ${name}) = 0`);
  return Prisma.sql`
    ${before(Prisma.sql`c."createdAt"`, CONFERENCE_TIME_ZONE, cutoffDay)}
    AND ${Prisma.join(parts, " AND ")}`;
}

/**
 * One removal transaction, with the hold table locked first. Its counts-only audit entry (never an address, a subject or
 * a message id) is written in the same transaction, so nothing is removed without one.
 */
async function runStep(
  cutoffDay: string,
  now: Date,
  totals: MessageRetentionCounts,
  step: (db: Db, kept: Kept, open: OpenEvents, counts: MessageRetentionCounts) => Promise<void>,
) {
  const done = await getPrisma().$transaction(async (tx) => {
    // Compiling these queries costs far more than running them.
    await tx.$executeRaw`SET LOCAL jit = off`;
    const kept = await keptByHolds(tx, await lockHeldRecords(tx));
    const counts = { ...EMPTY };
    await step(tx, kept, await openEvents(tx, cutoffDay, now), counts);
    if (Object.values(counts).some((count) => count > 0)) {
      await writeAuditLog({
        action: "MESSAGE_HISTORY_EXPIRED",
        entityType: "MessageOutbox",
        entityId: "retention",
        summary: "Deleted message history after the retention period.",
        metadata: { cutoffDay, ...counts },
      }, tx);
    }
    return counts;
  }, { timeout: 60_000, maxWait: 10_000 });
  for (const key of Object.keys(totals) as Array<keyof MessageRetentionCounts>) totals[key] += done[key];
}

/** One bounded, idempotent run; the scheduled sweep calls it on every pass until nothing is left. */
export async function deleteExpiredMessageHistory(now = new Date(), options: { batch?: number } = {}): Promise<MessageRetentionCounts> {
  const batch = options.batch ?? MESSAGE_RETENTION_BATCH;
  const cutoffDay = messageRetentionCutoffDay(now, CONFERENCE_TIME_ZONE);
  const totals = { ...EMPTY };

  await runStep(cutoffDay, now, totals, async (tx, kept, open, counts) => {
    await removeMessages(tx, cutoffDay, kept, open, now, batch, counts);
    if (!anyHold(kept)) {
      counts.providerEvents += await tx.$executeRaw(Prisma.sql`DELETE FROM "MessageProviderEvent" WHERE "id" IN (
        SELECT p."id" FROM "MessageProviderEvent" p WHERE ${expiredUnmatchedEvent(cutoffDay)} ORDER BY p."receivedAt" LIMIT ${batch})`);
    }
    counts.scheduledRecipients += await tx.$executeRaw(Prisma.sql`
      UPDATE "ScheduledEmailRecipient" SET "recipientEmail" = 'removed:' || "id", "recipientName" = ''
      WHERE "id" IN (SELECT s."id" FROM "ScheduledEmailRecipient" s JOIN "ScheduledEmailBatch" b ON b."id" = s."batchId"
        WHERE ${expiredScheduledRecipient(cutoffDay, kept, open)} LIMIT ${batch})`);
    counts.clubMessages += await tx.$executeRaw(Prisma.sql`DELETE FROM "ClubMessage" WHERE "id" IN (
      SELECT c."id" FROM "ClubMessage" c WHERE ${expiredClubMessage(cutoffDay, kept)}
        AND NOT EXISTS (${clubDeliveryLeft(kept)}) LIMIT ${batch})`);
  });

  // Apart from the rest: the database only allows this once its migration is in, and a refusal must not undo the above.
  await runStep(cutoffDay, now, totals, async (tx, kept, open, counts) => {
    await tx.$executeRaw`SELECT set_config('imsda.message_retention', 'on', true)`;
    counts.attachments += await tx.$executeRaw(Prisma.sql`DELETE FROM "MessageAttachment" WHERE "id" IN (
      SELECT a."id" FROM "MessageAttachment" a WHERE ${expiredAttachment(cutoffDay, kept, open)}
        AND NOT EXISTS (SELECT 1 FROM "MessageOutbox" m WHERE m."attachmentId" = a."id") LIMIT ${batch})`);
  });
  return totals;
}

/**
 * What the sweep would remove in all, over as many runs as it takes. Reads only: counts, no address or content. Stored
 * files are counted when every message that uses them is due too.
 */
export async function previewExpiredMessageHistory(now = new Date()): Promise<MessageRetentionCounts & { cutoffDay: string }> {
  const db = getPrisma();
  const cutoffDay = messageRetentionCutoffDay(now, CONFERENCE_TIME_ZONE);
  const kept = await keptByHolds(db, await loadHeldRecords(db));
  const open = await openEvents(db, cutoffDay, now);
  const expired = expiredMessage(cutoffDay, kept, open, now);
  const due = Prisma.sql`SELECT m."id" ${messageFrom} WHERE ${expired}`;
  const goneAfterSweep = Prisma.sql`${blanked} OR o."id" IN (${due})`;
  const number = async (query: Prisma.Sql) => Number((await db.$queryRaw<Array<{ count: bigint }>>(query))[0]?.count ?? 0);
  const [messages, messagesBlanked, deliveryAttempts, matchedEvents, unmatchedEvents, attachments, scheduledRecipients, clubMessages] = await Promise.all([
    number(Prisma.sql`SELECT count(*) AS count ${messageFrom} WHERE ${expired} AND NOT ${mustStay}`),
    number(Prisma.sql`SELECT count(*) AS count ${messageFrom} WHERE ${expired} AND ${mustStay}`),
    number(Prisma.sql`SELECT count(*) AS count FROM "MessageDeliveryAttempt" t WHERE t."messageOutboxId" IN (${due})`),
    number(Prisma.sql`SELECT count(*) AS count FROM "MessageProviderEvent" p WHERE p."messageOutboxId" IN (${due})`),
    anyHold(kept) ? 0 : number(Prisma.sql`SELECT count(*) AS count FROM "MessageProviderEvent" p WHERE ${expiredUnmatchedEvent(cutoffDay)}`),
    number(Prisma.sql`SELECT count(*) AS count FROM "MessageAttachment" a WHERE ${expiredAttachment(cutoffDay, kept, open)}
      AND NOT EXISTS (SELECT 1 FROM "MessageOutbox" o WHERE o."attachmentId" = a."id" AND o."id" NOT IN (${due}))`),
    number(Prisma.sql`SELECT count(*) AS count FROM "ScheduledEmailRecipient" s JOIN "ScheduledEmailBatch" b ON b."id" = s."batchId"
      WHERE ${expiredScheduledRecipient(cutoffDay, kept, open, goneAfterSweep)}`),
    number(Prisma.sql`SELECT count(*) AS count FROM "ClubMessage" c WHERE ${expiredClubMessage(cutoffDay, kept)}
      AND NOT EXISTS (${clubDeliveryLeft(kept, goneAfterSweep)})`),
  ]);
  return { cutoffDay, messages, messagesBlanked, deliveryAttempts, providerEvents: matchedEvents + unmatchedEvents, attachments, scheduledRecipients, clubMessages };
}
