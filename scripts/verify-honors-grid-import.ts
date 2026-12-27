/**
 * Proves saving and undoing a club's honors spreadsheet against a real
 * PostgreSQL database: a patch in hand stays off the order list and one still
 * needed appears on it; a second save adds nothing; a save completes an honor
 * that had been corrected back to in progress, and undo brings that back;
 * another club's waiting patch is left alone; an ordered patch stays ordered;
 * a second undo or another club's save is refused; and the past-member archive
 * stays with its club and can be deleted. Uses fictitious rows it
 * creates and removes itself.
 *
 *   npm run test:honors-grid-import
 */
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { clubYearFor } from "../modules/club-rosters/domain";

loadEnvConfig(process.cwd());

const prisma = new PrismaClient();
const P = "hgrid";
const staffUserId = `${P}_staff`;
const clubs = { main: `${P}_club`, other: `${P}_club_other` };
const honors = { a: `${P}_honor_a`, b: `${P}_honor_b`, c: `${P}_honor_c` };
const startsWithP = { startsWith: `${P}_` };
const actor = { userId: staffUserId, actAsId: `${P}_actas` };
const clubYear = clubYearFor(new Date());

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function expectCode(promise: Promise<unknown>, code: string, message: string) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  assert(error && typeof error === "object" && "code" in error && (error as { code: string }).code === code, `${message}: expected ${code}, got ${String(error)}`);
}

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: staffUserId }, { metadata: { path: ["organizationId"], string_starts_with: `${P}_` } }] } });
  await prisma.clubOrderNeed.deleteMany({ where: { organizationId: startsWithP } });
  await prisma.memberHonorEntry.deleteMany({ where: { organizationId: startsWithP } });
  await prisma.honor.deleteMany({ where: { id: startsWithP } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: startsWithP } });
  await prisma.person.deleteMany({ where: { id: startsWithP } });
  await prisma.organization.deleteMany({ where: { id: startsWithP } });
  await prisma.user.deleteMany({ where: { id: staffUserId } });
}

async function addMember(personId: string, organizationId: string) {
  const member = await prisma.clubRosterMember.create({
    data: { id: `${personId}_${organizationId}`, organizationId, clubYear, personId, attendeeType: "YOUTH", role: "Pathfinder", classLevel: "FRIEND", status: "ACTIVE", source: "DIRECTOR" },
    select: { id: true },
  });
  return member.id;
}

async function addPerson(key: string) {
  const personId = `${P}_person_${key}`;
  await prisma.person.create({ data: { id: personId, firstName: key, lastName: "Sample" } });
  return { personId, memberId: await addMember(personId, clubs.main) };
}

const need = (personId: string, honorId: string) => prisma.clubOrderNeed.findUnique({ where: { sourceType_sourceId: { sourceType: "HONOR", sourceId: `${personId}:${honorId}` } } });
const current = async (personId: string, honorId: string) => (await prisma.memberHonorEntry.findFirst({ where: { personId, honorId, void: null }, orderBy: { seq: "desc" } }))?.status ?? null;

