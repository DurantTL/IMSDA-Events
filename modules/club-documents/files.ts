import "server-only";

import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { deleteAsset } from "@/modules/events/asset-storage";

/**
 * Stored-file cleanup for club documents (#1708), for a caller that deletes a club's rows itself (deleting a club). The keys
 * are read inside the deleting transaction and the files are deleted after it commits, so a rolled-back deletion leaves them.
 */
export async function clubDocumentFileKeys(tx: Prisma.TransactionClient, organizationId: string): Promise<string[]> {
  const rows = await tx.clubDocument.findMany({ where: { organizationId }, select: { storageKey: true } });
  return rows.map((row) => row.storageKey);
}

export async function deleteClubDocumentFilesQuietly(keys: readonly string[]) {
  for (const key of keys) {
    try {
      await deleteAsset(key);
    } catch (error) {
      logError("Could not delete a stored club document file of a deleted club", error);
    }
  }
}
