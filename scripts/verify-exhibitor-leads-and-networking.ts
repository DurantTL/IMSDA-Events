/**
 * Proves the attendee event tools (#87) against a real PostgreSQL database:
 *
 * - two exhibitors and two events stay apart: a contact sees only their own exhibitor's leads;
 * - a person who is not a known adult is refused by both tools;
 * - a shared card can be seen and taken back after the module is turned off;
 * - anonymizing a person clears what was shared by them and by the records merged with them, and nothing of a
 *   relative who shares their email;
 * - meetings can't overlap, even when two answers arrive at once;
 * - a report works after either person left or was blocked, and can be acted on with the module off;
 * - a staff removal covers every account of the person, and a block outlives its event;
 * - the sweep deletes cards at 90 days, profiles and meetings at 30 and reports at a year, keeps blocks and held
 *   reports, and can run again.
 *
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:exhibitor-leads-and-networking
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";
import { exportExhibitorLeads, listExhibitorLeads, listOwnShares, shareContactCard, updateFollowUp, withdrawShare } from "../modules/exhibitor-leads/account-repository";
import { createExhibitor, updateExhibitor } from "../modules/exhibitor-leads/staff-repository";
import { blockOrReport, hubNetworking, loadNetworking, requestMeeting, respondToMeeting, saveProfile, withdrawProfile } from "../modules/networking/account-repository";
import { actOnReport, createSpot, loadStaffNetworking } from "../modules/networking/staff-repository";
import { anonymizePerson } from "../modules/people/anonymization";
import { applyAttendeeToolRetention } from "../modules/attendee-event-retention/sweep";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-exhibitor-leads-synthetic-key");

const prisma = new PrismaClient();
const P = `xl87_${randomUUID().slice(0, 8)}`;
const like = { startsWith: `${P}_` };
const staffId = `${P}_staff`;
const events = [`${P}_event1`, `${P}_event2`];
/** An event made only to be deleted. */
const doomed = `${P}_event3`;
const email = (label: string) => `${P}-${label}@example.test`.toLowerCase();

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function refused(run: () => Promise<unknown>, code: string, message: string) {
  try {
    await run();
  } catch (error) {
    assert((error as { code?: string }).code === code, `${message} (got ${(error as { code?: string }).code ?? "no code"})`);
    return;
  }
  assert(false, message);
}

async function person(label: string) {
  return prisma.person.create({ data: { id: `${P}_${label}`, firstName: label, lastName: "Sample", normalizedEmail: email(label) } });
}

async function account(label: string) {
  const row = await prisma.attendeeAccount.create({ data: { id: `${P}_acct_${label}`, email: email(label), displayName: `${label} Sample`, firstName: label, lastName: "Sample", emailVerifiedAt: new Date() }, select: { id: true, email: true, displayName: true } });
  return { id: row.id, verifiedEmail: row.email, displayName: row.displayName };
}

async function register(eventId: string, personId: string, label: string, birthDate: string) {
  const registration = await prisma.registration.create({
    data: { eventId, accountHolderPersonId: personId, confirmationCode: `${P}-${label}-${eventId.slice(-1)}`, totalAmount: 0, status: "CONFIRMED" },
  });
  await prisma.registrationAttendee.create({
    data: { eventId, registrationId: registration.id, personId, attendeeType: "Attendee", profileSnapshot: {}, formResponses: { birth_date: birthDate } },
  });
}

const createEvent = (id: string, label: number) => prisma.event.create({
  data: {
    id, slug: `${P.replace("_", "-")}-${label}`, name: `Sample Event ${label}`,
    startsAt: new Date("2030-06-01T15:00:00Z"), endsAt: new Date("2030-06-03T15:00:00Z"),
    modules: { create: [{ moduleKey: "exhibitor-leads" }, { moduleKey: "networking" }] },
  },
});

/** An adult registered for the first event, with an account under the same name and email. */
async function adultAt(label: string, eventId = events[0]!) {
  const who = await person(label);
  await register(eventId, who.id, label.toLowerCase(), "1980-01-01");
  return { person: who, account: await account(label) };
}

