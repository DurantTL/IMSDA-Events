import type { Prisma } from "@prisma/client";

export const personHonorKey = (personId: string, honorId: string) => `${personId}:${honorId}`;

/**
 * The per-person-and-honor lock: recording, voiding, removing, printing a
 * certificate and the Honors Weekend write-back all decide "what is current"
 * under it. Released when the transaction ends.
 */
export async function lockPersonHonor(tx: Prisma.TransactionClient, personId: string, honorId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`member-honor-entry:${personHonorKey(personId, honorId)}`}))`;
}
