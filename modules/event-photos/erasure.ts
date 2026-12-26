import "server-only";

import type { Prisma } from "@prisma/client";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { getPrisma } from "@/lib/prisma";
import { retirePhotoPost } from "@/modules/community/photo-posts";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deleteAsset, storageRoot } from "@/modules/events/asset-storage";
import { lockEventPhotos } from "@/modules/event-photos/lock";
import { samePerson } from "@/modules/event-photos/own-address";

/** The folder under the upload volume that holds event photo files. */
export const EVENT_PHOTO_PARTITION = "event-photos";
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * Marks a person's event photos for removal when they are anonymized (#314). Their linked accounts and the account at
 * their own address lose every event photo. An account reached only through a registration they hold (its contact
 * address, or photos uploaded against it) loses only the photos uploaded against those registrations, and is left
 * alone when its address is another person's. An account explicitly linked to someone else is left alone entirely. So
 * is an unlinked account whose address a held registration gives as the contact of someone with a different name (a
 * person record can carry a parent's address): where ownership is unclear, nothing is deleted.
 * Marked photos are hidden at once. Safe to repeat: the links and registrations outlive the cleared address.
 */
export async function markEventPhotosForRemoval(tx: Prisma.TransactionClient, personId: string) {
  const [person, links, users, held] = await Promise.all([
    tx.person.findUnique({ where: { id: personId }, select: { firstName: true, lastName: true, normalizedEmail: true } }),
    tx.attendeeAccountPersonLink.findMany({ where: { personId }, select: { accountId: true } }),
    tx.userPersonLink.findMany({ where: { personId }, select: { user: { select: { attendeeAccountId: true } } } }),
    tx.registration.findMany({ where: { accountHolderPersonId: personId }, select: { id: true, eventId: true, contactSnapshot: true } }),
  ]);
  const ownEmail = person?.normalizedEmail ?? null;
  const contacts = held.map((registration) => (registration.contactSnapshot ?? {}) as { email?: unknown; firstName?: unknown; lastName?: unknown });
  const emailOf = (contact: (typeof contacts)[number]) => (typeof contact.email === "string" ? contact.email.trim().toLowerCase() : "");
  const contactEmails = contacts.map(emailOf).filter((email) => email !== "");
  // Addresses a held registration gives to a contact who is not this person. A contact with no name of its own is them.
  const someoneElses = new Set(contacts.filter((contact) => {
    const name = { firstName: String(contact.firstName ?? ""), lastName: String(contact.lastName ?? "") };
    return person !== null && `${name.firstName}${name.lastName}`.trim() !== "" && !samePerson(name, person);
  }).map(emailOf));
  const registrationIds = held.map((registration) => registration.id);
  const [accounts, uploads] = await Promise.all([
    tx.attendeeAccount.findMany({
      where: { email: { in: [...contactEmails, ...(ownEmail ? [ownEmail] : [])] } },
      select: { id: true, email: true },
    }),
    tx.eventPhoto.findMany({
      where: { uploaderAccountId: { not: null }, uploaderRegistrationIds: { hasSome: registrationIds } },
      distinct: ["uploaderAccountId"],
      select: { uploaderAccountId: true },
    }),
  ]);
  const linked = new Set([
    ...links.map((link) => link.accountId),
    ...users.map((link) => link.user.attendeeAccountId),
  ].filter((id): id is string => Boolean(id)));
  const atOwnAddress = accounts.filter((account) => account.email === ownEmail).map((account) => account.id);
  const atContactAddress = accounts.map((account) => account.id);
  const through = [...new Set([...atContactAddress, ...uploads.map((photo) => photo.uploaderAccountId!)])];

  // Accounts that are someone else's.
  const candidates = [...new Set([...atOwnAddress, ...through])];
  const [otherAccountLinks, otherStaffLinks, candidateAccounts] = await Promise.all([
    tx.attendeeAccountPersonLink.findMany({ where: { accountId: { in: candidates }, personId: { not: personId } }, select: { accountId: true } }),
    tx.userPersonLink.findMany({
      where: { personId: { not: personId }, user: { attendeeAccountId: { in: candidates } } },
      select: { user: { select: { attendeeAccountId: true } } },
    }),
    tx.attendeeAccount.findMany({ where: { id: { in: candidates } }, select: { id: true, email: true } }),
  ]);
  const linkedElsewhere = new Set([
    ...otherAccountLinks.map((link) => link.accountId),
    ...otherStaffLinks.map((link) => link.user.attendeeAccountId),
  ]);
  const namedForAnother = new Set(candidateAccounts.filter((account) => someoneElses.has(account.email)).map((account) => account.id));
  const otherPeople = new Set((await tx.person.findMany({
    where: { id: { not: personId }, normalizedEmail: { in: candidateAccounts.map((account) => account.email) } },
    select: { normalizedEmail: true },
  })).map((other) => other.normalizedEmail));
  const atAnothersAddress = new Set(candidateAccounts.filter((account) => otherPeople.has(account.email)).map((account) => account.id));

  const own = [...new Set([...linked, ...atOwnAddress.filter((id) => !linkedElsewhere.has(id) && !namedForAnother.has(id))])];
  const reached = through.filter((id) => !own.includes(id) && !linkedElsewhere.has(id) && !atAnothersAddress.has(id) && !namedForAnother.has(id));
  if (own.length === 0 && reached.length === 0) return;

  const theirs = {
    removalRequiredAt: null,
    OR: [
      { uploaderAccountId: { in: own } },
      { uploaderAccountId: { in: reached }, uploaderRegistrationIds: { hasSome: registrationIds } },
    ],
  } satisfies Prisma.EventPhotoWhereInput;
  // The same lock an upload or a staff decision takes, one event at a time in a fixed order.
  const events = await tx.eventPhoto.findMany({ where: theirs, distinct: ["eventId"], select: { eventId: true } });
  for (const eventId of events.map((photo) => photo.eventId).sort()) await lockEventPhotos(tx, eventId);
  await tx.eventPhotoTakedown.updateMany({
    where: { reporterAccountId: { in: [...own, ...reached.filter((id) => atContactAddress.includes(id))] } },
    data: { detail: null },
  });
  await tx.eventPhoto.updateMany({ where: theirs, data: { removalRequiredAt: new Date() } });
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
          await retirePhotoPost(tx, photo.id, { author: false });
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
