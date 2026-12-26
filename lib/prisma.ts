import { PrismaClient } from "@prisma/client";
import { createReadRetry } from "@/lib/database-retry";
import { getServerEnv } from "@/lib/env";
import { logInfo } from "@/lib/logger";
import { withClubsAdministratorMarker } from "@/modules/audit/clubs-administrator-marker";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * The app's database client. Every audit row written through it, in a transaction or not, gets the Clubs Administrator
 * marker when it applies (#1643, `modules/audit/clubs-administrator-marker.ts`). The marker makes no database query: it
 * reads what the permission lookup recorded for the request, so it never needs a second pool connection inside a
 * caller's transaction. The extended client is typed as `PrismaClient` for the rest of the app: the extensions change what
 * two writes store and how a lost connection is handled on reads, but `$on` and `$use` are not available on an extended client, so code must not call them.
 * A single read that hits a short database pause waits and tries again (`lib/database-retry.ts`).
 */
function createClient(): PrismaClient {
  const base = new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
  const retryRead = createReadRetry({
    onRecovered: (attempts, waitedMs) => logInfo("A database read succeeded after waiting for the database.", { attempts, waitedMs }),
  });
  return base.$extends({
    query: {
      $allModels: {
        async $allOperations(params) {
          // Prisma does not type it, but it says whether this query belongs to a transaction.
          const { __internalParams: internal } = params as { __internalParams?: { transaction?: unknown } };
          // If an upgrade ever removes that field, treat every query as part of a transaction, so nothing is repeated.
          const inTransaction = !internal || internal.transaction !== undefined;
          if (process.env.DATABASE_READ_RETRY === "off") return params.query(params.args);
          return retryRead(params.operation, inTransaction, () => params.query(params.args));
        },
      },
      auditLog: {
        async create({ args, query }) {
          return query({ ...args, data: withClubsAdministratorMarker(args.data) });
        },
        async createMany({ args, query }) {
          return query({ ...args, data: Array.isArray(args.data) ? args.data.map((row) => withClubsAdministratorMarker(row)) : withClubsAdministratorMarker(args.data) });
        },
      },
    },
  }) as unknown as PrismaClient;
}

export function getPrisma(): PrismaClient {
  getServerEnv();

  if (!globalForPrisma.prisma) {
    globalForPrisma.prisma = createClient();
  }

  return globalForPrisma.prisma;
}
