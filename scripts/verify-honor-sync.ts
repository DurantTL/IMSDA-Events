/**
 * Proves the deploy-time honor sync (#2133) against a real PostgreSQL database.
 *
 * Part 1 uses small fictitious files it passes in itself: an honor staff
 * renamed keeps its name, a requirement set staff imported is kept, a fact
 * staff set is kept while a blank one is filled, a catalog row whose name
 * matches an existing honor under another code creates nothing, a new honor
 * gets its facts and requirement text, a bad row is reported and not stored,
 * and a second run changes nothing.
 *
 * Part 2 runs the real `npm run honors:sync` twice on the shipped files: the
 * first run loads the catalog, the facts and the requirement text, the second
 * reports zero changes, and both exit 0 even though some wiki rows fail the
 * staff import's checks (they are logged and skipped).
 *
 * It removes every honor and requirement set it added when it finishes, and
 * puts back any value the sync filled on an honor that was already there.
 *
 *   npm run test:honor-sync
 */
import { execFileSync } from "node:child_process";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { HONOR_CSV_HEADERS, HONOR_FACT_COLUMNS, HONOR_FACTS_CSV_HEADERS } from "../modules/honors/catalog-csv";
import { REQUIREMENT_CSV_HEADERS } from "../modules/requirements/requirements-csv";
import { toCsv } from "../modules/reporting/csv";

loadEnvConfig(process.cwd());

const prisma = new PrismaClient();
const startedAt = new Date();
const P = "honorsync";
const WIKI = "https://wiki.pathfindersonline.org/w/AY_Honors/Sync_Sample/Requirements";
const codes = { staff: `${P.toUpperCase()}-STAFF`, fresh: `${P.toUpperCase()}-FRESH`, alias: `${P.toUpperCase()}-ALIAS`, bad: `${P.toUpperCase()}-BAD` };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

const catalog = toCsv([
  [...HONOR_CSV_HEADERS, ...HONOR_FACT_COLUMNS],
  [codes.staff, "Sync Sample Staff", "", "", "005001", "Nature", "1", "1950", "General Conference", ""],
  [codes.fresh, "Sync Sample Fresh", "", "", "005002", "Recreation", "", "", "", ""],
  [codes.alias, "sync sample  STAFF RENAMED", "", "", "", "", "", "", "", ""],
  [codes.bad, "Sync Sample Bad", "", "", "", "", "7", "", "", ""],
]);
const facts = toCsv([
  [...HONOR_FACTS_CSV_HEADERS],
  [codes.fresh, "Sync Sample Fresh", "2", "1999", "North American Division", "https://wiki.pathfindersonline.org/w/AY_Honors/Sync_Sample_Fresh/Answer_Key"],
]);
const row = (code: string, name: string, number: string, text: string) => [code, name, "en", "2026-11-27", WIKI, "CC BY-SA 3.0", "", number, "", text];
const requirements = toCsv([
  [...REQUIREMENT_CSV_HEADERS],
  row(codes.staff, "Sync Sample Staff", "1", "Wiki text for the honor staff already imported."),
  row(codes.fresh, "Sync Sample Fresh", "1", "First wiki requirement."),
  row(codes.fresh, "Sync Sample Fresh", "2", "Second wiki requirement."),
]);

async function cleanup() {
  const mine = await prisma.honor.findMany({ where: { code: { startsWith: `${P.toUpperCase()}-` } }, select: { id: true } });
  await prisma.requirementSet.deleteMany({ where: { honorId: { in: mine.map((honor) => honor.id) } } });
  await prisma.honor.deleteMany({ where: { id: { in: mine.map((honor) => honor.id) } } });
}

function runScript() {
  const output = execFileSync("npm", ["run", "honors:sync"], { encoding: "utf8", env: process.env });
  const summary = /Honors: (\d+) created, (\d+) filled, (\d+) unchanged\. Requirement sets: (\d+) created, (\d+) kept/.exec(output);
  assert(summary, `the sync printed no summary line:\n${output}`);
  return { created: Number(summary[1]), filled: Number(summary[2]), setsCreated: Number(summary[4]), setsKept: Number(summary[5]), output };
}

