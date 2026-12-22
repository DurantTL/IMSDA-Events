import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deleteAsset } from "@/modules/events/asset-storage";

/**
 * Deletes a person's event photos when the person is anonymized (#314). The accounts are found before anonymizing,
 * while the person still has an email address; both steps only log a failure, so they never fail the anonymization.
 */
export async function eventPhotoAccountIdsForPerson(personId: string): Promise<string[]> {
  try {
    const prisma = getPrisma();
    const [person, links, users] = await Promise.all([
      prisma.person.findUnique({ where: { id: personId }, select: { normalizedEmail: true } }),
      prisma.attendeeAccountPersonLink.findMany({ where: { personId }, select: { accountId: true } }),
      prisma.userPersonLink.findMany({ where: { personId }, select: { user: { select: { attendeeAccountId: true } } } }),
    ]);
    const byEmail = person?.normalizedEmail
      ? await prisma.attendeeAccount.findUnique({ where: { email: person.normalizedEmail }, select: { id: true } })
      : null;
    return [...new Set([
      ...links.map((link) => link.accountId),
      ...users.map((link) => link.user.attendeeAccountId),
      byEmail?.id,
    ].filter((id): id is string => Boolean(id)))];
  } catch (error) {
    logError("Could not look up event photos for anonymization", error);
    return [];
  }
}

export async function removeEventPhotosForAccounts(accountIds: string[]) {
  if (accountIds.length === 0) return;
  try {
    const prisma = getPrisma();
    await prisma.eventPhotoTakedown.updateMany({ where: { reporterAccountId: { in: accountIds } }, data: { detail: null } });
    const photos = await prisma.eventPhoto.findMany({
      where: { uploaderAccountId: { in: accountIds } },
      select: { id: true, eventId: true, storageKey: true, thumbStorageKey: true },
    });
    for (const photo of photos) {
      try {
        if (photo.storageKey) await deleteAsset(photo.storageKey);
        if (photo.thumbStorageKey) await deleteAsset(photo.thumbStorageKey);
        await prisma.$transaction(async (tx) => {
          const removed = await tx.eventPhoto.deleteMany({ where: { id: photo.id } });
          if (removed.count === 0) return;
          await writeAuditLog({
            eventId: photo.eventId,
            action: "EVENT_PHOTO_REMOVED_ON_ANONYMIZATION",
            entityType: "EventPhoto",
            entityId: photo.id,
            summary: "Deleted an event photo because its uploader was anonymized.",
          }, tx);
        });
      } catch (error) {
        logError("Could not remove an event photo after anonymization", error);
      }
    }
  } catch (error) {
    logError("Could not remove event photos after anonymization", error);
  }
}
