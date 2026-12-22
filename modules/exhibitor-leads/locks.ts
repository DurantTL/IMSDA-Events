import type { Prisma } from "@prisma/client";

/** Sharing a card and anonymizing its owner take turns: one transaction-scoped lock per account, in id order. */
export async function lockExhibitorShareAccounts(tx: Prisma.TransactionClient, accountIds: readonly string[]) {
  for (const accountId of [...new Set(accountIds)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`exhibitor-share:${accountId}`}, 0))`;
  }
}
