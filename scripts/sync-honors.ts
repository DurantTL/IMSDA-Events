/**
 * Operator step after migrations (#2133): loads the honor catalog, the wiki
 * facts and the requirement text that ship with the app, so staff don't upload
 * them by hand.
 *
 *   - docs/reference/imports/honors.csv                  the honor catalog
 *   - prisma/seed-data/honors/honor-facts.csv            skill level, year, approval authority, answer key page
 *   - prisma/seed-data/honors/regional-honors.csv        regional honors (names and approval authority, each on the wiki's regional index)
 *   - prisma/seed-data/honors/honor-requirements.csv     requirement text, with its source and license
 *     (prisma/seed-data/honors/NOTICE.md says where the text comes from)
 *
 * It only adds what is missing and never changes what is there: an honor is
 * created only when no honor has its code or name; an existing honor's name,
 * active setting and description are never touched, and its catalog number,
 * category and wiki facts are filled only where empty; requirement text is
 * added only for an honor with no current set in that language, so a set staff
 * imported is never retired or replaced. Rows that fail the staff import's own
 * checks are reported and skipped. Safe to run any number of times: the second
 * run changes nothing. `docker-entrypoint.sh` runs it after the other syncs.
 *
 * A problem with the data files is logged and the script still exits 0, so a
 * bad row never stops a deploy. Only a database error exits 1.
 *
 *   npm run honors:sync
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadEnvConfig } from "@next/env";

loadEnvConfig(process.cwd());

const root = process.cwd();
const readFile = (relative: string) => {
  const file = path.join(root, relative);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
};

async function main() {
  const startedAt = Date.now();
  const { getPrisma } = await import("../lib/prisma");
  const { syncHonors } = await import("../modules/honors/honor-sync-repository");
  const prisma = getPrisma();
  try {
    const files = {
      catalog: readFile("docs/reference/imports/honors.csv"),
      facts: readFile("prisma/seed-data/honors/honor-facts.csv"),
      requirements: readFile("prisma/seed-data/honors/honor-requirements.csv"),
      regional: readFile("prisma/seed-data/honors/regional-honors.csv"),
    };
    if (files.catalog === null) console.log("Honor catalog file not found (docs/reference/imports/honors.csv); no honors added.");
    if (files.facts === null) console.log("Honor facts file not found (prisma/seed-data/honors/honor-facts.csv); no facts filled.");
    if (files.regional === null) console.log("Regional honors file not found (prisma/seed-data/honors/regional-honors.csv); no regional honors added.");
    if (files.requirements === null) console.log("Honor requirements file not found (prisma/seed-data/honors/honor-requirements.csv); no requirement text added.");

    const result = await syncHonors(prisma, files);
    for (const problem of result.invalid.slice(0, 50)) {
      console.log(`Skipped ${problem.file}${problem.line ? ` line ${problem.line}` : ""} (${problem.label}): ${problem.message}`);
    }
    if (result.invalid.length > 50) console.log(`... and ${result.invalid.length - 50} more skipped rows.`);
    console.log(
      `Honors: ${result.honorsCreated} created, ${result.honorsFilled} filled, ${result.honorsUnchanged} unchanged. `
      + `Requirement sets: ${result.requirementSetsCreated} created, ${result.requirementSetsKept} kept (already have current text), ${result.requirementSetsUnmatched} for an honor not in the catalog. `
      + `${result.invalid.length} invalid. Regional and extra honors added: ${result.regionalCreated}.`,
    );
    console.log(`Honors are in sync (${((Date.now() - startedAt) / 1000).toFixed(1)}s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
