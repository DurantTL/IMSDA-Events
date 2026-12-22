/**
 * Proves the attendee event tools (#87) against a real PostgreSQL database:
 *
 * - two exhibitors and two events stay apart: a contact sees only their own exhibitor's leads;
 * - a person who is not a known adult is refused by both tools;
 * - a shared card can be seen and taken back after the module is turned off;
 * - anonymizing a person clears what was shared by them and by the records merged with them.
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
import { createExhibitor } from "../modules/exhibitor-leads/staff-repository";
import { saveProfile } from "../modules/networking/account-repository";
import { anonymizePerson } from "../modules/people/anonymization";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-exhibitor-leads-synthetic-key");

const prisma = new PrismaClient();
const P = `xl87_${randomUUID().slice(0, 8)}`;
const like = { startsWith: `${P}_` };
const staffId = `${P}_staff`;
const events = [`${P}_event1`, `${P}_event2`];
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
  const row = await prisma.attendeeAccount.create({ data: { id: `${P}_acct_${label}`, email: email(label), displayName: `${label} Sample`, firstName: label, lastName: "Sample" } });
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

async function cleanup() {
  await prisma.personAnonymization.deleteMany({ where: { personId: like } });
  await prisma.registrationAttendee.deleteMany({ where: { eventId: { in: events } } });
  await prisma.registration.deleteMany({ where: { eventId: { in: events } } });
  await prisma.event.deleteMany({ where: { id: { in: events } } });
  await prisma.personMerge.deleteMany({ where: { primaryPersonId: like } });
  await prisma.person.deleteMany({ where: { id: like } });
  await prisma.attendeeAccount.deleteMany({ where: { id: like } });
  await prisma.user.deleteMany({ where: { id: staffId } });
}

async function main() {
  await prisma.user.create({ data: { id: staffId, email: email("staff"), displayName: "Verification Staff", globalRole: "SYSTEM_ADMIN" } });
  for (const [index, id] of events.entries()) {
    await prisma.event.create({
      data: {
        id, slug: `${P.replace("_", "-")}-${index + 1}`, name: `Sample Event ${index + 1}`,
        startsAt: new Date("2030-06-01T15:00:00Z"), endsAt: new Date("2030-06-03T15:00:00Z"),
        modules: { create: [{ moduleKey: "exhibitor-leads" }, { moduleKey: "networking" }] },
      },
    });
  }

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

  console.log("Exhibitor leads and networking verification passed.");
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => {
    await cleanup().catch((error) => { console.error(error); process.exitCode = 1; });
    await prisma.$disconnect();
  });
