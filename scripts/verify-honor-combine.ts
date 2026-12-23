/**
 * Proves combining a class-list entry into the honor it repeats against a real PostgreSQL database: members' records,
 * order-list lines, patch needs and Master Award groups move; the entry is removed and the audit log keeps it; a
 * combine that would turn a completed honor back into "in progress", clash classes, merge two placed patch orders or
 * two valid certificates is refused and changes nothing; and only class-list entries can be removed this way. Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:honor-combine
 */
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";

loadEnvConfig(process.cwd());

const prisma = new PrismaClient();
const P = "hcomb";
const starts = { startsWith: `${P}_` };
const userId = `${P}_staff`;
const clubId = `${P}_club`;
const real = `${P}_real`;
const listed = `${P}_listed`;
const second = `${P}_listed_two`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { actorUserId: userId } });
  await prisma.clubCertificate.deleteMany({ where: { organizationId: starts } });
  await prisma.honorOffering.deleteMany({ where: { eventId: starts } });
  await prisma.honorSession.deleteMany({ where: { eventId: starts } });
  await prisma.event.deleteMany({ where: { id: starts } });
  await prisma.masterAwardRule.deleteMany({ where: { normalizedName: starts } });
  await prisma.clubOrderNeed.deleteMany({ where: { organizationId: starts } });
  await prisma.clubOrderHonorLine.deleteMany({ where: { organizationId: starts } });
  await prisma.memberHonorEntry.deleteMany({ where: { organizationId: starts } });
  await prisma.honor.deleteMany({ where: { id: starts } });
  await prisma.person.deleteMany({ where: { id: starts } });
  await prisma.organization.deleteMany({ where: { id: starts } });
  await prisma.user.deleteMany({ where: { id: userId } });
}

