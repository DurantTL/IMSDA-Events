import "server-only";

import type { Prisma } from "@prisma/client";

/** Serializes everything that decides who may see an event's photos, for the rest of the transaction. */
export function lockEventPhotos(tx: Prisma.TransactionClient, eventId: string) {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`event-photos:${eventId}`}, 0))`;
}
