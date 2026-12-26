/**
 * Proves message history retention (#179) against a real PostgreSQL database: one year, each event on its own clock,
 * messages with no event, waiting messages, legal holds on an event and on a person, a copy never deleted before its
 * original, the only record of a bounce kept without its content, stored files deleted only once nothing uses them (and
 * never otherwise), scheduled-email lists and club messages cleared, a counts-only audit, and a second run doing nothing.
 *
 * Everything it creates is dated before 2019 and the step runs with a 2019 clock, so no other row in the database is old
 * enough to be touched. Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:message-retention
 */
import { loadEnvConfig } from "@next/env";
import { createHash } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { deleteExpiredMessageHistory, previewExpiredMessageHistory } from "@/modules/communications/message-retention";
import { REMOVED_MESSAGE_SUBJECT, REMOVED_RECIPIENT } from "@/modules/communications/message-retention-domain";

loadEnvConfig(process.cwd());

const databaseHost = (() => {
  try { return new URL(process.env.DATABASE_URL ?? "").hostname; } catch { return ""; }
})();
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(databaseHost)) {
  console.error(`Refusing to run: DATABASE_URL points at "${databaseHost || "nothing"}", not a local or CI database.`);
  process.exit(1);
}

const prisma = new PrismaClient();
const P = "mret";
const now = new Date("2019-06-15T15:00:00Z");
const MANY = 30_000;
const OLD = new Date("2017-01-10T12:00:00Z");
const RECENT = new Date("2018-09-01T12:00:00Z");
const eventIds = { over: `${P}_over`, late: `${P}_late`, held: `${P}_held`, extended: `${P}_extended`, redated: `${P}_redated` };
const people = { holder: `${P}_person` };
const club = `${P}_club`;
const address = (label: string) => `${label}@${P}.example.test`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { eventId: { in: Object.values(eventIds) } } });
  await prisma.healthSnapshotHold.deleteMany({ where: { reason: { startsWith: P } } });
  await prisma.messageProviderEvent.deleteMany({ where: { providerEventId: { startsWith: P } } });
  await prisma.messageOutbox.deleteMany({ where: { idempotencyKey: { startsWith: P } } });
  await prisma.deadlineReminderBatch.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.calendarEntry.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.clubParentSubmission.deleteMany({ where: { organizationId: club } });
  await prisma.clubParentIntake.deleteMany({ where: { organizationId: club } });
  await prisma.event.deleteMany({ where: { id: { in: Object.values(eventIds) } } });
  await prisma.organization.deleteMany({ where: { id: club } });
  await prisma.person.deleteMany({ where: { id: people.holder } });
  await prisma.emailAddressSuppression.deleteMany({ where: { normalizedEmail: { endsWith: `@${P}.example.test` } } });
  // The leftover attachments of events removed above go with them; the no-event one is removed the way the step does.
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`SELECT set_config('imsda.message_retention', 'on', true)`),
    prisma.messageAttachment.deleteMany({ where: { id: { startsWith: P } } }),
  ]);
}

async function message(label: string, over: Partial<Prisma.MessageOutboxUncheckedCreateInput> = {}) {
  return prisma.messageOutbox.create({
    data: {
      id: `${P}_${label}`,
      eventId: eventIds.over,
      templateKey: "CUSTOM_MESSAGE",
      recipientKind: "REGISTRANT",
      recipientEmail: address(label),
      senderNameSnapshot: "Verify",
      subjectSnapshot: `Subject ${label}`,
      bodyTextSnapshot: `Body ${label}`,
      idempotencyKey: `${P}:${label}`,
      correlationId: `${P}:${label}`,
      status: "SENT",
      createdAt: OLD,
      sentAt: OLD,
      ...over,
    },
  });
}

