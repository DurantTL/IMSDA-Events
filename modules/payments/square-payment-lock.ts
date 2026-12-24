import type { Prisma } from "@prisma/client";

/**
 * Queues every transaction that records money for one Square payment id (webhook, checkout, staff and station matching),
 * so only one of them runs its "already recorded" checks at a time. Held until the transaction ends. Take it before any
 * row lock, so all of them lock in the same order.
 */
export async function lockSquarePayment(tx: Pick<Prisma.TransactionClient, "$executeRaw">, providerPaymentId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`square-payment:${providerPaymentId}`}, 0))`;
}
