import "server-only";

import type { Prisma } from "@prisma/client";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deleteAsset, storageRoot } from "@/modules/events/asset-storage";

/** The folder under the upload volume that holds event photo files. */
export const EVENT_PHOTO_PARTITION = "event-photos";
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * Marks a person's event photos for removal when they are anonymized (#314): those of their linked accounts and their
 * own address, and those uploaded against registrations they hold or with those registrations' contact addresses. An
 * account found only through a registration is left alone when it is linked to a different person. Marked photos are
 * hidden at once. Safe to repeat: the links and registrations outlive the cleared address.
 */
export async function markEventPhotosForRemoval(tx: Prisma.TransactionClient, personId: string) {
  const [person, links, users, held] = await Promise.all([
    tx.person.findUnique({ where: { id: personId }, select: { normalizedEmail: true } }),
    tx.attendeeAccountPersonLink.findMany({ where: { personId }, select: { accountId: true } }),
    tx.userPersonLink.findMany({ where: { personId }, select: { user: { select: { attendeeAccountId: true } } } }),
    tx.registration.findMany({ where: { accountHolderPersonId: personId }, select: { id: true, contactSnapshot: true } }),
  ]);
  const contactEmails = held
    .map((registration) => (registration.contactSnapshot as { email?: unknown } | null)?.email)
    .filter((email): email is string => typeof email === "string" && email.trim() !== "")
    .map((email) => email.trim().toLowerCase());
  const accounts = await tx.attendeeAccount.findMany({
    where: { email: { in: [...contactEmails, ...(person?.normalizedEmail ? [person.normalizedEmail] : [])] } },
    select: { id: true, email: true },
  });
  const own = new Set([
    ...links.map((link) => link.accountId),
    ...users.map((link) => link.user.attendeeAccountId),
    ...accounts.filter((account) => account.email === person?.normalizedEmail).map((account) => account.id),
  ].filter((id): id is string => Boolean(id)));
  const registrationIds = held.map((registration) => registration.id);
  const found = await tx.eventPhoto.findMany({
    where: { uploaderAccountId: { not: null }, uploaderRegistrationIds: { hasSome: registrationIds } },
    distinct: ["uploaderAccountId"],
    select: { uploaderAccountId: true },
  });
  const through = [...accounts.map((account) => account.id), ...found.map((photo) => photo.uploaderAccountId!)];
  const others = new Set((await tx.attendeeAccountPersonLink.findMany({
    where: { accountId: { in: through }, personId: { not: personId } },
    select: { accountId: true },
  })).map((link) => link.accountId));
  const accountIds = [...new Set([...own, ...through.filter((id) => !others.has(id))])];
  if (accountIds.length === 0) return;
  await tx.eventPhotoTakedown.updateMany({ where: { reporterAccountId: { in: accountIds } }, data: { detail: null } });
  await tx.eventPhoto.updateMany({
    where: { uploaderAccountId: { in: accountIds }, removalRequiredAt: null },
    data: { removalRequiredAt: new Date() },
  });
}

/**
 * Deletes marked photos and their files. A failure is only logged, so it never fails the anonymization; the row stays
 * marked and the scheduled sweep tries again.
 */
export async function removeMarkedEventPhotos() {
  let deleted = 0;
  let remaining = 0;
  try {
    const prisma = getPrisma();
    const photos = await prisma.eventPhoto.findMany({
      where: { removalRequiredAt: { not: null } },
      take: 500,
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
        deleted += 1;
      } catch (error) {
        remaining += 1;
        logError("Could not remove an event photo after anonymization", error);
      }
    }
  } catch (error) {
    logError("Could not remove event photos after anonymization", error);
  }
  return { deleted, remaining };
}

/**
 * Deletes stored files that no photo row points to: what a failed delete or an interrupted upload leaves behind. A file
 * younger than a day is left, since an upload writes its files before its row.
 */
export async function deleteOrphanedEventPhotoFiles() {
  const directory = path.join(/*turbopackIgnore: true*/ storageRoot(), EVENT_PHOTO_PARTITION);
  let names: string[];
  try {
    names = await readdir(/*turbopackIgnore: true*/ directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") logError("Could not list stored event photo files", error);
    return 0;
  }
  let deleted = 0;
  for (let index = 0; index < names.length; index += 500) {
    const keys = names.slice(index, index + 500).map((name) => path.join(/*turbopackIgnore: true*/ EVENT_PHOTO_PARTITION, name));
    const rows = await getPrisma().eventPhoto.findMany({
      where: { OR: [{ storageKey: { in: keys } }, { thumbStorageKey: { in: keys } }] },
      select: { storageKey: true, thumbStorageKey: true },
    });
    const referenced = new Set(rows.flatMap((row) => [row.storageKey, row.thumbStorageKey]));
    for (const key of keys) {
      if (referenced.has(key)) continue;
      try {
        const file = await stat(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ storageRoot(), key));
        if (Date.now() - file.mtimeMs < ORPHAN_GRACE_MS) continue;
        await deleteAsset(key);
        deleted += 1;
      } catch (error) {
        logError("Could not delete an unreferenced event photo file", error);
      }
    }
  }
  return deleted;
}
