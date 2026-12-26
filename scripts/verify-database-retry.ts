/**
 * Closes the app's own database connections from a second client, as a database restart does, and checks that a read
 * still succeeds while a read inside a transaction fails at once. Run with `npm run test:database-retry`.
 */
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { isConnectionError } from "@/lib/database-retry";
import { getPrisma } from "@/lib/prisma";

const applicationName = "verify-database-retry";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname), "this check closes connections: run it on a local database only");
  const other = new PrismaClient({ log: [] });
  // Name this run's connections so only they are closed, never another program's.
  url.searchParams.set("application_name", applicationName);
  process.env.DATABASE_URL = url.toString();
  const app = getPrisma();
  const closeAppConnections = () => other.$queryRaw`
    SELECT pg_terminate_backend(pid)::text FROM pg_stat_activity
    WHERE datname = current_database() AND application_name = ${applicationName} AND pid <> pg_backend_pid()`;

  try {
    await app.event.count();

    await closeAppConnections();
    await app.organization.findMany({ take: 1 });
    console.log("ok: a read succeeds after its connection was closed");

    const started = Date.now();
    await assert.rejects(app.$transaction(async (tx) => {
      await tx.event.count();
      await closeAppConnections();
      await tx.organization.findMany({ take: 1 });
    }), (error) => isConnectionError(error));
    assert.ok(Date.now() - started < 3_000, "a read inside a transaction must not be repeated");
    console.log("ok: a read inside a transaction fails at once");
  } finally {
    await other.$disconnect();
    await app.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
