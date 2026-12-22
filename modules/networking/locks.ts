import type { Prisma } from "@prisma/client";

/** Serializes everything that changes what is true between people: one transaction-scoped lock per account, in id order. */
export async function lockNetworkingAccounts(tx: Prisma.TransactionClient, accountIds: readonly string[]) {
  for (const accountId of [...new Set(accountIds)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`networking:${accountId}`}, 0))`;
  }
}
