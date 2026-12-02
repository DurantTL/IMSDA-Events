/**
 * Proves the club message daily limit (#1691) against a real PostgreSQL database, with the real send path: several
 * sends at the same moment from one club let exactly one through; a repeat of the same request id returns the first
 * result and queues nothing more; another club is not limited by this one; an opted-out and a suppressed address are
 * left out; the queued rows are ordinary outbox rows with no event; and a deleted outbox row takes its link with it.
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:club-messages
 */
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";

loadEnvConfig(process.cwd());
// Fictitious values so account email counts as set up (nothing is ever delivered: messages stay queued or captured locally).
process.env.ACCOUNT_EMAIL_SENDER_ADDRESS ||= "events@ci.example.test";
process.env.RESEND_API_KEY ||= "ci-placeholder-never-sent";

const prisma = new PrismaClient();
const P = "cmsg";
const clubA = `${P}_club_a`;
const clubB = `${P}_club_b`;
const accountId = `${P}_account`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function cleanup() {
  await prisma.messageOutbox.deleteMany({ where: { metadata: { path: ["organizationId"], string_starts_with: P } } });
  await prisma.auditLog.deleteMany({ where: { entityType: "ClubMessage", metadata: { path: ["organizationId"], string_starts_with: P } } });
  await prisma.clubMessage.deleteMany({ where: { organizationId: { startsWith: P } } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { startsWith: P } } });
  await prisma.clubOptionalFeature.deleteMany({ where: { organizationId: { startsWith: P } } });
  await prisma.emailUnsubscribeToken.deleteMany({ where: { normalizedEmail: { startsWith: `${P}-` } } });
  await prisma.emailAnnouncementOptOut.deleteMany({ where: { normalizedEmail: { startsWith: `${P}-` } } });
  await prisma.emailAddressSuppression.deleteMany({ where: { normalizedEmail: { startsWith: `${P}-` } } });
  await prisma.organization.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.attendeeAccount.deleteMany({ where: { id: accountId } });
}