async function main() {
  const { saveHonorsGridImport, undoHonorsGridImport, listHonorsGridImports } = await import("../modules/honors/grid-import-repository");
  const { syncHonorOrderNeeds } = await import("../modules/honors/order-source");

  await cleanup();
  await prisma.user.create({ data: { id: staffUserId, email: `${P}-staff@example.test`, displayName: "Grid Check Staff", globalRole: "SYSTEM_ADMIN" } });
  await prisma.organization.createMany({
    data: Object.entries(clubs).map(([key, id]) => ({ id, type: "CLUB" as const, name: `Grid Check ${key} Club`, normalizedName: `grid check ${key} club` })),
  });
  await prisma.honor.createMany({
    data: Object.values(honors).map((id) => ({ id, code: id.toUpperCase(), name: `Grid Check ${id}`, normalizedName: `grid check ${id}` })),
  });

  // ---------------------------------------------------------------- patch in hand and patch needed
  const ada = await addPerson("ada");
  const records = [
    { memberId: ada.memberId, honorId: honors.a, meaning: "HAS" as const },
    { memberId: ada.memberId, honorId: honors.b, meaning: "NEEDS" as const },
  ];
  const first = await saveHonorsGridImport(clubs.main, records, actor);
  assert(first.added === 2 && first.skipped === 0, "two records are added");
  assert((await need(ada.personId, honors.a))?.status === "AWARDED", "a patch in hand is recorded as handed out");
  assert((await need(ada.personId, honors.b))?.status === "NEEDED", "a patch still needed is on the order list");
  const again = await saveHonorsGridImport(clubs.main, records, actor);
  assert(again.added === 0 && again.skipped === 2, "saving the same sheet again adds nothing");
  console.log("ok  in hand stays off the order list, needed goes on it, and a second save adds nothing");

  await prisma.clubOrderNeed.updateMany({ where: { organizationId: clubs.main, sourceId: `${ada.personId}:${honors.b}` }, data: { status: "ORDERED" } });
  await expectCode(undoHonorsGridImport(clubs.other, first.batchId, actor), "ENTRY_NOT_FOUND", "another club's save");
  const undone = await undoHonorsGridImport(clubs.main, first.batchId, actor);
  assert(undone.voided === 2, "both records are voided");
  assert(await current(ada.personId, honors.a) === null && await need(ada.personId, honors.a) === null, "the handed-out patch row the save made is removed");
  assert((await need(ada.personId, honors.b))?.status === "ORDERED", "an ordered patch stays ordered");
  await expectCode(undoHonorsGridImport(clubs.main, first.batchId, actor), "ENTRY_ALREADY_VOIDED", "a second undo");
  assert((await listHonorsGridImports(clubs.main)).find((row) => row.batchId === first.batchId)?.undone, "the list shows it as undone");
  console.log("ok  undo voids the save, leaves ordered patches, and refuses a repeat or another club");

  // ---------------------------------------------------------------- an honor corrected back to in progress
  const bo = await addPerson("bo");
  for (const status of ["COMPLETED", "IN_PROGRESS"] as const) {
    await prisma.memberHonorEntry.create({ data: { personId: bo.personId, honorId: honors.a, status, organizationId: clubs.main, recordedByUserId: staffUserId } });
  }
  const fixed = await saveHonorsGridImport(clubs.main, [{ memberId: bo.memberId, honorId: honors.a, meaning: "NEEDS" }], actor);
  assert(fixed.added === 1 && await current(bo.personId, honors.a) === "COMPLETED", "the latest entry decides what is already on file");
  await undoHonorsGridImport(clubs.main, fixed.batchId, actor);
  assert(await current(bo.personId, honors.a) === "IN_PROGRESS", "undo brings back the in-progress entry the save replaced");
  console.log("ok  a save completes a corrected honor, and undo restores it");

  // ---------------------------------------------------------------- another club's waiting patch
  const cy = await addPerson("cy");
  await addMember(cy.personId, clubs.other);
  await prisma.memberHonorEntry.create({ data: { personId: cy.personId, honorId: honors.c, status: "COMPLETED", organizationId: clubs.other, recordedByUserId: staffUserId } });
  await syncHonorOrderNeeds(clubs.other);
  await saveHonorsGridImport(clubs.main, [{ memberId: cy.memberId, honorId: honors.c, meaning: "HAS" }], actor);
  const theirs = await need(cy.personId, honors.c);
  assert(theirs?.organizationId === clubs.other && theirs.status === "NEEDED", "a patch waiting at a club where the member is still active is left alone");
  console.log("ok  another club's waiting patch is not taken");

  // ---------------------------------------------------------------- past-member archive (ADR 0025)
  const { addToHonorArchive, listHonorArchive, deleteFromHonorArchive } = await import("../modules/honors/archive-repository");
  const entries = [{ name: "Morgan  Former", honorIds: [honors.a, honors.b] }, { name: "Sample, ada", honorIds: [honors.a] }];
  const added = await addToHonorArchive(clubs.main, entries, actor);
  assert(added.added === 2 && added.skippedOnRoster === 1, "a name on the roster is left out of the archive");
  assert((await addToHonorArchive(clubs.main, [{ name: "morgan former", honorIds: [honors.a] }], actor)).added === 0, "one person is listed once");
  assert((await listHonorArchive(clubs.other)).length === 0, "another club sees nothing");
  const [person] = await listHonorArchive(clubs.main);
  assert(person?.name === "Morgan Former" && person.honors.length === 2, "the archive holds the name and honors");
  assert((await deleteFromHonorArchive(clubs.other, person.nameKey, actor)).deleted === 0, "another club deletes nothing");
  assert((await deleteFromHonorArchive(clubs.main, person.nameKey, actor)).deleted === 2, "one name is deleted");
  await addToHonorArchive(clubs.main, entries, actor);
  assert((await deleteFromHonorArchive(clubs.main, null, actor)).deleted === 2 && (await listHonorArchive(clubs.main)).length === 0, "the whole archive is deleted");
  const logged = await prisma.auditLog.findMany({ where: { action: { startsWith: "CLUB_HONOR_ARCHIVE" }, entityId: clubs.main } });
  assert(logged.length > 0 && !JSON.stringify(logged).includes("Morgan"), "audit rows carry no name");
  console.log("ok  the past-member archive keeps names and honors to its own club and can be deleted");

  await cleanup();
}

main()
  .catch(async (error) => {
    console.error(error);
    await cleanup().catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
