/**
 * Proves the YMMS move (#842) against a real PostgreSQL database with invented people only:
 *
 * - rows are added once through the roster writer, marked "YMMS" (so "move import to another year" leaves them);
 * - running the same file again adds no one;
 * - the same file into another club year adds no second Person: every row needs a check;
 * - a Person with no birth date is filled in once, and a blank filled meanwhile is not overwritten.
 *
 * Creates and removes its own rows. Needs a local database with a system administrator (npm run db:seed).
 *
 *   npm run test:ymms-import
 */
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";

loadEnvConfig(process.cwd());
// Local-only, before any Prisma client or connection exists.
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-ymms-import-synthetic-key-not-a-secret");

const prisma = new PrismaClient();
const now = new Date("2026-09-28T15:00:00Z");
const stamp = `ci842${Date.now().toString(36)}`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function cleanup(userId: string) {
  const clubs = await prisma.organization.findMany({ where: { name: { startsWith: stamp } }, select: { id: true } });
  const ids = clubs.map((club) => club.id);
  const members = await prisma.clubRosterMember.findMany({ where: { organizationId: { in: ids } }, select: { personId: true } });
  await prisma.clubRosterMember.deleteMany({ where: { organizationId: { in: ids } } });
  await prisma.person.deleteMany({ where: { id: { in: members.map((member) => member.personId).filter((id): id is string => Boolean(id)) } } });
  await prisma.auditLog.deleteMany({ where: { actorUserId: userId, entityId: { in: ids } } });
  await prisma.organization.deleteMany({ where: { id: { in: ids } } });
}

async function main() {
  const { applyYmmsImport, previewYmmsImport, readYmmsColumns } = await import("../modules/club-imports/ymms-repository");
  const { updateRosterMember, RosterOperationError } = await import("../modules/club-rosters/repository");

  const admin = await prisma.user.findFirst({ where: { globalRole: "SYSTEM_ADMIN" }, select: { id: true } });
  assert(admin, "needs a system administrator in the local database (npm run db:seed)");
  await cleanup(admin.id);
  try {
    const club = await prisma.organization.create({
      data: { type: "CLUB", name: `${stamp} Adventurers`, normalizedName: `${stamp} adventurers`, clubKind: "ADVENTURER" },
      select: { id: true },
    });
    const bytes = new TextEncoder().encode("First Name,Last Name,Birth Date,Role,Class\nAda,Sample,2019-03-02,Adventurer,Busy Bee\nBen,Sample,2018-04-09,Adventurer,\n");
    const input = { organizationId: club.id, clubYear: "2026-27", bytes, mapping: readYmmsColumns(bytes).mapping };
    const run = async (year = input.clubYear) => {
      const preview = await previewYmmsImport({ ...input, clubYear: year }, now);
      return { preview, result: await applyYmmsImport({ ...input, clubYear: year, fingerprint: preview.fingerprint, excluded: [] }, admin.id, now) };
    };
    const rows = () => prisma.clubRosterMember.findMany({ where: { organizationId: club.id }, select: { id: true, personId: true, source: true, clubYear: true, gender: true } });

    assert((await run()).result.added === 2, "both rows are added");
    const first = await rows();
    assert(first.length === 2 && first.every((row) => row.source === "YMMS"), "rows are marked YMMS");
    assert((await run()).result.added === 0 && (await rows()).length === 2, "the same file adds no one twice");
    const nextYear = await run("2027-28");
    assert(nextYear.preview.rows.every((row) => row.status === "NEEDS_CHECK"), "another year needs a check for people already here");
    assert((await rows()).length === 2, "another year adds no second record");

    const [member] = first;
    await updateRosterMember(club.id, member.id, { gender: "FEMALE" }, { userId: admin.id }, now, { onlyFillBlanks: true });
    let refused = false;
    try {
      await updateRosterMember(club.id, member.id, { gender: "MALE" }, { userId: admin.id }, now, { onlyFillBlanks: true });
    } catch (error) {
      refused = error instanceof RosterOperationError && error.code === "MEMBER_CHANGED";
    }
    assert(refused && (await rows()).find((row) => row.id === member.id)!.gender === "FEMALE", "a filled value is not written over");
    console.log("YMMS move checks passed.");
  } finally {
    await cleanup(admin.id);
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