async function main() {
  const { combineClassListEntries } = await import("../modules/honors/combine-repository");
  await cleanup();
  await prisma.user.create({ data: { id: userId, email: `${P}-staff@example.test`, displayName: "Combine Check Staff", globalRole: "SYSTEM_ADMIN" } });
  await prisma.organization.create({ data: { id: clubId, type: "CLUB", name: "Combine Check Club", normalizedName: "combine check club" } });
  const description = "Location: CH1 | Session: Sabbath";
  await prisma.honor.createMany({
    data: [
      { id: real, code: "HCOMB-REAL", name: "Combine Check Honor", normalizedName: "combine check honor" },
      { id: listed, code: "CH1HCOMB1", name: "Combine Check Honor 1", normalizedName: "combine check honor 1", description },
      { id: second, code: "CH1HCOMB2", name: "Combine Check Honor 2", normalizedName: "combine check honor 2", description },
    ],
  });
  for (const key of ["ada", "ben"]) await prisma.person.create({ data: { id: `${P}_${key}`, firstName: key, lastName: "Sample" } });
  const ada = `${P}_ada`;
  const ben = `${P}_ben`;
  const entry = (personId: string, honorId: string, status: "COMPLETED" | "IN_PROGRESS") => prisma.memberHonorEntry.create({
    data: { personId, honorId, organizationId: clubId, status, completionDate: status === "COMPLETED" ? "2026-01-10" : "" },
  });
  await entry(ada, listed, "COMPLETED");
  await entry(ben, real, "COMPLETED");
  await entry(ben, second, "IN_PROGRESS");
  await prisma.clubOrderNeed.create({ data: { organizationId: clubId, personId: ada, sourceType: "HONOR", sourceId: `${ada}:${listed}`, sourceLabel: "Combine Check Honor 1", status: "ORDERED" } });
  await prisma.clubOrderNeed.create({ data: { organizationId: clubId, personId: ada, sourceType: "HONOR", sourceId: `${ada}:${real}`, sourceLabel: "Combine Check Honor" } });
  await prisma.clubOrderHonorLine.create({ data: { organizationId: clubId, honorId: listed, quantity: 2 } });
  await prisma.clubOrderHonorLine.create({ data: { organizationId: clubId, honorId: real, quantity: 3 } });

  const certificate = await prisma.clubCertificate.create({
    data: {
      code: `${P}_cert`, organizationId: clubId, personId: ada, kind: "HONOR", refId: listed, title: "Combine Check Honor 1",
      completedOn: "2026-01-10", clubName: "Combine Check Club", activeKey: [clubId, ada, "HONOR", listed, "2026-01-10"].join("|"),
    },
  });
  const rule = await prisma.masterAwardRule.create({
    data: { name: "Combine Check Master", normalizedName: `${P}_master`, groups: { create: [{ position: 1, minimum: 1, honors: { create: [{ honorId: listed }, { honorId: real }] } }] } },
    select: { groups: { select: { id: true } } },
  });

  const { results } = await combineClassListEntries(
    [{ fromId: listed, intoId: real }, { fromId: second, intoId: real }, { fromId: real, intoId: listed }],
    userId,
  );
  assert(results[0]!.combined, `the entry is combined: ${results[0]!.message}`);
  assert(!results[1]!.combined && results[1]!.message?.includes("in progress"), "a completed honor is never turned back into in progress");
  assert(!results[2]!.combined, "a real honor can't be removed this way");

  assert(!(await prisma.honor.findUnique({ where: { id: listed } })), "the combined entry is removed");
  assert(await prisma.honor.findUnique({ where: { id: second } }), "the refused entry is still there");
  assert(await prisma.memberHonorEntry.count({ where: { personId: ada, honorId: real, status: "COMPLETED" } }) === 1, "the member record moved");
  assert(await prisma.memberHonorEntry.count({ where: { personId: ben, honorId: second } }) === 1, "the refused pair changed nothing");
  const needs = await prisma.clubOrderNeed.findMany({ where: { organizationId: clubId } });
  assert(needs.length === 1 && needs[0]!.status === "ORDERED" && needs[0]!.sourceId === `${ada}:${real}`, "one patch need is left, the one already ordered");
  const lines = await prisma.clubOrderHonorLine.findMany({ where: { organizationId: clubId } });
  assert(lines.length === 1 && lines[0]!.honorId === real && lines[0]!.quantity === 5, "the order-list quantities add up");
  assert(await prisma.auditLog.count({ where: { actorUserId: userId, action: "HONOR_COMBINED" } }) === 1, "the audit log keeps what was removed");
  const movedCertificate = await prisma.clubCertificate.findUniqueOrThrow({ where: { id: certificate.id } });
  assert(movedCertificate.refId === real && movedCertificate.activeKey === [clubId, ada, "HONOR", real, "2026-01-10"].join("|"), "the certificate moved with its completion");
  assert(await prisma.masterAwardRuleGroupHonor.count({ where: { groupId: rule.groups[0]!.id } }) === 1, "the Master Award group lists the honor once");

  // Two patch orders already placed are never merged away.
  await prisma.memberHonorEntry.deleteMany({ where: { personId: ben, honorId: second } });
  for (const honorId of [second, real]) {
    await prisma.clubOrderNeed.upsert({
      where: { sourceType_sourceId: { sourceType: "HONOR", sourceId: `${ben}:${honorId}` } },
      update: { status: "ORDERED" },
      create: { organizationId: clubId, personId: ben, sourceType: "HONOR", sourceId: `${ben}:${honorId}`, sourceLabel: "Combine Check", status: "ORDERED" },
    });
  }
  const ordered = await combineClassListEntries([{ fromId: second, intoId: real }], userId);
  assert(!ordered.results[0]!.combined && ordered.results[0]!.message?.includes("already ordered"), `two placed orders are refused: ${ordered.results[0]!.message}`);
  assert(await prisma.clubOrderNeed.count({ where: { personId: ben } }) === 2, "both orders are still there");
  // Classes at one site that would clash once the two are one honor.
  const eventId = `${P}_event`;
  await prisma.event.create({ data: { id: eventId, name: "Combine Check Weekend", slug: `${P}-weekend`, startsAt: new Date("2027-05-01T15:00:00Z"), endsAt: new Date("2027-05-02T20:00:00Z") } });
  const site = await prisma.eventLocation.create({ data: { eventId, name: "Sample Site", normalizedName: "sample site", sortOrder: 0 } });
  const session = await prisma.honorSession.create({ data: { eventId, locationId: site.id, name: "Morning", normalizedName: "morning", sortOrder: 0 } });
  const third = `${P}_listed_three`;
  await prisma.honor.create({ data: { id: third, code: "CH1HCOMB3", name: "Combine Check Honor", normalizedName: "combine check honor", description } });
  await prisma.honorOffering.create({ data: { eventId, honorId: third, sessionId: null, locationId: site.id, span: "ALL_SESSIONS", capacity: 10 } });
  await prisma.honorOffering.create({ data: { eventId, honorId: real, sessionId: session.id, span: "SINGLE_SESSION", capacity: 10 } });
  const clash = await combineClassListEntries([{ fromId: third, intoId: real }], userId);
  assert(!clash.results[0]!.combined && clash.results[0]!.message?.includes("clash"), `clashing classes are refused: ${clash.results[0]!.message}`);

  // Two valid certificates for one completion are never merged.
  const fourth = `${P}_listed_four`;
  await prisma.honor.create({ data: { id: fourth, code: "CH1HCOMB4", name: "Combine Check Honor", normalizedName: "combine check honor", description } });
  await prisma.clubCertificate.create({
    data: {
      code: `${P}_cert_two`, organizationId: clubId, personId: ada, kind: "HONOR", refId: fourth, title: "Combine Check Honor",
      completedOn: "2026-01-10", clubName: "Combine Check Club", activeKey: [clubId, ada, "HONOR", fourth, "2026-01-10"].join("|"),
    },
  });
  const twice = await combineClassListEntries([{ fromId: fourth, intoId: real }], userId);
  assert(!twice.results[0]!.combined && twice.results[0]!.message?.includes("certificate"), `two valid certificates are refused: ${twice.results[0]!.message}`);
  console.log("Honor combine checks passed.");
}

main()
  .catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(async () => { await cleanup(); await prisma.$disconnect(); });
