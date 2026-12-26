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
const OLD = new Date("2017-01-10T12:00:00Z");
const RECENT = new Date("2018-09-01T12:00:00Z");
const eventIds = { over: `${P}_over`, late: `${P}_late`, held: `${P}_held` };
const people = { holder: `${P}_person` };
const club = `${P}_club`;
const address = (label: string) => `${label}@${P}.example.test`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function cleanup() {
  await prisma.healthSnapshotHold.deleteMany({ where: { reason: { startsWith: P } } });
  await prisma.messageProviderEvent.deleteMany({ where: { providerEventId: { startsWith: P } } });
  await prisma.messageOutbox.deleteMany({ where: { idempotencyKey: { startsWith: P } } });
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

  const preview = await previewExpiredMessageHistory(now);
  assert(preview.messages > 0 && preview.messagesBlanked === 1 && preview.attachments === 0 && preview.scheduledRecipients === 1 && preview.clubMessages === 1, `the preview counts what is due: ${JSON.stringify(preview)}`);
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
  const bounce = await row("bounce");
  assert(bounce.subjectSnapshot === REMOVED_MESSAGE_SUBJECT && bounce.bodyTextSnapshot === "" && bounce.recipientName === null && bounce.metadata === null, "the only record of a bounce loses its content");
  assert(bounce.recipientEmail === address("bounce") && bounce.providerDeliveryStatus === "BOUNCED" && bounce.recipientEmail !== REMOVED_RECIPIENT, "and keeps the address and the bounce");
  assert(!(await exists("listed-bounce")), "a bounce the do-not-send list covers is deleted");
  assert((await prisma.emailAddressSuppression.count({ where: { normalizedEmail: address("listed-bounce") } })) === 1, "the do-not-send list stays");
  assert((await prisma.clubMessage.count({ where: { id: `${P}_club_old` } })) === 0 && (await prisma.clubMessage.count({ where: { id: `${P}_club_recent` } })) === 1, "a club's copy of an old message goes");
  const cleared = await prisma.scheduledEmailRecipient.findUniqueOrThrow({ where: { id: listed.id } });
  assert(cleared.recipientEmail === `removed:${listed.id}` && cleared.recipientName === "", "a finished schedule's list loses its addresses and names");

  // Without the person hold.
  await prisma.healthSnapshotHold.updateMany({ where: { reason: `${P} person hold` }, data: { liftedAt: new Date() } });
  await run();
  assert(!(await exists("copy")) && !(await exists("to-held-person")) && !(await exists("about-held-person")) && !(await exists("held-registration")), "what only the lifted hold kept is deleted");
  assert(await exists("event-hold"), "the event hold still keeps its event");
  assert(!(await fileExists("orphan")) && !(await fileExists("alone")), "files nothing uses are deleted");
  assert((await fileExists("shared")) && (await fileExists("orphan-late")) && (await fileExists("orphan-recent")), "a file still used, of a recent event, or recent itself stays");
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
