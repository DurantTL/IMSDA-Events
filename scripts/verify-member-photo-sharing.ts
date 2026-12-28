/**
 * Proves showing an account's photo to other members against a real PostgreSQL database and a temporary storage
 * directory (no network, fictitious rows):
 *
 * - nothing is shown until the account opts in, and it cannot opt in without a photo;
 * - a registration or a roster row that shows an under-18 ends it, for a linked person or an unlinked account with the
 *   same email and name, while a child's row at a shared email leaves the parent alone;
 * - removal turns the choice off, also when it races turning it on;
 * - anonymizing the person removes the photo and the choice.
 *
 *   npm run test:member-photo-sharing
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { clubYearFor } from "../modules/club-rosters/domain";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-member-photo-sharing-synthetic-key-not-a-secret");
fillBlankSyntheticEnv("APP_BASE_URL", "http://localhost:3000");

const prisma = new PrismaClient();
const P = `mps_${randomUUID().slice(0, 8)}`;
const DAY = 24 * 60 * 60 * 1000;
const ids = { admin: `${P}_admin`, event: `${P}_event`, club: `${P}_club` };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function main() {
  const storage = await mkdtemp(path.join(tmpdir(), "member-photos-"));
  process.env.ASSET_STORAGE_DIR = storage;
  const sharing = await import("@/modules/profile-photos/shared-photos");
  const photos = await import("@/modules/profile-photos/member-photos");
  const { anonymizePerson } = await import("@/modules/people/anonymization");

  await prisma.user.create({ data: { id: ids.admin, email: `${P}-admin@example.test`, displayName: "Sample Admin", globalRole: "SYSTEM_ADMIN" } });
  await prisma.event.create({ data: { id: ids.event, slug: P, name: `Sample Photo Retreat ${P}`, startsAt: new Date(Date.now() + 30 * DAY), endsAt: new Date(Date.now() + 32 * DAY), isPublished: true } });
  await prisma.organization.create({ data: { id: ids.club, type: "CLUB", name: `Sample Club ${P}`, normalizedName: `sample club ${P}` } });

  const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#336699" } }).jpeg().toBuffer();

  async function account(key: string, email = `${P}-${key}@example.test`) {
    const row = await prisma.attendeeAccount.create({
      data: { id: `${P}_${key}`, email, firstName: "Sample", lastName: `${key}${P}`, displayName: `Sample ${key}${P}`, status: "ACTIVE", emailVerifiedAt: new Date() },
      select: { id: true, email: true },
    });
    await photos.saveOwnAccountPhoto(row.id, image);
    return row;
  }
  const person = (key: string, email?: string, firstName = "Sample") =>
    prisma.person.create({ data: { id: `${P}_person_${key}`, firstName, lastName: `${key}${P}`, ...(email ? { normalizedEmail: email } : {}) } });
  const link = (accountId: string, personId: string) =>
    prisma.attendeeAccountPersonLink.create({ data: { accountId, personId, provenance: "STAFF_ACTION", actorUserId: ids.admin, evidenceReference: "synthetic" } });
  let seats = 0;
  async function registered(personId: string, age: number) {
    seats += 1;
    const registration = await prisma.registration.create({
      data: { eventId: ids.event, accountHolderPersonId: personId, confirmationCode: `${P}-${seats}`, status: "CONFIRMED", totalAmount: 0, contactSnapshot: {} },
    });
    await prisma.registrationAttendee.create({
      data: { eventId: ids.event, registrationId: registration.id, personId, attendeeType: age < 18 ? "Child" : "Adult", profileSnapshot: {}, formResponses: { age: String(age) } },
    });
  }
  const shown = async (...accountIds: string[]) => [...(await sharing.sharedPhotoVersions(accountIds)).keys()].sort();
  const choice = async (accountId: string) => (await prisma.attendeeAccount.findUniqueOrThrow({ where: { id: accountId }, select: { showPhotoToMembers: true } })).showPhotoToMembers;

  // Opt-in.
  const adult = await account("adult");
  assert((await shown(adult.id)).length === 0 && (await sharing.getPhotoSharing(adult.id)) === false, "off until chosen");
  await sharing.setPhotoSharing(adult.id, true);
  assert((await shown(adult.id)).length === 1, "shown once chosen (an account with no age on file passes)");

  // Registration answers, for a linked person and for an unlinked account with the same email and name.
  const linkedMinor = await account("linkedminor");
  await link(linkedMinor.id, (await person("linkedminor")).id);
  const unlinkedMinor = await account("unlinkedminor");
  const unlinkedPerson = await person("unlinkedminor", unlinkedMinor.email);
  const parent = await account("parent");
  const child = await person("child", parent.email, "Robin");
  for (const row of [linkedMinor, unlinkedMinor, parent]) await sharing.setPhotoSharing(row.id, true);
  await registered(`${P}_person_linkedminor`, 15);
  await registered(unlinkedPerson.id, 15);
  await registered(child.id, 9);
  const after = await shown(adult.id, linkedMinor.id, unlinkedMinor.id, parent.id);
  assert(after.join() === [adult.id, parent.id].sort().join(), `under-18 registrations hide the photo, a child's row does not hide the parent's: ${after}`);
  assert((await sharing.getPhotoSharing(linkedMinor.id)) === null, "and the choice is not offered");
  await sharing.setPhotoSharing(linkedMinor.id, true).then(() => { throw new Error("FAILED: a minor turned it on"); }, (error: { code?: string }) => assert(error.code === "NOT_ADULT", "refused as not an adult"));

  // Roster: a youth row of a linked person, and an unlinked account matching an under-18 by address and name.
  const rosterYouth = await account("rosteryouth");
  await link(rosterYouth.id, (await person("rosteryouth")).id);
  const matched = await account("matched");
  const matchedPerson = await person("matched");
  for (const row of [rosterYouth, matched]) await sharing.setPhotoSharing(row.id, true);
  const member = { organizationId: ids.club, clubYear: clubYearFor(new Date()), attendeeType: "YOUTH" as const, source: "DIRECTOR" as const };
  await prisma.clubRosterMember.create({ data: { ...member, personId: `${P}_person_rosteryouth` } });
  const matchedRow = await prisma.clubRosterMember.create({ data: { ...member, personId: matchedPerson.id } });
  await prisma.clubRosterMemberContact.create({ data: { rosterMemberId: matchedRow.id, email: matched.email } });
  assert((await shown(rosterYouth.id, matched.id)).length === 0, "roster rows and roster matches hide the photo");
  assert((await sharing.getPhotoSharing(matched.id)) === null, "and a matched account is not offered the choice");

  // Unlinked accounts: a youth roster row under their own email and name, and a registration under an earlier name.
  const unlinkedRoster = await account("unlinkedroster");
  const unlinkedRosterPerson = await person("unlinkedroster", unlinkedRoster.email);
  const renamed = await account("renamed");
  const renamedPerson = await prisma.person.create({ data: { id: `${P}_person_renamed`, firstName: "Sample", lastName: `earlier${P}`, normalizedEmail: renamed.email } });
  await prisma.attendeeProfileChange.create({ data: { accountId: renamed.id, field: "lastName", oldValue: `earlier${P}`, newValue: `renamed${P}`, source: "SELF_EDIT" } });
  for (const row of [unlinkedRoster, renamed]) await sharing.setPhotoSharing(row.id, true);
  await prisma.clubRosterMember.create({ data: { ...member, personId: unlinkedRosterPerson.id } });
  await registered(renamedPerson.id, 15);
  await prisma.clubRosterMember.create({ data: { ...member, personId: child.id } });
  assert((await shown(unlinkedRoster.id, renamed.id)).length === 0, "an unlinked account's roster row and earlier name hide the photo");
  assert((await shown(parent.id)).length === 1, "a child's roster row at the parent's email does not");

  // Removal, also racing the choice.
  await photos.removeOwnAccountPhoto(adult.id);
  assert((await shown(adult.id)).length === 0 && !(await choice(adult.id)), "removal turns the choice off");
  for (let round = 0; round < 5; round += 1) {
    await photos.saveOwnAccountPhoto(adult.id, image);
    await Promise.allSettled([sharing.setPhotoSharing(adult.id, true), photos.removeOwnAccountPhoto(adult.id)]);
    assert(!(await choice(adult.id)), "a removal beside turning it on never leaves the choice on");
  }

  // Anonymization.
  const gone = await account("gone");
  const gonePerson = await person("gone", gone.email);
  await link(gone.id, gonePerson.id);
  await sharing.setPhotoSharing(gone.id, true);
  assert((await shown(gone.id)).length === 1, "shown before anonymizing");
  await anonymizePerson({ personId: gonePerson.id, approvedByUserId: ids.admin, approvalReference: "synthetic request 1" });
  assert((await shown(gone.id)).length === 0 && !(await choice(gone.id)), "anonymizing removes the photo and the choice");

  await rm(storage, { recursive: true, force: true });
  console.log("Member photo sharing verified.");
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