async function attachment(label: string, eventId: string | null, createdAt = OLD) {
  const content = Buffer.from(`file ${label}`);
  return prisma.messageAttachment.create({
    data: { id: `${P}_file_${label}`, eventId, filename: `${label}.pdf`, contentType: "application/pdf", sizeBytes: content.byteLength, sha256: createHash("sha256").update(content).digest("hex"), content, createdAt },
  });
}

const exists = async (label: string) => (await prisma.messageOutbox.count({ where: { id: `${P}_${label}` } })) === 1;
const row = (label: string) => prisma.messageOutbox.findUniqueOrThrow({ where: { id: `${P}_${label}` } });
const fileExists = async (label: string) => (await prisma.messageAttachment.count({ where: { id: `${P}_file_${label}` } })) === 1;
const run = (batch?: number) => deleteExpiredMessageHistory(now, batch ? { batch } : {});

async function main() {
  await cleanup();
  const event = (id: string, endsAt: string) => prisma.event.create({ data: { id, slug: id.replace(/_/g, "-"), name: id, startsAt: new Date(endsAt), endsAt: new Date(endsAt), timezone: "America/Chicago" } });
  await event(eventIds.over, "2017-02-01T12:00:00Z");
  // Ended less than a year before the clock: its old messages stay.
  await event(eventIds.late, "2018-12-01T12:00:00Z");
  await event(eventIds.held, "2017-02-01T12:00:00Z");
  // Its stored end is long past, but a location runs to a later day.
  await event(eventIds.extended, "2017-02-01T12:00:00Z");
  await prisma.eventLocation.create({ data: { eventId: eventIds.extended, name: "Later", normalizedName: "later", lastDay: "2018-12-01" } });
  // Over by its dates, but staff changed them just now.
  await event(eventIds.redated, "2017-02-01T12:00:00Z");
  await prisma.auditLog.create({ data: { eventId: eventIds.redated, action: "CALENDAR_EVENT_DATES_UPDATED", entityType: "Event", correlationId: P, summary: "verify" } });
  // The open event already existed when the old messages were sent.
  await prisma.event.update({ where: { id: eventIds.late }, data: { createdAt: new Date("2016-01-01T00:00:00Z") } });
  await prisma.person.create({ data: { id: people.holder, firstName: "Heldfirst", lastName: "Heldlast", normalizedEmail: address("held-person") } });
  await prisma.organization.create({ data: { id: club, type: "CLUB", name: `${P} club`, normalizedName: `${P} club` } });

  const shared = await attachment("shared", eventIds.over);
  const alone = await attachment("alone", eventIds.over);
  await attachment("orphan", eventIds.over);
  await attachment("orphan-late", eventIds.late);
  await attachment("orphan-recent", eventIds.over, RECENT);

  await message("old", { attachmentId: alone.id });
  await prisma.messageDeliveryAttempt.create({ data: { messageOutboxId: `${P}_old`, attemptNumber: 1, provider: "verify", status: "SENT" } });
  const providerEvent = (label: string, messageOutboxId: string | null, receivedAt = OLD) => prisma.messageProviderEvent.create({
    data: { messageOutboxId, provider: "RESEND", providerEventId: `${P}:${label}`, providerMessageId: `${P}:${label}`, eventType: "email.delivered", occurredAt: receivedAt, receivedAt, payload: { to: address(label) } },
  });
  await providerEvent("old", `${P}_old`);
  await providerEvent("unmatched", null);
  await providerEvent("unmatched-recent", null, RECENT);
  await message("sharing-old", { attachmentId: shared.id });
  await message("sharing-new", { attachmentId: shared.id, createdAt: RECENT, sentAt: RECENT });
  await message("recent", { createdAt: RECENT, sentAt: RECENT });
  // Made long ago but sent lately.
  await message("sent-lately", { sentAt: RECENT });
  await message("late-event", { eventId: eventIds.late });
  await message("no-event-old", { eventId: null });
  await message("no-event-recent", { eventId: null, createdAt: RECENT, sentAt: RECENT });
  await message("pending", { status: "PENDING", sentAt: null, availableAt: new Date("2030-01-01T00:00:00Z") });
  await message("processing", { status: "PROCESSING", sentAt: null });
  // The original waits for nothing; its copy waits for the original.
  await message("original", { status: "FAILED", sentAt: null, failedAt: OLD });
  await message("copy", { retryOfMessageId: `${P}_original`, createdAt: new Date("2017-01-11T12:00:00Z") });
  await message("bounce", { providerDeliveryStatus: "BOUNCED", providerStatusAt: OLD, recipientName: "Bounce Person", metadata: { confirmationCode: "X" } });
  await message("listed-bounce", { providerDeliveryStatus: "BOUNCED", providerStatusAt: OLD });
  await prisma.emailAddressSuppression.create({ data: { normalizedEmail: address("listed-bounce"), reason: "BOUNCE", provider: "RESEND", suppressedAt: OLD } });

  // Emails about an event that are queued without one.
  const moduleRequest = (label: string, eventId: string) => prisma.moduleRequest.create({ data: { id: `${P}_request_${label}`, eventId, moduleKey: `${P}-${label}`, reason: "verify" } });
  const aboutEvent = (label: string, metadata: Prisma.InputJsonObject) => message(label, { eventId: null, templateKey: "MODULE_REQUEST_DECIDED", metadata });
  for (const [label, eventId] of [["late", eventIds.late], ["held", eventIds.held], ["over", eventIds.over]] as const) {
    await moduleRequest(label, eventId);
    await aboutEvent(`by-id-${label}`, { requestId: `${P}_request_${label}` });
  }
  await message("digest-late", { eventId: null, templateKey: "LOCATION_WAITLIST_DIGEST", metadata: { eventIds: [eventIds.over, eventIds.late] } });
  await aboutEvent("unknown-event", { requestId: `${P}_request_gone` });
  await message("extended-event", { eventId: eventIds.extended });
  await message("redated-event", { eventId: eventIds.redated });
  // The later "delivered" row must outlive the older bounce it supersedes, whatever order they were made in.
  await message("newer-delivered", { recipientEmail: address("healed"), providerDeliveryStatus: "DELIVERED", providerStatusAt: new Date("2017-03-01T00:00:00Z") });
  await message("older-bounced", { recipientEmail: address("healed"), providerDeliveryStatus: "BOUNCED", providerStatusAt: OLD, createdAt: RECENT, sentAt: RECENT });
  const pdfRegistration = await prisma.registration.create({ data: { eventId: eventIds.over, accountHolderPersonId: people.holder, confirmationCode: `${P}-2`, totalAmount: "0.00" } });
  const pdf = await attachment("registration-pdf", eventIds.over);
  await prisma.registrationPdfDocument.create({ data: { eventId: eventIds.over, registrationId: pdfRegistration.id, version: 1, attachmentId: pdf.id, sha256: pdf.sha256, contentHash: "h", generatorVersion: 1 } });
  await attachment("no-event", null);

  // Deadline reminders: one whose batch is gone, one about a calendar entry with no event.
  await message("lost-reminder", { eventId: null, metadata: { deadlineReminderBatchId: `${P}_batch_gone` } });
  const entry = await prisma.calendarEntry.create({ data: { id: `${P}_entry`, title: "Verify", startsOn: "2017-01-20", endsOn: "2017-01-20", createdByUserId: P, updatedByUserId: P } });
  const reminder = await prisma.deadlineReminderBatch.create({ data: { id: `${P}_reminder`, calendarEntryId: entry.id, daysBefore: 2, title: "Verify", dueOn: "2017-01-20" } });
  await message("unlinked-reminder", { eventId: null, metadata: { deadlineReminderBatchId: reminder.id } });
  // Delivered and bounced at the very same moment.
  await message("tie-delivered", { recipientEmail: address("tie"), providerDeliveryStatus: "DELIVERED", providerStatusAt: OLD });
  await message("tie-bounced", { recipientEmail: address("tie"), providerDeliveryStatus: "BOUNCED", providerStatusAt: OLD });
  // A failed original delivered late, after its copy had bounced: each waits for the other unless one is blanked.
  await message("cycle-original", { recipientEmail: address("cycle"), status: "FAILED", sentAt: null, failedAt: OLD, providerDeliveryStatus: "DELIVERED", providerStatusAt: new Date("2017-03-01T00:00:00Z") });
  await message("cycle-copy", { recipientEmail: address("cycle"), retryOfMessageId: `${P}_cycle-original`, providerDeliveryStatus: "BOUNCED", providerStatusAt: OLD, createdAt: new Date("2017-01-11T12:00:00Z") });

  await message("event-hold", { eventId: eventIds.held });
  await message("to-held-person", { eventId: null, recipientEmail: address("held-person").toUpperCase() });
  await message("about-held-person", { eventId: null, bodyTextSnapshot: "Please sign for HeldFirst HeldLast." });
  await prisma.healthSnapshotHold.create({ data: { scope: "EVENT", eventId: eventIds.held, reason: `${P} event hold` } });
  await prisma.healthSnapshotHold.create({ data: { scope: "PERSON", personId: people.holder, reason: `${P} person hold` } });

  const registration = await prisma.registration.create({ data: { eventId: eventIds.over, accountHolderPersonId: people.holder, confirmationCode: `${P}-1`, totalAmount: "0.00" } });
  await message("held-registration", { registrationId: registration.id });
  const batch = await prisma.scheduledEmailBatch.create({
    data: {
      id: `${P}_batch`, eventId: eventIds.over, name: "Verify", templateKey: "CUSTOM_MESSAGE", trigger: "ONE_TIME", localDate: "2017-01-10", localTime: "09:00", eventTimezone: "America/Chicago",
      sendAt: OLD, audienceQuery: {}, audienceQueryVersion: "1", audienceQueryHash: "h", audienceFingerprint: "f", status: "CANCELLED",
    },
  });
  const listed = await prisma.scheduledEmailRecipient.create({ data: { batchId: batch.id, eventId: eventIds.over, registrationId: `${P}_reg_x`, recipientEmail: address("listed"), recipientName: "Listed Name", updatedAt: OLD } });
  const clubNote = (label: string, createdAt: Date) => prisma.clubMessage.create({
    data: { id: `${P}_club_${label}`, organizationId: club, sentOn: createdAt.toISOString().slice(0, 10), requestId: label, contentHash: "h", subject: label, bodyText: "text", recipientCount: 1, createdAt },
  });
  await clubNote("old", OLD);
  await clubNote("recent", RECENT);

  const bouncedUpdatedAt = (await row("bounce")).updatedAt.getTime();
  // Records that point at a row which is blanked rather than deleted, or at one that stays.
  const delivered = (note: string, outbox: string) => prisma.clubMessageDelivery.create({ data: { messageId: `${P}_club_${note}`, outboxMessageId: `${P}_${outbox}` } });
  await clubNote("blanked", new Date("2017-01-11T12:00:00Z"));
  await delivered("blanked", "bounce");
  await clubNote("waiting", new Date("2017-01-12T12:00:00Z"));
  await delivered("waiting", "newer-delivered");
  await delivered("waiting", "pending");
  const linked = await prisma.scheduledEmailRecipient.create({ data: { batchId: batch.id, eventId: eventIds.over, registrationId: `${P}_reg_y`, recipientEmail: address("linked"), recipientName: "Linked Name", outboxMessageId: `${P}_tie-bounced`, updatedAt: OLD } });
  // A held sign-up notice that bounced keeps its address as the record of the bounce, and loses it once superseded.
  const intake = await prisma.clubParentIntake.create({ data: { eventId: eventIds.over, organizationId: club } });
  await prisma.clubParentSubmission.create({ data: { intakeId: intake.id, eventId: eventIds.over, organizationId: club, childFirstName: "Verify", childLastName: "Child", parentName: "Verify Parent", parentEmail: address("parent"), parentPhone: "(515) 555-0100" } });
  await message("notice", { eventId: null, templateKey: "PARENT_SIGNUPS_HELD", idempotencyKey: `${P}:${eventIds.over}:notice`, providerDeliveryStatus: "BOUNCED", providerStatusAt: OLD });

  const preview = await previewExpiredMessageHistory(now);
  assert(preview.messages > 0 && preview.messagesBlanked === 6 && preview.attachments === 0 && preview.scheduledRecipients === 2 && preview.clubMessages === 2, `the preview counts what is due: ${JSON.stringify(preview)}`);
  assert((await exists("old")) && (await fileExists("orphan")), "the preview changes nothing");

  // While a person is under a hold, files and notices that can't be tied to anyone stay.
  await run();
  assert(!(await exists("old")) && !(await exists("no-event-old")) && !(await exists("sharing-old")), "old messages of an ended event and old messages with no event are deleted");
  assert((await prisma.messageDeliveryAttempt.count({ where: { messageOutboxId: `${P}_old` } })) === 0 && (await prisma.messageProviderEvent.count({ where: { providerEventId: `${P}:old` } })) === 0, "attempts and provider notices go with their message");
  assert((await exists("recent")) && (await exists("sent-lately")) && (await exists("no-event-recent")), "a message created or sent within a year stays");
  assert(await exists("late-event"), "an event that ended less than a year ago keeps its old messages");
  assert((await exists("pending")) && (await exists("processing")), "waiting and sending messages stay");
  assert((await exists("event-hold")) && (await exists("to-held-person")) && (await exists("about-held-person")) && (await exists("held-registration")), "legal holds keep their messages");
  assert((await fileExists("orphan")) && (await prisma.messageProviderEvent.count({ where: { providerEventId: `${P}:unmatched` } })) === 1, "a person hold keeps what can't be tied to anyone");
  assert(!(await exists("original")) && (await exists("copy")), "an original goes before its copy, never the other way");
  assert(!(await exists("by-id-over")), "an email found to be about an ended event is deleted");
  assert((await exists("by-id-late")) && (await exists("by-id-held")) && (await exists("digest-late")), "an email with no event of its own keeps its event's clock and hold");
  assert(await exists("unknown-event"), "an event email whose event is unknown stays while any event is held");
  assert((await exists("extended-event")) && (await exists("redated-event")), "a location's later last day and a fresh date change keep the history");
  assert((await exists("newer-delivered")) && (await exists("older-bounced")), "the latest delivery status is not removed before an older bounce");
  for (const label of ["newer-delivered", "tie-delivered", "cycle-original"]) {
    const waiting = await row(label);
    assert(waiting.subjectSnapshot === REMOVED_MESSAGE_SUBJECT && waiting.bodyTextSnapshot === "" && waiting.recipientEmail !== REMOVED_RECIPIENT
      && waiting.providerDeliveryStatus === "DELIVERED" && waiting.providerStatusAt !== null, `${label} loses its content and keeps its delivery status while it waits`);
  }
  assert((await exists("lost-reminder")) && !(await exists("unlinked-reminder")), "a reminder whose entry is gone may be a held event's; an unlinked one is not about an event");
  const bounce = await row("bounce");
  assert(bounce.updatedAt.getTime() === bouncedUpdatedAt, "blanking does not make an old bounce look new");
  assert(bounce.subjectSnapshot === REMOVED_MESSAGE_SUBJECT && bounce.bodyTextSnapshot === "" && bounce.recipientName === null
    && JSON.stringify(bounce.metadata) === JSON.stringify({ eventIds: [eventIds.over] }), "the only record of a bounce loses its content");
  assert(bounce.recipientEmail === address("bounce") && bounce.providerDeliveryStatus === "BOUNCED" && bounce.recipientEmail !== REMOVED_RECIPIENT, "and keeps the address and the bounce");
  assert(!(await exists("listed-bounce")), "a bounce the do-not-send list covers is deleted");
  assert((await prisma.emailAddressSuppression.count({ where: { normalizedEmail: address("listed-bounce") } })) === 1, "the do-not-send list stays");
  assert((await prisma.clubMessage.count({ where: { id: `${P}_club_old` } })) === 0 && (await prisma.clubMessage.count({ where: { id: `${P}_club_recent` } })) === 1, "a club's copy of an old message goes");
  const cleared = await prisma.scheduledEmailRecipient.findUniqueOrThrow({ where: { id: listed.id } });
  assert(cleared.recipientEmail === `removed:${listed.id}` && cleared.recipientName === "", "a finished schedule's list loses its addresses and names");

  assert((await prisma.clubMessage.count({ where: { id: `${P}_club_blanked` } })) === 0, "a club's copy goes when its message is blanked");
  assert((await prisma.clubMessage.count({ where: { id: `${P}_club_waiting` } })) === 1, "a club's copy stays while one of its messages is waiting");
  const unlinked = await prisma.scheduledEmailRecipient.findUniqueOrThrow({ where: { id: linked.id } });
  assert(unlinked.recipientEmail === `removed:${linked.id}` && unlinked.recipientName === "", "a schedule's entry for a blanked message loses its name and address");
  assert((await row("notice")).recipientEmail === address("notice"), "a bounced held notice keeps its address as the bounce record");
  await message("notice-later", { recipientEmail: address("notice"), providerDeliveryStatus: "DELIVERED", providerStatusAt: new Date("2017-04-01T00:00:00Z"), createdAt: RECENT, sentAt: RECENT });
  await run();
  assert((await row("notice")).recipientEmail === REMOVED_RECIPIENT, "and loses the address once a later status supersedes it");

  // Without the person hold.
  await prisma.healthSnapshotHold.updateMany({ where: { reason: `${P} person hold` }, data: { liftedAt: new Date() } });
  await run();
  assert(!(await exists("copy")) && !(await exists("to-held-person")) && !(await exists("about-held-person")) && !(await exists("held-registration")), "what only the lifted hold kept is deleted");
  assert((await exists("event-hold")) && (await exists("by-id-held")) && (await exists("unknown-event")), "the event hold still keeps its event and what may be its");
  assert(!(await fileExists("orphan")) && !(await fileExists("alone")), "files nothing uses are deleted");
  assert((await fileExists("shared")) && (await fileExists("orphan-late")) && (await fileExists("orphan-recent")), "a file still used, of a recent event, or recent itself stays");
  assert((await fileExists("registration-pdf")) && (await fileExists("no-event")), "a registration PDF stays, and with an event hold so does a file with no event");
  assert((await prisma.messageProviderEvent.count({ where: { providerEventId: `${P}:unmatched` } })) === 1, "an event hold keeps unmatched provider notices");

  // Without any hold, and once the open event is newer than the message with no known event.
  await prisma.healthSnapshotHold.updateMany({ where: { reason: `${P} event hold` }, data: { liftedAt: new Date() } });
  await prisma.event.update({ where: { id: eventIds.late }, data: { createdAt: OLD } });
  await run();
  assert(await exists("unknown-event"), "an event that existed when it was sent, and is not over, keeps it");
  await prisma.event.update({ where: { id: eventIds.late }, data: { createdAt: RECENT } });
  await prisma.messageOutbox.update({ where: { id: `${P}_older-bounced` }, data: { createdAt: OLD, sentAt: OLD } });
  await run();
  await run();
  assert(!(await exists("unknown-event")) && !(await exists("by-id-held")) && !(await exists("event-hold")), "with no hold and no possible open event, they go");
  assert(!(await exists("newer-delivered")), "once the older bounce is gone the later status goes too");
  assert(!(await exists("lost-reminder")), "with no hold and no possible open event, a reminder with a lost entry goes");
  assert(!(await exists("cycle-copy")) && !(await exists("cycle-original")), "an original and its bounced copy delivered out of order do not wait for each other");
  const tie = await row("tie-bounced");
  assert(tie.subjectSnapshot === REMOVED_MESSAGE_SUBJECT && tie.recipientEmail === address("tie"), "a tie keeps the bounce");
  assert((await row("tie-delivered")).bodyTextSnapshot === "", "and nothing of either message");
  assert(!(await fileExists("no-event")) && (await fileExists("registration-pdf")), "a registration PDF is never deleted");
  assert((await prisma.messageProviderEvent.count({ where: { providerEventId: `${P}:unmatched` } })) === 0 && (await prisma.messageProviderEvent.count({ where: { providerEventId: `${P}:unmatched-recent` } })) === 1, "old unmatched provider notices are deleted");

  const again = await run();
  assert(Object.values(again).every((count) => count === 0), "a second run does nothing");

  let refused = false;
  await prisma.messageAttachment.delete({ where: { id: `${P}_file_orphan-recent` } }).catch(() => { refused = true; });
  assert(refused, "outside the retention step a stored file is still never deleted");

  // Bounded batches.
  await message("batch-1", { eventId: null });
  await message("batch-2", { eventId: null });
  assert((await run(1)).messages === 1 && (await run(1)).messages === 1, "each run takes at most one batch");

  // A large outbox: one run finishes well inside the transaction's time limit.
  await prisma.$executeRaw`INSERT INTO "MessageOutbox" ("id", "templateKey", "recipientKind", "recipientEmail", "senderNameSnapshot", "subjectSnapshot",
      "bodyTextSnapshot", "idempotencyKey", "correlationId", "status", "createdAt", "updatedAt", "sentAt", "providerDeliveryStatus", "providerStatusAt")
    SELECT ${`${P}_many_`} || n, 'CUSTOM_MESSAGE', 'REGISTRANT', 'many' || (n % 20000) || ${`@${P}.example.test`}, 'Verify', 'Many', 'Many',
      ${`${P}:many:`} || n, ${`${P}:many`}, 'SENT', ${OLD}, ${OLD}, ${OLD}, 'DELIVERED', ${OLD}
    FROM generate_series(1, ${MANY}) AS n`;
  const started = Date.now();
  assert((await previewExpiredMessageHistory(now)).messages >= MANY, "the preview counts a large outbox");
  assert((await run()).messages === 500, "a run over a large outbox takes one batch");
  const seconds = (Date.now() - started) / 1000;
  assert(seconds < 20, `a preview and a run over ${MANY} rows finish quickly (took ${seconds}s)`);
  console.log(`Preview and one run over ${MANY} delivered rows took ${seconds}s.`);

  const audits = await prisma.auditLog.findMany({ where: { action: "MESSAGE_HISTORY_EXPIRED" } });
  assert(audits.length > 0 && !JSON.stringify(audits).includes(`${P}.example.test`) && !JSON.stringify(audits).includes("Subject "), "the audit holds counts only");
  await prisma.auditLog.deleteMany({ where: { action: "MESSAGE_HISTORY_EXPIRED" } });

  console.log("Message history retention verified: one year, each event on its own clock, waiting messages and legal holds kept, copies never ahead of originals, bounce records kept without content, files deleted only when unused, bounded and idempotent, counts-only audit.");
}

main()
  .then(async () => { await cleanup(); })
  .catch(async (error) => {
    console.error(error);
    await cleanup().catch(() => undefined);
    process.exitCode = 1;
  })
  .finally(async () => { await prisma.$disconnect(); });