async function main() {
  const { sendClubMessage, previewClubMessage } = await import("../modules/club-messages/repository");
  const { clubYearFor } = await import("../modules/club-rosters/domain");
  const now = new Date();
  const clubYear = clubYearFor(now);
  const capabilities = { editProfile: true };
  const actor = { accountId };
  const audience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] };
  const email = (name: string) => `${P}-${name}@example.test`;
  let counter = 0;
  const input = (overrides: Record<string, unknown> = {}) => ({ requestId: `${P}-request-${++counter}-abcdef`, audience, subject: "Meeting moved", body: "We meet at 6 pm.", ...overrides });

  await cleanup();
  await prisma.attendeeAccount.create({ data: { id: accountId, email: email("director"), displayName: "Synthetic Director" } });
  for (const [id, name] of [[clubA, "Synthetic Pathfinders A"], [clubB, "Synthetic Pathfinders B"]] as const) {
    await prisma.organization.create({ data: { id, type: "CLUB", name, normalizedName: name.toLowerCase() } });
    await prisma.clubOptionalFeature.create({ data: { organizationId: id, featureKey: "club-messages", enabledByAccountId: accountId } });
  }
  const parents = ["one", "two", "optout", "bounced"];
  for (const [index, name] of parents.entries()) {
    const member = await prisma.clubRosterMember.create({ data: { organizationId: clubA, clubYear, attendeeType: "YOUTH", classLevel: "RANGER", source: "DIRECTOR", status: "ACTIVE", role: `member ${index}` } });
    await prisma.clubRosterParent.create({ data: { rosterMemberId: member.id, position: 1, name: `Parent ${name}`, email: email(name) } });
  }
  const memberB = await prisma.clubRosterMember.create({ data: { organizationId: clubB, clubYear, attendeeType: "YOUTH", classLevel: "FRIEND", source: "DIRECTOR", status: "ACTIVE" } });
  await prisma.clubRosterParent.create({ data: { rosterMemberId: memberB.id, position: 1, name: "Parent b", email: email("b") } });
  await prisma.emailAnnouncementOptOut.create({ data: { normalizedEmail: email("optout"), scope: "ALL", scopeKey: "ALL", source: "TEST" } });
  await prisma.emailAddressSuppression.create({ data: { normalizedEmail: email("bounced"), reason: "BOUNCE", provider: "RESEND", suppressedAt: now } });

  // The preview counts people, leaves out the opted-out and suppressed addresses, and writes nothing.
  const preview = await previewClubMessage(clubA, { audience, subject: "Meeting moved", body: "We meet at 6 pm." }, capabilities, actor, now);
  assert(preview.recipientCount === 2 && preview.leftOutCount === 0 && !preview.alreadySentToday, "the preview counts 2 people (a left-out count under 3 is not shown)");
  assert((await prisma.clubMessage.count({ where: { organizationId: clubA } })) === 0, "a preview writes nothing");
  console.log("ok  the preview counts people and leaves out an opted-out and a suppressed address");

  // Five sends at once from one club: exactly one gets through, the rest are refused by the database's daily key.
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => sendClubMessage(clubA, input(), capabilities, actor, now)));
  const won = results.filter((result) => result.status === "fulfilled");
  const refused = results.filter((result) => result.status === "rejected" && (result.reason as { code?: string }).code === "DAILY_LIMIT");
  assert(won.length === 1 && refused.length === 4, `exactly one of five simultaneous sends went through (got ${won.length} sent, ${refused.length} refused)`);
  assert((await prisma.clubMessage.count({ where: { organizationId: clubA } })) === 1, "one message row for the club and day");
  const outbox = await prisma.messageOutbox.findMany({ where: { templateKey: "CLUB_MESSAGE", metadata: { path: ["organizationId"], equals: clubA } }, select: { recipientEmail: true, eventId: true, id: true } });
  assert(outbox.length === 2 && outbox.every((row) => row.eventId === null), "two ordinary outbox rows, with no event");
  assert(!outbox.some((row) => row.recipientEmail === email("optout") || row.recipientEmail === email("bounced")), "no row for the opted-out or suppressed address");
  assert((await prisma.clubMessageDelivery.count({ where: { outboxMessageId: { in: outbox.map((row) => row.id) } } })) === 2, "each row is linked to the message");
  console.log("ok  five sends at once: one goes through, four are refused, two outbox rows");

  // A repeat of the same request id is the same message; a different id the same day is refused.
  const first = (won[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof sendClubMessage>>>).value;
  const requestId = (await prisma.clubMessage.findFirstOrThrow({ where: { organizationId: clubA } })).requestId;
  const replay = await sendClubMessage(clubA, input({ requestId }), capabilities, actor, now);
  assert(replay.replayed && replay.messageId === first.messageId, "the same request id returns the first result");
  assert((await prisma.messageOutbox.count({ where: { templateKey: "CLUB_MESSAGE", metadata: { path: ["organizationId"], equals: clubA } } })) === 2, "and queues nothing more");
  const refusedAgain = await sendClubMessage(clubA, input(), capabilities, actor, now).catch((error: { code?: string }) => error.code);
  assert(refusedAgain === "DAILY_LIMIT", "a different request id the same day is refused");
  console.log("ok  a repeat of the same request id is the same message; another the same day is refused");

  // Another club is not limited by this one, and the next Central day opens a new message.
  const other = await sendClubMessage(clubB, input(), capabilities, actor, now);
  assert(!other.replayed && other.recipientCount === 1, "another club can send the same day");
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const next = await sendClubMessage(clubA, input(), capabilities, actor, tomorrow);
  assert(!next.replayed && next.recipientCount === 2, "the next day the club can send again");
  assert((await prisma.clubMessage.count({ where: { organizationId: clubA } })) === 2, "history keeps both");
  console.log("ok  another club and the next day are not limited");

  // The audit entry holds ids and counts only.
  const audits = await prisma.auditLog.findMany({ where: { action: "CLUB_MESSAGE_SENT", metadata: { path: ["organizationId"], equals: clubA } }, select: { metadata: true } });
  assert(audits.length === 2 && !JSON.stringify(audits).match(/Meeting moved|We meet|example\.test/), "the audit entries name ids and counts, never the text or an address");
  console.log("ok  the audit entries hold ids and counts only");

  // The unsubscribe link is not tied to an event: it opts the address out of all announcements, and the next message skips it.
  const { issueUnsubscribeToken, resolveUnsubscribeToken, recordAnnouncementOptOut } = await import("../modules/communications/email-preferences-repository");
  const clubToken = await issueUnsubscribeToken(prisma, { email: email("one"), eventId: "" });
  const resolved = await resolveUnsubscribeToken(clubToken);
  assert(resolved?.eventId === "" && resolved.email === email("one"), "a club token resolves to the address with no event");
  assert((await prisma.emailUnsubscribeToken.findFirstOrThrow({ where: { normalizedEmail: email("one") } })).eventId === null, "and is stored with no event");
  await recordAnnouncementOptOut({ email: resolved.email, eventId: "", scope: "ALL", source: "ONE_CLICK" });
  const afterOptOut = await previewClubMessage(clubA, { audience, subject: "Meeting moved", body: "We meet at 6 pm." }, capabilities, actor, tomorrow);
  assert(afterOptOut.recipientCount === 1, "an address that used the club link is left out of the next message");
  await prisma.emailUnsubscribeToken.deleteMany({ where: { normalizedEmail: email("one") } });
  console.log("ok  the club unsubscribe link opts the address out of all announcements");

  // A repeat of a request id with a different message is refused.
  const hashRequest = `${P}-hash-request-abcdef`;
  await sendClubMessage(clubB, input({ requestId: hashRequest }), capabilities, actor, new Date(tomorrow.getTime() + 24 * 60 * 60 * 1000));
  const conflict = await sendClubMessage(clubB, input({ requestId: hashRequest, body: "Something else." }), capabilities, actor, new Date(tomorrow.getTime() + 24 * 60 * 60 * 1000)).catch((error: { code?: string }) => error.code);
  assert(conflict === "REQUEST_CONFLICT", "the same request id with different words is refused");
  console.log("ok  a reused request id with a different message is refused");

  // Deleting an outbox row removes its link only, not the message.
  await prisma.messageOutbox.delete({ where: { id: outbox[0]!.id } });
  assert((await prisma.clubMessageDelivery.count({ where: { outboxMessageId: outbox[0]!.id } })) === 0 && (await prisma.clubMessage.count({ where: { organizationId: clubA } })) === 2, "a deleted outbox row takes only its link");

  await cleanup();
  console.log("club messages verified");
}

main()
  .catch(async (error) => {
    console.error(error);
    await cleanup().catch(() => undefined);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