const profileIdOf = async (accountId: string, eventId = events[0]!) => (await prisma.networkingProfile.findUniqueOrThrow({ where: { eventId_attendeeAccountId: { eventId, attendeeAccountId: accountId } }, select: { id: true } })).id;

/** Moves the first event's end back to show each keep time in turn. Runs last: it deletes what the checks above made. */
async function verifyRetention() {
  const eventId = events[0]!;
  const counts = () => Promise.all([
    prisma.exhibitorLead.count({ where: { eventId } }),
    prisma.networkingProfile.count({ where: { eventId } }),
    prisma.networkingMeeting.count({ where: { eventId } }),
    prisma.networkingReport.count({ where: { eventId } }),
    prisma.networkingBlock.count({ where: { blockerAccountId: like } }),
  ]);
  const endedDaysAgo = (days: number) => prisma.event.update({ where: { id: eventId }, data: { startsAt: new Date(Date.now() - (days + 2) * 86_400_000), endsAt: new Date(Date.now() - days * 86_400_000) } });
  await prisma.eventModule.deleteMany({ where: { eventId } });
  const [cards, profiles, meetings, reports, blocks] = await counts();
  assert(cards > 0 && profiles > 0 && meetings > 0 && reports > 0 && blocks > 0, "there is something of each kind to delete");

  // A wrong date doesn't take records that are themselves new.
  await endedDaysAgo(400);
  await applyAttendeeToolRetention();
  assert(String(await counts()) === String([cards, profiles, meetings, reports, blocks]), "new records stay whatever the event's date says");
  const old = new Date(Date.now() - 100 * 86_400_000);
  await prisma.exhibitorLead.updateMany({ where: { eventId }, data: { consentedAt: old } });
  await prisma.networkingMeeting.updateMany({ where: { eventId }, data: { createdAt: old } });
  await prisma.networkingProfile.updateMany({ where: { eventId }, data: { createdAt: old } });
  await prisma.networkingProfile.updateMany({ where: { eventId, removedAt: { not: null } }, data: { removedAt: old } });

  await endedDaysAgo(29);
  await applyAttendeeToolRetention();
  assert(String(await counts()) === String([cards, profiles, meetings, reports, blocks]), "nothing is deleted before its time");

  await endedDaysAgo(31);
  await applyAttendeeToolRetention(new Date(), 1);
  assert(String(await counts()) === String([cards, 0, 0, reports, blocks]), "profiles and meetings go at 30 days, in batches");

  await endedDaysAgo(91);
  await applyAttendeeToolRetention();
  assert(String(await counts()) === String([0, 0, 0, reports, blocks]), "cards go at 90 days");

  // A year after the event, a report made then stays, and so does one under a hold.
  await endedDaysAgo(400);
  await applyAttendeeToolRetention();
  assert((await counts())[3] === reports, "a report made this year stays");
  await prisma.networkingReport.updateMany({ where: { eventId }, data: { createdAt: new Date(Date.now() - 400 * 86_400_000) } });
  const hold = await prisma.healthSnapshotHold.create({ data: { scope: "EVENT", eventId, reason: "Synthetic hold for verification", placedByUserId: staffId } });
  await applyAttendeeToolRetention();
  assert((await counts())[3] === reports, "a held report stays");
  await prisma.healthSnapshotHold.delete({ where: { id: hold.id } });
  // A hold on the reporter as a person keeps their reports, although their account has no link to that person.
  const reporter = await prisma.networkingReport.findFirstOrThrow({ where: { eventId }, select: { reporterAccountId: true } });
  const row = await prisma.attendeeAccount.findUniqueOrThrow({ where: { id: reporter.reporterAccountId }, select: { email: true, personLink: { select: { personId: true } } } });
  const person = row.personLink
    ? await prisma.person.findUniqueOrThrow({ where: { id: row.personLink.personId }, select: { id: true, firstName: true, lastName: true, normalizedEmail: true } })
    : await prisma.person.findFirstOrThrow({ where: { normalizedEmail: row.email }, select: { id: true, firstName: true, lastName: true, normalizedEmail: true } });
  // Unlinked, with the person's email and name.
  await prisma.attendeeAccountPersonLink.deleteMany({ where: { accountId: reporter.reporterAccountId } });
  await prisma.attendeeAccount.update({ where: { id: reporter.reporterAccountId }, data: { email: person.normalizedEmail!, firstName: person.firstName, lastName: person.lastName } });
  const theirs = await prisma.networkingReport.count({ where: { eventId, reporterAccountId: reporter.reporterAccountId } });
  const personHold = await prisma.healthSnapshotHold.create({ data: { scope: "PERSON", personId: person.id, reason: "Synthetic hold for verification", placedByUserId: staffId } });
  await applyAttendeeToolRetention();
  assert(theirs > 0 && await prisma.networkingReport.count({ where: { eventId, reporterAccountId: reporter.reporterAccountId } }) === theirs, "a held unlinked reporter's reports stay");
  await prisma.healthSnapshotHold.delete({ where: { id: personHold.id } });
  await applyAttendeeToolRetention();
  assert(String(await counts()) === String([0, 0, 0, 0, blocks]), "reports go after a year and blocks stay");
  const again = await applyAttendeeToolRetention();
  assert(Object.values(again).every((count) => count === 0), "running again deletes nothing");
  const audits = await prisma.auditLog.findMany({ where: { action: "ATTENDEE_TOOL_RECORDS_EXPIRED" }, select: { metadata: true } });
  assert(audits.length > 0 && !JSON.stringify(audits).includes("@"), "deletions are audited as counts");
}

