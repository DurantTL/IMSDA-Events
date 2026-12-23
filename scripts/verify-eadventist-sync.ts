/**
 * Proves the direct eAdventist sync (#246) against a real PostgreSQL database
 * with made-up data and a stand-in for eAdventist (no network): a fetched list
 * changes nothing until saved; a stale review is refused and keeps the list;
 * saving adds, updates and removes officers once; a second save finds nothing;
 * a newer fetch replaces a waiting list; day-old lists are cleared; and a list
 * that matches no church is refused.
 *
 * It creates, migrates and drops its own scratch database (#740).
 *
 *   npm run test:eadventist-sync
 */
import { execFileSync } from "node:child_process";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";

loadEnvConfig(process.cwd());
// First, before any client exists: a local database only, never production.
assertLocalDatabase(process.env, "run the eAdventist sync check");

const baseUrl = process.env.DATABASE_URL!;
const scratchName = `imsda_eadvsync_${process.pid}`;
const scratchUrl = (() => {
  const url = new URL(baseUrl);
  url.pathname = `/${scratchName}`;
  return url.toString();
})();

process.env.DATABASE_URL = scratchUrl;
Object.assign(process.env, { EADVENTIST_SYNC_ENABLED: "true", EADVENTIST_EMAIL: "sync@example.test", EADVENTIST_PASSWORD: "made-up-pass", EADVENTIST_MASK: "ANZZ" });

const admin = new PrismaClient({ datasourceUrl: baseUrl });
const prisma = new PrismaClient({ datasourceUrl: scratchUrl });

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

const refused = async (work: Promise<unknown>, code: string) => {
  const error = await work.then(() => null, (caught: { code?: string }) => caught);
  assert(error?.code === code, `expected ${code}, got ${error?.code ?? "success"}`);
};