async function main() {
  const { syncHonors } = await import("../modules/honors/honor-sync-repository");
  await cleanup();
  const before = await prisma.honor.findMany({ select: { id: true, catalogNumber: true, category: true, skillLevel: true, yearIntroduced: true, approvalAuthority: true, answerKeyUrl: true } });
  const beforeIds = new Set(before.map((honor) => honor.id));
  try {
    // Part 1: what staff set is kept, what is blank is filled.
    const staff = await prisma.honor.create({
      data: { code: codes.staff, name: "Sync Sample Staff Renamed", normalizedName: "sync sample staff renamed", isActive: false, description: "Staff wrote this.", skillLevel: 3 },
    });
    const staffSet = await prisma.requirementSet.create({
      data: {
        subject: "HONOR", honorId: staff.id, language: "en", retrievedOn: "2026-10-01", sourceKey: "pathfinder-wiki", sourceName: "Pathfinder Wiki, North American Division Youth Ministries",
        sourceUrl: WIKI, license: "CC BY-SA 3.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/3.0/",
        requirements: { createMany: { data: [{ position: 0, section: "", number: 1, label: "", text: "Text staff imported." }] } },
      },
    });

    const first = await syncHonors(prisma, { catalog, facts, requirements });
    assert(first.honorsCreated === 1, `one honor created (the fresh one), got ${first.honorsCreated}`);
    assert(first.honorsFilled === 1, `one honor filled (the staff one), got ${first.honorsFilled}`);
    assert(first.requirementSetsCreated === 1, `one set created (the fresh honor's), got ${first.requirementSetsCreated}`);
    assert(first.requirementSetsKept === 1, `the staff honor's set kept, got ${first.requirementSetsKept}`);
    assert(first.invalid.length === 1 && first.invalid[0]!.label === codes.bad, "the bad row is reported once");
    assert(await prisma.honor.count({ where: { code: { in: [codes.alias, codes.bad] } } }) === 0, "a row matching an honor by name, and a bad row, create nothing");

    const keptStaff = await prisma.honor.findUniqueOrThrow({ where: { id: staff.id } });
    assert(keptStaff.name === "Sync Sample Staff Renamed" && keptStaff.isActive === false && keptStaff.description === "Staff wrote this.", "the staff honor keeps its name, active setting and description");
    assert(keptStaff.skillLevel === 3, "a fact staff set is kept");
    assert(keptStaff.catalogNumber === "005001" && keptStaff.category === "NATURE", "a blank catalog number and category are filled");
    assert(keptStaff.yearIntroduced === 1950 && keptStaff.approvalAuthority === "General Conference", "blank facts are filled");
    const sets = await prisma.requirementSet.findMany({ where: { honorId: staff.id }, include: { requirements: true } });
    assert(sets.length === 1 && sets[0]!.id === staffSet.id && sets[0]!.retiredAt === null && sets[0]!.requirements[0]!.text === "Text staff imported.", "the staff-imported set is neither retired nor replaced");

    const fresh = await prisma.honor.findUniqueOrThrow({ where: { code: codes.fresh }, include: { requirementSets: { include: { requirements: true } } } });
    assert(fresh.skillLevel === 2 && fresh.yearIntroduced === 1999 && fresh.answerKeyUrl?.endsWith("/Answer_Key"), "the new honor takes its wiki facts");
    assert(fresh.requirementSets.length === 1 && fresh.requirementSets[0]!.requirements.length === 2 && fresh.requirementSets[0]!.license === "CC BY-SA 3.0", "the new honor takes its requirement text with its credit");

    const second = await syncHonors(prisma, { catalog, facts, requirements });
    assert(second.honorsCreated === 0 && second.honorsFilled === 0 && second.requirementSetsCreated === 0, "a second run creates and fills nothing");

    // Part 2: the real command on the shipped files.
    const one = runScript();
    // Whatever the database held before, every shipped honor now exists and every requirement group the plan accepts has a current set.
    const { readFileSync } = await import("node:fs");
    const { parseHonorCsv } = await import("../modules/honors/catalog-csv");
    const { normalizeHonorText, stripZeroWidth } = await import("../modules/honors/domain");
    const { planRequirementSync } = await import("../modules/honors/honor-sync");
    const shippedCatalog = parseHonorCsv(stripZeroWidth(readFileSync("docs/reference/imports/honors.csv", "utf8")));
    const stored = await prisma.honor.findMany({ select: { id: true, code: true, name: true } });
    const storedCodes = new Set(stored.map((honor) => honor.code));
    const storedNames = new Set(stored.map((honor) => normalizeHonorText(honor.name)));
    const missing = shippedCatalog.filter((row) => row.problems.length === 0 && !storedCodes.has(row.code) && !storedNames.has(normalizeHonorText(row.name)));
    assert(missing.length === 0, `every shipped honor is stored; missing: ${missing.slice(0, 5).map((row) => row.code).join(", ")}`);
    const expected = planRequirementSync(readFileSync("prisma/seed-data/honors/honor-requirements.csv", "utf8"), stored, []);
    assert(expected.adds.length > 400, `the shipped requirements give more than 400 valid sets (got ${expected.adds.length})`);
    const current = new Set((await prisma.requirementSet.findMany({ where: { subject: "HONOR", retiredAt: null, language: "en" }, select: { honorId: true } })).map((set) => set.honorId));
    const lacking = expected.adds.filter((step) => !current.has(step.honorId));
    assert(lacking.length === 0, `every valid requirement group has a current set; missing: ${lacking.slice(0, 5).map((step) => step.code).join(", ")}`);
    assert(await prisma.auditLog.count({ where: { action: "HONORS_SYNCED", createdAt: { gte: startedAt } } }) >= 1 || one.created + one.setsCreated + one.filled === 0, "a sync that changed something wrote a system audit row");
    const two = runScript();
    assert(two.created === 0 && two.filled === 0 && two.setsCreated === 0, `the second real run changes nothing (created ${two.created}, filled ${two.filled}, sets ${two.setsCreated})`);
    assert(two.setsKept >= one.setsCreated, "the second run keeps the sets the first made");
    console.log(`First run: ${one.created} honors, ${one.setsCreated} requirement sets. Second run: nothing changed.`);
  } finally {
    // Remove what this check added and put back anything it filled on an honor that was already there.
    const added = await prisma.honor.findMany({ where: { id: { notIn: [...beforeIds] } }, select: { id: true } });
    await prisma.requirementSet.deleteMany({ where: { honorId: { in: added.map((honor) => honor.id) } } });
    await prisma.honor.deleteMany({ where: { id: { in: added.map((honor) => honor.id) } } });
    for (const honor of before) {
      const { id, ...values } = honor;
      await prisma.honor.update({ where: { id }, data: values });
    }
    await prisma.auditLog.deleteMany({ where: { action: "HONORS_SYNCED", createdAt: { gte: startedAt } } });
    await cleanup();
  }
  console.log("Honor sync check passed.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