async function cleanup() {
  await prisma.personAnonymization.deleteMany({ where: { personId: like } });
  await prisma.registrationAttendee.deleteMany({ where: { eventId: { in: [...events, doomed] } } });
  await prisma.registration.deleteMany({ where: { eventId: { in: [...events, doomed] } } });
  await prisma.event.deleteMany({ where: { id: { in: [...events, doomed] } } });
  await prisma.personMerge.deleteMany({ where: { primaryPersonId: like } });
  await prisma.person.deleteMany({ where: { id: like } });
  await prisma.attendeeAccount.deleteMany({ where: { id: like } });
  await prisma.user.deleteMany({ where: { id: staffId } });
}

type Account = Awaited<ReturnType<typeof account>>;

async function verifyNetworking(avery: Account, averyPersonId: string, contactEmail: string) {
  const eventId = events[0]!;
  const join = (who: Account, name: string, at = eventId) => saveProfile(who, { eventId: at, displayName: name, confirm: true });
  const casey = await adultAt("Casey");
  const drew = await adultAt("Drew");
  await join(avery, "Avery");
  await join(casey.account, "Casey");
  await join(drew.account, "Drew");
  await createSpot(eventId, staffId, { name: "Sample Lobby" });
  const spot = await prisma.networkingSpot.findFirstOrThrow({ where: { eventId }, select: { id: true } });
  const ask = async (from: Account, to: Account, startsAt = "2030-06-02T10:00") => {
    await requestMeeting(from, { eventId, profileId: await profileIdOf(to.id), spotId: spot.id, startsAt, minutes: 30 });
    return (await prisma.networkingMeeting.findFirstOrThrow({ where: { eventId, requesterAccountId: from.id, inviteeAccountId: to.id }, select: { id: true } })).id;
  };

  // Two overlapping requests to one person, answered at once: one is accepted.
  const fromCasey = await ask(casey.account, avery);
  const fromDrew = await ask(drew.account, avery);
  const answers = await Promise.allSettled([fromCasey, fromDrew].map((meetingId) => respondToMeeting(avery, { eventId, meetingId, action: "accept" })));
  assert(answers.filter((answer) => answer.status === "fulfilled").length === 1, "exactly one of two overlapping meetings is accepted");
  assert((await loadStaffNetworking(eventId)).counts.accepted === 1, "the accepted count is one");

  // Casey blocks Avery and then leaves; Avery leaves too. Avery can still report, and gets the same answer.
  await blockOrReport(casey.account, { action: "block", eventId, profileId: await profileIdOf(avery.id) });
  const caseyProfile = await profileIdOf(casey.account.id);
  await withdrawProfile(casey.account, { eventId });
  await withdrawProfile(avery, { eventId });
  const blank = await prisma.networkingProfile.findUniqueOrThrow({ where: { id: caseyProfile } });
  assert(blank.withdrawnAt && blank.displayName === "" && blank.headline === "", "leaving deletes the profile text");
  await blockOrReport(avery, { action: "report", eventId, meetingId: fromCasey, reason: "Synthetic report after leaving" });
  await blockOrReport(avery, { action: "report", eventId, profileId: caseyProfile, reason: "Synthetic report from a stale list" });
  const report = await prisma.networkingReport.findFirstOrThrow({ where: { eventId, reason: "Synthetic report after leaving" } });
  assert(report.reportedName === "Casey" && report.reporterName === "Avery" && report.reportedPersonId === casey.person.id, "a report after leaving names both people");

  // With the module off, the report is still there and removal is recorded although Casey left.
  await prisma.eventModule.deleteMany({ where: { eventId, moduleKey: "networking" } });
  assert((await loadStaffNetworking(eventId)).reports.length === 2, "reports are readable with the module off");
  await actOnReport(eventId, report.id, staffId, { action: "remove" });
  await prisma.eventModule.create({ data: { eventId, moduleKey: "networking" } });
  await refused(() => join(casey.account, "Casey"), "NOT_ELIGIBLE", "a removed person joined again");

  // A second account of the same person is covered too.
  const second = await account("Second");
  await prisma.attendeeAccountPersonLink.create({ data: { accountId: second.id, personId: casey.person.id, provenance: "SELF_SERVICE_VERIFICATION", actorAttendeeAccountId: second.id, evidenceReference: "Synthetic" } });
  await refused(() => join(second, "Casey again"), "NOT_ELIGIBLE", "a removed person joined from another account");
  const slug = (await prisma.event.findUniqueOrThrow({ where: { id: eventId }, select: { slug: true } })).slug;
  assert(await hubNetworking(second, slug) === null, "the event page offers a removed person nothing");

  // A block outlives its event.
  await createEvent(doomed, 3);
  await register(doomed, averyPersonId, "avery", "1990-01-01");
  await register(doomed, drew.person.id, "drew", "1980-01-01");
  await join(avery, "Avery", doomed);
  await join(drew.account, "Drew", doomed);
  await blockOrReport(avery, { action: "block", eventId: doomed, profileId: await profileIdOf(drew.account.id, doomed) });
  await prisma.registrationAttendee.deleteMany({ where: { eventId: doomed } });
  await prisma.registration.deleteMany({ where: { eventId: doomed } });
  await prisma.event.delete({ where: { id: doomed } });
  const block = await prisma.networkingBlock.findFirst({ where: { blockerAccountId: avery.id, blockedAccountId: drew.account.id } });
  assert(block && block.eventId === null, "a block survives the event being deleted");
  await join(avery, "Avery");
  const view = await loadNetworking(avery, eventId);
  assert(view?.open && "people" in view && !view.people!.items.some((item) => item.displayName === "Drew"), "the blocked person stays hidden");

  // A share and a withdrawal, or a first share and a rename, arriving together leave a sound result.
  const booth = await createExhibitor(eventId, staffId, { name: "Sample Maps", contactEmails: [contactEmail] });
  const token = (await prisma.exhibitor.findUniqueOrThrow({ where: { id: booth.id }, select: { boothToken: true } })).boothToken;
  const [shared, renamed] = await Promise.allSettled([
    shareContactCard(avery, { token, confirm: true }),
    updateExhibitor(eventId, booth.id, staffId, { name: "Sample Atlases" }),
  ]);
  assert(shared.status === "fulfilled", "a share beside a rename is stored");
  assert(renamed.status === "fulfilled" || (renamed.reason as { code?: string }).code === "CONFLICT", "a rename beside a first share is applied first or refused");
  const lead = await prisma.exhibitorLead.findFirstOrThrow({ where: { exhibitorId: booth.id, attendeeAccountId: avery.id } });
  const together = await Promise.allSettled([shareContactCard(avery, { token, confirm: true, church: "Sample Church" }), withdrawShare(avery, { leadId: lead.id })]);
  assert(together.every((result) => result.status === "fulfilled"), "a share and a withdrawal take turns");
  const after = await prisma.exhibitorLead.findUniqueOrThrow({ where: { id: lead.id } });
  assert(after.withdrawnAt ? after.sharedName === null && after.sharedChurch === null : after.sharedChurch === "Sample Church", "the card is either fully withdrawn or fully shared");

  // A relative whose sign-in email is on the anonymized record, but who is linked to their own person, is left alone.
  const family = email("family");
  const parent = await prisma.person.create({ data: { id: `${P}_parent`, firstName: "Parent", lastName: "Sample", normalizedEmail: family } });
  const relative = await prisma.person.create({ data: { id: `${P}_relative`, firstName: "Relative", lastName: "Sample", normalizedEmail: email("relative") } });
  const relativeAccount = await account("family");
  await prisma.attendeeAccountPersonLink.create({ data: { accountId: relativeAccount.id, personId: relative.id, provenance: "SELF_SERVICE_VERIFICATION", actorAttendeeAccountId: relativeAccount.id, evidenceReference: "Synthetic" } });
  await register(eventId, relative.id, "relative", "1980-01-01");
  await join(relativeAccount, "Relative");
  await shareContactCard(relativeAccount, { token, confirm: true });
  await anonymizePerson({ personId: parent.id, approvedByUserId: staffId, approvalReference: "Synthetic request 87" });
  assert(await prisma.networkingProfile.count({ where: { attendeeAccountId: relativeAccount.id, displayName: "Relative" } }) === 1, "a relative's profile is untouched");
  assert(await prisma.exhibitorLead.count({ where: { attendeeAccountId: relativeAccount.id, withdrawnAt: null } }) === 1, "a relative's shared card is untouched");

  // Nothing opens once the event has ended.
  await prisma.event.update({ where: { id: eventId }, data: { startsAt: new Date("2020-06-01T15:00:00Z"), endsAt: new Date("2020-06-03T15:00:00Z") } });
  await refused(() => join(avery, "Avery"), "UNAVAILABLE", "a profile was saved after the event ended");
  assert(await hubNetworking(avery, slug) === null, "the event page closes after the event");
}