async function main() {
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${scratchName}"`);
  execFileSync("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: scratchUrl }, stdio: ["ignore", "ignore", "inherit"] });
  const sync = await import("../modules/organizations/eadventist-sync-repository");
  type Officer = import("../modules/organizations/eadventist-sync").OfficerRecord;
  const readers = { ORGANIZATIONS: null, OFFICERS: (body: unknown) => body as Officer[] };
  const user = await prisma.user.create({ data: { email: "sync-admin@example.test", displayName: "Sync admin", globalRole: "SYSTEM_ADMIN" } });
  const church = await prisma.organization.create({ data: { type: "CHURCH", name: "Sample Church", normalizedName: "sample church", eadventistId: "9001" } });
  const officer = (position: string, name: string, email: string | null = null): Officer => ({ eadventistId: "9001", position, name, email, mobile: null });
  let clock = Date.now() - 30 * 60 * 1000;
  const fetchList = async (rows: Officer[]) => (await sync.fetchEadventistList("OFFICERS", user.id, { readers, now: new Date((clock += 1000)), fetchImpl: async () => new Response(JSON.stringify(rows)) })).id;
  const stored = () => prisma.organizationOfficer.findMany({ where: { organizationId: church.id }, orderBy: { position: "asc" } });

  const first = await fetchList([officer("Clerk", "Sample Clerk"), officer("Elder", "Sample Elder")]);
  const review = await sync.reviewEadventistList(first);
  assert((await stored()).length === 0, "fetch and review write no officer");
  await refused(sync.saveEadventistList(first, user.id, "0".repeat(64)), "CHANGED");
  assert((await prisma.eadventistFetch.findUniqueOrThrow({ where: { id: first } })).status === "READY", "a refused save keeps the list");
  await sync.saveEadventistList(first, user.id, review.version);
  assert((await stored()).length === 2, "two officers saved");
  assert((await prisma.eadventistFetch.findUniqueOrThrow({ where: { id: first } })).payload === null, "a saved list is cleared");
  await refused(sync.saveEadventistList(first, user.id, review.version), "GONE");

  const replaced = await fetchList([officer("Clerk", "Sample Clerk")]);
  const second = await fetchList([officer("Clerk", "Sample Clerk", "clerk@example.test")]);
  await refused(sync.reviewEadventistList(replaced), "GONE");
  const next = await sync.reviewEadventistList(second);
  await sync.saveEadventistList(second, user.id, next.version);
  const after = await stored();
  assert(after.length === 1 && after[0]!.email === "clerk@example.test", "one updated, one removed");
  const audits = await prisma.auditLog.findMany({ where: { actorUserId: user.id } });
  assert(audits.length > 0 && !JSON.stringify(audits).includes("Sample Clerk"), "audit entries hold no names");

  const stale = await fetchList([officer("Clerk", "Sample Clerk")]);
  await sync.expireEadventistLists(new Date(Date.now() + 25 * 60 * 60 * 1000));
  const cleared = await prisma.eadventistFetch.findUniqueOrThrow({ where: { id: stale } });
  assert(cleared.status === "DISCARDED" && cleared.payload === null, "a day-old list is cleared");

  await prisma.eadventistFetch.deleteMany();
  const foreign = await fetchList([{ ...officer("Clerk", "Elsewhere Person"), eadventistId: "404" }]);
  await refused(sync.reviewEadventistList(foreign), "NO_MATCH");
  assert((await stored()).length === 1, "officers on file are untouched");

  // An older request that finishes last never replaces a newer list.
  const newest = await fetchList([officer("Clerk", "Sample Clerk")]);
  await prisma.eadventistFetch.updateMany({ where: { id: { not: newest } }, data: { requestedAt: new Date(0) } });
  const late = (await sync.fetchEadventistList("OFFICERS", user.id, { readers, now: new Date(clock - 60_000), fetchImpl: async () => new Response(JSON.stringify([officer("Elder", "Late Person")])) })).id;
  assert((await prisma.eadventistFetch.findUniqueOrThrow({ where: { id: late } })).status === "DISCARDED", "the late list is dropped");
  await sync.reviewEadventistList(newest);

  // Churches: the same review-then-save rules, through the import's own writer.
  const { parseEadventistCsv, EADVENTIST_HEADER } = await import("../modules/organizations/eadventist-import");
  const row: Record<string, string> = { OrganizationID: "9100", OrgCode: "ZZ9100", OrgName: "Fetched Church", OrgType: "Church", IsActive: "Y", StreetCity: "Sample Town", StreetState: "IA" };
  const csv = [EADVENTIST_HEADER.join(","), EADVENTIST_HEADER.map((column) => row[column] ?? "").join(",")].join("\n");
  const churchReaders = { ORGANIZATIONS: () => parseEadventistCsv(csv), OFFICERS: null };
  const churches = (await sync.fetchEadventistList("ORGANIZATIONS", user.id, { readers: churchReaders, fetchImpl: async () => new Response("{}") })).id;
  const churchReview = await sync.reviewEadventistList(churches);
  assert((await prisma.organization.count({ where: { eadventistId: "9100" } })) === 0, "church review writes nothing");
  await refused(sync.saveEadventistList(churches, user.id, "0".repeat(64)), "CHANGED");
  assert((await prisma.organization.count({ where: { eadventistId: "9100" } })) === 0, "a refused church save writes nothing");
  await sync.saveEadventistList(churches, user.id, churchReview.version);
  assert((await prisma.organization.count({ where: { eadventistId: "9100" } })) === 1, "the church is saved");
  await refused(sync.saveEadventistList(churches, user.id, churchReview.version), "GONE");

  console.log("eAdventist sync checks passed.");
  await prisma.$disconnect();
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      // The app's own client may still hold scratch connections; close them
      // first so dropping the database is quiet.
      const { getPrisma } = await import("../lib/prisma");
      await getPrisma().$disconnect().catch(() => undefined);
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`);
    } finally {
      await admin.$disconnect();
    }
  });
