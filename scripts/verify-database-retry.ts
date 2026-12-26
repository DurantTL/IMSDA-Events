/**
 * Closes the app's own database connections from a second client, as a database restart does, and checks that a read
 * still succeeds while a read inside a transaction fails at once. Run with `npm run test:database-retry`.
 */
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";

async function main() {
  const app = getPrisma();
  const other = new PrismaClient({ log: [] });
  const closeAppConnections = () => other.$queryRaw`
    SELECT pg_terminate_backend(pid)::text FROM pg_stat_activity
    WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()`;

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
    }));
    assert.ok(Date.now() - started < 5_000, "a read inside a transaction must not be repeated");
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
