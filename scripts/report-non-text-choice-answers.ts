/**
 * Read-only report: registrations with a stored dropdown or radio answer that is not text. Prints registration ids and
 * counts only. The "price" column counts the ones that can change a charge; correct those on the registration before the
 * next edit. The whole run is one READ ONLY transaction, so the database refuses a write.
 *
 *   npm run report:non-text-choice-answers
 */
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { reportNonTextChoiceAnswers } from "@/modules/forms/non-text-choice-report";

loadEnvConfig(process.cwd());

const prisma = new PrismaClient();

async function main() {
  const { scanned, rows } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    return reportNonTextChoiceAnswers(tx);
  }, { timeout: 600_000 });
  console.log(`Registrations scanned: ${scanned}`);
  if (rows.length === 0) {
    console.log("No stored dropdown or radio answer is anything but text.");
    return;
  }
  console.log("registrationId\tanswers\tprice");
  for (const row of rows) console.log(`${row.registrationId}\t${row.answers}\t${row.priceAffecting}`);
  console.log(`${rows.length} registration(s) listed. Nothing was written.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
