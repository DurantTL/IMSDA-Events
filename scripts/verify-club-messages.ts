/**
 * Proves the club message daily limit (#1691) against a real PostgreSQL database, with the real send path: several
 * sends at the same moment from one club let exactly one through; a repeat of the same request id returns the first
 * result and queues nothing more; another club is not limited by this one; an opted-out and a suppressed address are
 * left out; a parent who stops one club's messages is left out of that club only, and that choice is separate from stopping its calendar reminders (#2088); the queued rows are ordinary outbox rows with no event; and a deleted outbox row takes its link with it.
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
const clubC = `${P}_club_c`;
const accountId = `${P}_account`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function cleanup() {
  const calendarOutbox = await prisma.messageOutbox.findMany({ where: { templateKey: "CLUB_CALENDAR_REMINDER", metadata: { path: ["organizationId"], string_starts_with: P } }, select: { id: true } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ action: { in: ["CLUB_CALENDAR_REMINDER_SENT", "CLUB_CALENDAR_FAMILY_REMINDER_SENT"] }, metadata: { path: ["organizationId"], string_starts_with: P } }, { entityType: "MessageOutbox", entityId: { in: calendarOutbox.map((row) => row.id) } }] } });
  await prisma.clubDirectorGrant.deleteMany({ where: { organizationId: { startsWith: P } } });
  await prisma.messageOutbox.deleteMany({ where: { metadata: { path: ["organizationId"], string_starts_with: P } } });
  await prisma.auditLog.deleteMany({ where: { entityType: "ClubMessage", metadata: { path: ["organizationId"], string_starts_with: P } } });
  await prisma.clubMessage.deleteMany({ where: { organizationId: { startsWith: P } } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { startsWith: P } } });
  await prisma.person.deleteMany({ where: { id: { startsWith: `${P}_person_` } } });
  await prisma.clubOptionalFeature.deleteMany({ where: { organizationId: { startsWith: P } } });
  await prisma.emailUnsubscribeToken.deleteMany({ where: { normalizedEmail: { startsWith: `${P}-` } } });
  await prisma.emailAnnouncementOptOut.deleteMany({ where: { normalizedEmail: { startsWith: `${P}-` } } });
  await prisma.emailAddressSuppression.deleteMany({ where: { normalizedEmail: { startsWith: `${P}-` } } });
  await prisma.organization.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.attendeeAccount.deleteMany({ where: { id: { in: [accountId, `${P}_acct_cal1`, `${P}_acct_cal2`, `${P}_acct_cal3`, `${P}_acct_cal4`, `${P}_acct_cal5`, `${P}_acct_cal6`] } } });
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

  // A club message's unsubscribe link names its club (#2085): stopping it opts the address out of that club only.
  const { issueUnsubscribeToken, resolveUnsubscribeToken, recordAnnouncementOptOut, removeAnnouncementOptOuts, loadAnnouncementOptOuts } = await import("../modules/communications/email-preferences-repository");
  const { announcementOptOutFor } = await import("../modules/communications/email-preferences");
  const clubToken = await issueUnsubscribeToken(prisma, { email: email("one"), eventId: "", organizationId: clubA });
  const resolved = await resolveUnsubscribeToken(clubToken);
  assert(resolved?.eventId === "" && resolved.organizationId === clubA && resolved.email === email("one"), "a club token resolves to the address and its club, with no event");
  const storedToken = await prisma.emailUnsubscribeToken.findFirstOrThrow({ where: { normalizedEmail: email("one") } });
  assert(storedToken.eventId === null && storedToken.organizationId === clubA, "and is stored with its club and no event");
  // The same address is also a parent in club B, so the one-club opt-out can be told apart from an opt-out of everything.
  const memberB2 = await prisma.clubRosterMember.create({ data: { organizationId: clubB, clubYear, attendeeType: "YOUTH", classLevel: "FRIEND", source: "DIRECTOR", status: "ACTIVE" } });
  await prisma.clubRosterParent.create({ data: { rosterMemberId: memberB2.id, position: 1, name: "Parent one in B", email: email("one") } });
  const previewB = () => previewClubMessage(clubB, { audience, subject: "Meeting moved", body: "We meet at 6 pm." }, capabilities, actor, tomorrow);
  assert((await previewB()).recipientCount === 2, "before the opt-out, club B reaches its own parent and the shared address");
  await recordAnnouncementOptOut({ email: resolved.email, eventId: "", organizationId: resolved.organizationId, scope: "CLUB", source: "ONE_CLICK" });
  const stored = await prisma.emailAnnouncementOptOut.findFirstOrThrow({ where: { normalizedEmail: email("one") } });
  assert(stored.scope === "CLUB" && stored.organizationId === clubA && stored.scopeKey === `club:${clubA}`, "the opt-out is stored for that club only");
  const afterOptOut = await previewClubMessage(clubA, { audience, subject: "Meeting moved", body: "We meet at 6 pm." }, capabilities, actor, tomorrow);
  assert(afterOptOut.recipientCount === 1, "an address that stopped this club's messages is left out of the club's next message");
  assert((await previewB()).recipientCount === 2, "another club still reaches the address");
  const eventRows = await loadAnnouncementOptOuts(prisma, [email("one")], "some-event");
  assert(eventRows.length === 0 && announcementOptOutFor(eventRows, email("one"), "some-event") === null, "event announcements never see the club opt-out");
  const clubRows = await loadAnnouncementOptOuts(prisma, [email("one")], "", clubB);
  assert(announcementOptOutFor(clubRows, email("one"), "", clubB) === null, "a lookup for another club does not match it");
  console.log("ok  the club unsubscribe link opts the address out of that club only");

  // Resubscribing from the same page removes that club's opt-out (and an opt-out of all, when that is what was recorded).
  await removeAnnouncementOptOuts({ email: resolved.email, eventId: "", organizationId: resolved.organizationId });
  assert((await prisma.emailAnnouncementOptOut.count({ where: { normalizedEmail: email("one") } })) === 0, "resubscribing removes the club opt-out");
  assert((await previewClubMessage(clubA, { audience, subject: "Meeting moved", body: "We meet at 6 pm." }, capabilities, actor, tomorrow)).recipientCount === 2, "and the club reaches the address again");
  await recordAnnouncementOptOut({ email: email("one"), eventId: "", scope: "ALL", source: "UNSUBSCRIBE_PAGE" });
  assert((await previewB()).recipientCount === 1, "an opt-out of all announcements stops every club");
  await removeAnnouncementOptOuts({ email: email("one"), eventId: "", organizationId: clubA });
  assert((await prisma.emailAnnouncementOptOut.count({ where: { normalizedEmail: email("one") } })) === 0, "and resubscribing from the club page removes it too");
  console.log("ok  resubscribing removes the club's opt-out and an opt-out of all");

  // A link sent before club opt-outs existed names no club: it still stops everything, as it did.
  const legacyToken = await issueUnsubscribeToken(prisma, { email: email("two"), eventId: "" });
  const legacy = await resolveUnsubscribeToken(legacyToken);
  assert(legacy?.eventId === "" && legacy.organizationId === undefined, "an older club link resolves with no club");
  assert(legacyToken !== (await issueUnsubscribeToken(prisma, { email: email("two"), eventId: "", organizationId: clubA })), "and is a different token from the club one");
  await recordAnnouncementOptOut({ email: legacy.email, eventId: "", scope: "ALL", source: "ONE_CLICK" });
  assert((await previewClubMessage(clubA, { audience, subject: "Meeting moved", body: "We meet at 6 pm." }, capabilities, actor, tomorrow)).recipientCount === 1, "an older link still opts the address out of everything");
  await prisma.emailAnnouncementOptOut.deleteMany({ where: { normalizedEmail: email("two") } });
  await prisma.emailUnsubscribeToken.deleteMany({ where: { normalizedEmail: { in: [email("one"), email("two")] } } });
  console.log("ok  links sent before the change keep working as they did");

  // A calendar reminder's link (#2088) is its own token and its own choice: stopping a club's calendar reminders leaves
  // its messages, and stopping its messages leaves its calendar reminders.
  const { loadClubCalendarOptOuts } = await import("../modules/communications/email-preferences-repository");
  const calendarToken = await issueUnsubscribeToken(prisma, { email: email("one"), eventId: "", organizationId: clubA, calendar: true });
  const messageToken = await issueUnsubscribeToken(prisma, { email: email("one"), eventId: "", organizationId: clubA });
  assert(calendarToken !== messageToken, "a calendar link is a different token from the club's message link");
  const calendarSubject = await resolveUnsubscribeToken(calendarToken);
  assert(calendarSubject?.organizationId === clubA && calendarSubject.calendar === true, "a calendar token resolves with its club and the calendar flag");
  assert((await resolveUnsubscribeToken(messageToken))?.calendar === undefined, "and a message token does not");
  await recordAnnouncementOptOut({ email: email("one"), eventId: "", organizationId: clubA, scope: "CLUB_CALENDAR", source: "ONE_CLICK" });
  const storedCalendar = await prisma.emailAnnouncementOptOut.findFirstOrThrow({ where: { normalizedEmail: email("one") } });
  assert(storedCalendar.scope === "CLUB_CALENDAR" && storedCalendar.organizationId === clubA && storedCalendar.scopeKey === `club-calendar:${clubA}`, "the calendar opt-out is stored for that club only");
  assert((await previewClubMessage(clubA, { audience, subject: "Meeting moved", body: "We meet at 6 pm." }, capabilities, actor, tomorrow)).recipientCount === 2, "stopping the club's calendar reminders does not stop its messages");
  const calendarRows = await loadClubCalendarOptOuts(prisma, [email("one")], [clubA, clubB]);
  assert(announcementOptOutFor(calendarRows, email("one"), "", clubA, true) === "CLUB_CALENDAR", "the reminder sweep sees the club's calendar opt-out");
  assert(announcementOptOutFor(calendarRows, email("one"), "", clubB, true) === null, "and another club's reminders are not stopped");
  assert(announcementOptOutFor(await loadAnnouncementOptOuts(prisma, [email("one")], "", clubA), email("one"), "", clubA) === null, "a club message lookup never sees the calendar opt-out");
  await removeAnnouncementOptOuts({ email: email("one"), eventId: "", organizationId: clubA, calendar: true });
  assert((await prisma.emailAnnouncementOptOut.count({ where: { normalizedEmail: email("one") } })) === 0, "undoing removes the calendar opt-out");
  await recordAnnouncementOptOut({ email: email("one"), eventId: "", organizationId: clubA, scope: "CLUB", source: "ONE_CLICK" });
  assert(announcementOptOutFor(await loadClubCalendarOptOuts(prisma, [email("one")], [clubA]), email("one"), "", clubA, true) === null, "stopping the club's messages does not stop its calendar reminders");
  await removeAnnouncementOptOuts({ email: email("one"), eventId: "", organizationId: clubA, calendar: true });
  assert((await prisma.emailAnnouncementOptOut.count({ where: { normalizedEmail: email("one"), scope: "CLUB" } })) === 1, "and undoing the calendar choice leaves the message choice");
  await prisma.emailAnnouncementOptOut.deleteMany({ where: { normalizedEmail: email("one") } });
  await prisma.emailUnsubscribeToken.deleteMany({ where: { normalizedEmail: email("one") } });
  console.log("ok  a club's calendar reminders and its messages are separate unsubscribe choices");

  // At delivery, a row queued before the opt-out is still skipped, with the club's reason; another address is sent.
  const { processAccountEmailQueue } = await import("../modules/communications/email-delivery");
  const rowTwo = outbox.find((row) => row.recipientEmail === email("two"));
  const rowOne = outbox.find((row) => row.recipientEmail === email("one"));
  assert(rowTwo && rowOne, "the first message queued rows for both parents");
  await recordAnnouncementOptOut({ email: email("two"), eventId: "", organizationId: clubA, scope: "CLUB", source: "ONE_CLICK" });
  // The send right after queuing went to the fictitious provider and may have failed or be waiting for a retry,
  // depending on the environment: put both rows back in the queue so this run decides them.
  await prisma.messageOutbox.updateMany({
    where: { id: { in: [rowTwo.id, rowOne.id] } },
    data: { status: "PENDING", availableAt: new Date(), attemptCount: 0, lastError: null, lockedAt: null, lockToken: null, sentAt: null },
  });
  const sentTo: string[] = [];
  const stubSend = async (input: { toEmail: string }) => {
    sentTo.push(input.toEmail);
    return { provider: "RESEND" as const, providerMessageId: `${P}-provider-${sentTo.length}-${Date.now()}` };
  };
  await processAccountEmailQueue({
    messageIds: [rowTwo.id, rowOne.id],
    dependencies: {
      sendEmail: stubSend as never,
      configuration: { apiKey: "synthetic-key-not-a-secret", apiUrl: "https://email.invalid" },
      preflight: async () => undefined,
      prepareBodyText: async (input: { bodyText: string; bodyHtml?: string | null }) => ({ bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null, revokeOnDefinitiveFailure: async () => undefined }),
    },
  });
  const suppressedRow = await prisma.messageOutbox.findUniqueOrThrow({ where: { id: rowTwo.id }, select: { status: true, lastError: true } });
  assert(suppressedRow.status === "SUPPRESSED" && /opted out of this club's messages/i.test(suppressedRow.lastError ?? ""), `delivery skips a club opt-out with the club reason (got ${suppressedRow.status}: ${suppressedRow.lastError})`);
  assert(!sentTo.includes(email("two")) && sentTo.includes(email("one")), "only the address that did not opt out is sent");
  const skipAudit = await prisma.auditLog.findFirst({ where: { action: "CLUB_MESSAGE_SKIPPED_OPTED_OUT", entityId: rowTwo.id }, select: { summary: true, metadata: true } });
  assert(skipAudit && /this club's messages/.test(skipAudit.summary) && !JSON.stringify(skipAudit).includes("example.test"), "the skip is audited with the club scope and no address");
  await prisma.emailAnnouncementOptOut.deleteMany({ where: { normalizedEmail: email("two") } });
  await prisma.auditLog.deleteMany({ where: { action: "CLUB_MESSAGE_SKIPPED_OPTED_OUT", entityId: rowTwo.id } });
  console.log("ok  delivery skips an address that opted out of the club after the message was queued");

  // The calendar reminder sweep and delivery (#2088), against the real database. Two directors of a club with reminders
  // on; one stopped that club's calendar reminders.
  const { sendDueClubCalendarReminders } = await import("../modules/club-calendar/reminders");
  const { conferenceToday, CLUB_CALENDAR_FEATURE_KEY } = await import("../modules/club-calendar/domain");
  const sweepNow = new Date(); // 20:00 UTC is after the 8 a.m. start in Central time
  sweepNow.setUTCHours(20, 0, 0, 0);
  const todayCentral = conferenceToday(sweepNow);
  const itemDate = new Date(Date.parse(`${todayCentral}T12:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await prisma.organization.create({ data: { id: clubC, type: "CLUB", name: "Synthetic Pathfinders C", normalizedName: "synthetic pathfinders c" } });
  await prisma.clubOptionalFeature.create({ data: { organizationId: clubC, featureKey: CLUB_CALENDAR_FEATURE_KEY, enabledByAccountId: accountId } });
  await prisma.clubCalendarReminderSetting.create({ data: { organizationId: clubC, enabled: true, daysBefore: 2 } });
  await prisma.clubCalendarItem.create({ data: { organizationId: clubC, kind: "MEETING", title: "Synthetic meeting", date: itemDate } });
  for (const [id, name] of [[`${P}_acct_cal1`, "cal1"], [`${P}_acct_cal2`, "cal2"], [`${P}_acct_cal3`, "cal3"]] as const) {
    await prisma.attendeeAccount.create({ data: { id, email: email(name), displayName: `Synthetic ${name}`, status: "ACTIVE" } });
    await prisma.clubDirectorGrant.create({ data: { organizationId: clubC, attendeeAccountId: id, role: "DIRECTOR", effectiveFrom: new Date(Date.now() - 24 * 60 * 60 * 1000), reason: "Synthetic grant" } });
  }
  // cal1 stopped this club's calendar reminders; cal2 stopped only its messages; cal3 stopped another club's calendar reminders.
  await recordAnnouncementOptOut({ email: email("cal1"), eventId: "", organizationId: clubC, scope: "CLUB_CALENDAR", source: "ONE_CLICK" });
  await recordAnnouncementOptOut({ email: email("cal2"), eventId: "", organizationId: clubC, scope: "CLUB", source: "ONE_CLICK" });
  await recordAnnouncementOptOut({ email: email("cal3"), eventId: "", organizationId: clubA, scope: "CLUB_CALENDAR", source: "ONE_CLICK" });
  const sweep = await sendDueClubCalendarReminders({ now: sweepNow });
  assert(sweep.status === "RAN" && sweep.reminded >= 1, `the sweep reminded the club's item (got ${JSON.stringify(sweep)})`);
  const clubCRows = () => prisma.messageOutbox.findMany({ where: { templateKey: "CLUB_CALENDAR_REMINDER", metadata: { path: ["organizationId"], equals: clubC } }, select: { id: true, recipientEmail: true, status: true, lastError: true } });
  const queued = await clubCRows();
  assert(!queued.some((row) => row.recipientEmail === email("cal1")), "the sweep queues nothing for the address that stopped the club's calendar reminders");
  assert(queued.some((row) => row.recipientEmail === email("cal2")) && queued.some((row) => row.recipientEmail === email("cal3")), "and still queues for one who stopped only the club's messages, or another club's reminders");
  console.log("ok  the sweep skips an address that stopped the club's calendar reminders");

  // Registrars and reporters (#1999): off by default, then on with the switch. One of each, plus a registrar who is also
  // a director (listed once) and a registrar who stopped this club's calendar reminders.
  const staffSpecs = [["cal4", "REGISTRAR"], ["cal5", "REPORTER"], ["cal6", "REGISTRAR"]] as const;
  for (const [name, role] of staffSpecs) {
    await prisma.attendeeAccount.create({ data: { id: `${P}_acct_${name}`, email: email(name), displayName: `Synthetic ${name}`, status: "ACTIVE" } });
    await prisma.clubDirectorGrant.create({ data: { organizationId: clubC, attendeeAccountId: `${P}_acct_${name}`, role, effectiveFrom: new Date(Date.now() - 24 * 60 * 60 * 1000), reason: "Synthetic grant" } });
  }
  await prisma.clubDirectorGrant.create({ data: { organizationId: clubC, attendeeAccountId: `${P}_acct_cal3`, role: "REGISTRAR", effectiveFrom: new Date(Date.now() - 24 * 60 * 60 * 1000), reason: "Synthetic grant" } });
  await recordAnnouncementOptOut({ email: email("cal6"), eventId: "", organizationId: clubC, scope: "CLUB_CALENDAR", source: "ONE_CLICK" });
  const staffRowsBefore = await clubCRows();
  assert(!staffRowsBefore.some((row) => row.recipientEmail === email("cal4") || row.recipientEmail === email("cal5")), "registrars and reporters are not reminded while the switch is off");
  const staffSetting = await prisma.clubCalendarReminderSetting.findUnique({ where: { organizationId: clubC }, select: { includeRegistrarsAndReporters: true } });
  assert(staffSetting?.includeRegistrarsAndReporters === false, "the switch defaults to off");
  // A second item on the next day, so the first item's claim does not hide it.
  const itemDate2 = new Date(Date.parse(`${itemDate}T12:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const secondItem = await prisma.clubCalendarItem.create({ data: { organizationId: clubC, kind: "MEETING", title: "Synthetic second meeting", date: itemDate2 }, select: { id: true } });
  await prisma.clubCalendarReminderSetting.update({ where: { organizationId: clubC }, data: { includeRegistrarsAndReporters: true } });
  await sendDueClubCalendarReminders({ now: sweepNow });
  const staffQueued = (await clubCRows()).filter((row) => row.id && !staffRowsBefore.some((old) => old.id === row.id));
  const staffTo = staffQueued.map((row) => row.recipientEmail);
  assert(staffTo.includes(email("cal4")) && staffTo.includes(email("cal5")), "registrars and reporters are reminded once the switch is on");
  assert(!staffTo.includes(email("cal6")), "a registrar who stopped the club's calendar reminders is skipped");
  assert(staffTo.filter((to) => to === email("cal3")).length === 1, "a director who is also a registrar is reminded once");
  const staffRow = staffQueued.find((row) => row.recipientEmail === email("cal4"))!;
  await prisma.clubCalendarReminderSetting.update({ where: { organizationId: clubC }, data: { includeRegistrarsAndReporters: false } });
  await prisma.messageOutbox.updateMany({ where: { id: staffRow.id }, data: { status: "PENDING", availableAt: new Date(), attemptCount: 0, lastError: null, lockedAt: null, lockToken: null, sentAt: null } });
  sentTo.length = 0;
  await processAccountEmailQueue({
    messageIds: [staffRow.id],
    dependencies: {
      sendEmail: stubSend as never,
      configuration: { apiKey: "synthetic-key-not-a-secret", apiUrl: "https://email.invalid" },
      preflight: async () => undefined,
      prepareBodyText: async (input: { bodyText: string; bodyHtml?: string | null }) => ({ bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null, revokeOnDefinitiveFailure: async () => undefined }),
    },
  });
  const staffAfter = await prisma.messageOutbox.findUnique({ where: { id: staffRow.id }, select: { status: true, lastError: true } });
  assert(staffAfter?.status === "CANCELLED" && /registrars and reporters were turned off/i.test(staffAfter.lastError ?? ""), `delivery skips a registrar when the switch was turned off (got ${staffAfter?.status}: ${staffAfter?.lastError})`);
  assert(!sentTo.includes(email("cal4")), "and nothing is sent to the registrar");
  // Take the second item's rows out again so the checks below see only the first item's.
  await prisma.auditLog.deleteMany({ where: { entityType: "MessageOutbox", entityId: { in: staffQueued.map((row) => row.id) } } });
  await prisma.messageOutbox.deleteMany({ where: { id: { in: staffQueued.map((row) => row.id) } } });
  await prisma.clubCalendarItem.delete({ where: { id: secondItem.id } });
  console.log("ok  registrar and reporter reminders follow the switch at the sweep and at delivery");

  // Family reminders (#1999): off by default, never retroactive, parents only, and nobody twice. Club C's roster has a parent who
  // is a plain parent, one who is also a director (already reminded as one), one who stopped the club's calendar reminders and
  // one whose child's person record was anonymized.
  const familyRows = () => prisma.messageOutbox.findMany({ where: { templateKey: "CLUB_CALENDAR_REMINDER", metadata: { path: ["organizationId"], equals: clubC }, AND: [{ metadata: { path: ["familyRecipient"], equals: true } }] }, select: { recipientEmail: true } });
  const rosterSpecs = [["famplain", false], ["famdirector", false], ["famoptout", false], ["famanon", true]] as const;
  for (const [name, anonymized] of rosterSpecs) {
    const personId = `${P}_person_${name}`;
    await prisma.person.create({ data: { id: personId, firstName: "Synthetic", lastName: name, ...(anonymized ? { anonymizedAt: new Date() } : {}) } });
    const child = await prisma.clubRosterMember.create({ data: { organizationId: clubC, clubYear, personId, attendeeType: "YOUTH", classLevel: "RANGER", source: "DIRECTOR", status: "ACTIVE" } });
    await prisma.clubRosterParent.create({ data: { rosterMemberId: child.id, position: 1, name: `Parent ${name}`, email: name === "famdirector" ? email("cal3") : email(name) } });
  }
  await recordAnnouncementOptOut({ email: email("famoptout"), eventId: "", organizationId: clubC, scope: "CLUB_CALENDAR", source: "ONE_CLICK" });
  await sendDueClubCalendarReminders({ now: sweepNow });
  assert((await familyRows()).length === 0, "families are not reminded while the family switch is off");
  // Switched on now: the item's reminder time (two days before, 8 a.m.) has passed, so nothing is sent for it.
  await prisma.clubCalendarReminderSetting.update({ where: { organizationId: clubC }, data: { includeFamilies: true, familiesActiveSince: new Date() } });
  await sendDueClubCalendarReminders({ now: sweepNow });
  assert((await familyRows()).length === 0, "switching family reminders on sends nothing for an item that was already due");
  await prisma.clubCalendarReminderSetting.update({ where: { organizationId: clubC }, data: { familiesActiveSince: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) } });
  const familySweep = await sendDueClubCalendarReminders({ now: sweepNow });
  const familyTo = (await familyRows()).map((row) => row.recipientEmail);
  assert(familyTo.length === 1 && familyTo[0] === email("famplain"), `only the plain parent is reminded: not the director who already had one, the opted-out parent or the anonymized person's parent (got ${familyTo.join(", ")}; ${JSON.stringify(familySweep)})`);
  await sendDueClubCalendarReminders({ now: sweepNow });
  assert((await familyRows()).length === 1, "a second run queues nothing more");
  await prisma.messageOutbox.deleteMany({ where: { templateKey: "CLUB_CALENDAR_REMINDER", metadata: { path: ["familyRecipient"], equals: true } } });
  await prisma.auditLog.deleteMany({ where: { action: "CLUB_CALENDAR_FAMILY_REMINDER_SENT", metadata: { path: ["organizationId"], equals: clubC } } });
  await prisma.clubCalendarReminderSetting.update({ where: { organizationId: clubC }, data: { includeFamilies: false, familiesActiveSince: null } });
  console.log("ok  family reminders are off by default, not retroactive, parents only, and nobody gets two");

  // Delivery re-checks: cal2 now stops the club's calendar reminders after its row was queued.
  await recordAnnouncementOptOut({ email: email("cal2"), eventId: "", organizationId: clubC, scope: "CLUB_CALENDAR", source: "ONE_CLICK" });
  const calendarIds = queued.map((row) => row.id);
  await prisma.messageOutbox.updateMany({
    where: { id: { in: calendarIds } },
    data: { status: "PENDING", availableAt: new Date(), attemptCount: 0, lastError: null, lockedAt: null, lockToken: null, sentAt: null },
  });
  sentTo.length = 0;
  await processAccountEmailQueue({
    messageIds: calendarIds,
    dependencies: {
      sendEmail: stubSend as never,
      configuration: { apiKey: "synthetic-key-not-a-secret", apiUrl: "https://email.invalid" },
      preflight: async () => undefined,
      prepareBodyText: async (input: { bodyText: string; bodyHtml?: string | null }) => ({ bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null, revokeOnDefinitiveFailure: async () => undefined }),
    },
  });
  const afterDelivery = await clubCRows();
  const optedOutRow = afterDelivery.find((row) => row.recipientEmail === email("cal2"));
  assert(optedOutRow?.status === "SUPPRESSED" && /opted out of this club's calendar reminders.*club calendar reminder was not sent/i.test(optedOutRow.lastError ?? ""), `delivery skips the calendar opt-out with its reason (got ${optedOutRow?.status}: ${optedOutRow?.lastError})`);
  assert(!sentTo.includes(email("cal2")) && sentTo.includes(email("cal3")), "and the address that did not stop them is sent");
  console.log("ok  delivery skips a calendar reminder for an address that stopped the club's calendar reminders");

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