async function main() {
  await prisma.user.create({ data: { id: staffId, email: email("staff"), displayName: "Verification Staff", globalRole: "SYSTEM_ADMIN" } });
  for (const [index, id] of events.entries()) await createEvent(id, index + 1);

  const [adult, minor, merged] = [await person("Avery"), await person("Robin"), await person("Jordan")];
  const [adultAccount, minorAccount, mergedAccount] = [await account("Avery"), await account("Robin"), await account("Jordan")];
  const booksContact = await account("Booksellers");
  const seedsContact = await account("Seedkeepers");
  for (const eventId of events) await register(eventId, adult.id, "avery", "1990-01-01");
  await register(events[0]!, minor.id, "robin", "2020-01-01");

  // Jordan's account is linked to an older record that was merged into the one on the registration.
  const older = await prisma.person.create({ data: { id: `${P}_older`, firstName: "Jordan", lastName: "Sample", normalizedEmail: email("older") } });
  await prisma.personMerge.create({ data: { primaryPersonId: merged.id, secondaryPersonId: older.id, actorUserId: staffId, reason: "Synthetic", evidence: {}, priorState: {} } });
  await prisma.attendeeAccountPersonLink.create({ data: { accountId: mergedAccount.id, personId: older.id, provenance: "SELF_SERVICE_VERIFICATION", actorAttendeeAccountId: mergedAccount.id, evidenceReference: "Synthetic" } });
  await register(events[0]!, merged.id, "jordan", "1985-01-01");

  const books = await createExhibitor(events[0]!, staffId, { name: "Sample Books", contactEmails: [booksContact.verifiedEmail] });
  const seeds = await createExhibitor(events[1]!, staffId, { name: "Sample Seeds", contactEmails: [seedsContact.verifiedEmail] });
  const tokenOf = async (id: string) => (await prisma.exhibitor.findUniqueOrThrow({ where: { id }, select: { boothToken: true } })).boothToken;
  const [booksToken, seedsToken] = [await tokenOf(books.id), await tokenOf(seeds.id)];

  await shareContactCard(adultAccount, { token: booksToken, confirm: true, church: "Sample Church" });
  await shareContactCard(adultAccount, { token: seedsToken, confirm: true });
  await shareContactCard(mergedAccount, { token: booksToken, confirm: true });
  await refused(() => shareContactCard(minorAccount, { token: booksToken, confirm: true }), "NOT_ELIGIBLE", "a minor could share a card");
  await refused(() => saveProfile(minorAccount, { eventId: events[0]!, displayName: "Robin", confirm: true }), "NOT_ELIGIBLE", "a minor could join networking");
  await saveProfile(mergedAccount, { eventId: events[0]!, displayName: "Jordan", confirm: true });

  const booksLeads = await listExhibitorLeads(booksContact);
  const seedsLeads = await listExhibitorLeads(seedsContact);
  assert(booksLeads.length === 1 && booksLeads[0]!.name === "Sample Books" && booksLeads[0]!.leads.length === 2, "the first exhibitor sees its own two leads");
  assert(seedsLeads.length === 1 && seedsLeads[0]!.name === "Sample Seeds" && seedsLeads[0]!.leads.length === 1, "the second exhibitor sees its own one lead");
  await refused(() => updateFollowUp(seedsContact, { leadId: booksLeads[0]!.leads[0]!.leadId, status: "DONE", note: "" }), "NOT_FOUND", "a contact changed another exhibitor's lead");
  assert(!(await exportExhibitorLeads(seedsContact)).includes("Sample Church"), "a download holds only its own exhibitor's leads");

  await prisma.eventModule.deleteMany({ where: { eventId: events[1]!, moduleKey: "exhibitor-leads" } });
  assert((await listExhibitorLeads(seedsContact)).length === 0, "the exhibitor view closes with the module off");
  const share = (await listOwnShares(adultAccount)).find((row) => row.exhibitorName === "Sample Seeds");
  assert(share, "a share is still listed with the module off");
  await withdrawShare(adultAccount, { leadId: share.leadId });
  const withdrawn = await prisma.exhibitorLead.findUniqueOrThrow({ where: { id: share.leadId } });
  assert(withdrawn.withdrawnAt && withdrawn.sharedName === null && withdrawn.sharedEmail === null, "withdrawal clears the stored values");

  // Anonymizing the older record covers the whole merge.
  await anonymizePerson({ personId: older.id, approvedByUserId: staffId, approvalReference: "Synthetic request 87" });
  const theirs = await prisma.exhibitorLead.findMany({ where: { attendeeAccountId: mergedAccount.id } });
  assert(theirs.length === 1 && theirs.every((lead) => lead.withdrawnAt && lead.sharedName === null && lead.sharedEmail === null), "anonymization clears the merged person's shares");
  assert(await prisma.networkingProfile.count({ where: { attendeeAccountId: mergedAccount.id } }) === 0, "anonymization removes the merged person's networking profile");
  assert(await prisma.exhibitorLead.count({ where: { attendeeAccountId: adultAccount.id, withdrawnAt: null } }) === 1, "another person's share is untouched");

  await verifyNetworking(adultAccount, adult.id, booksContact.verifiedEmail);

  await verifyRetention();

  console.log("Exhibitor leads and networking verification passed.");
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    await cleanup().catch((error) => { console.error(error); process.exitCode = 1; });
    await prisma.$disconnect();
  });
