import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deleteAsset, writeStoredFile } from "@/modules/events/asset-storage";
import { deleteOrphanedEventPhotoFiles, EVENT_PHOTO_PARTITION, removeMarkedEventPhotos } from "@/modules/event-photos/erasure";
import { accountIsKnownMinor } from "@/modules/event-photos/age";
import {
  attendeePhotoEvent,
  eventPhotosEnabled,
  photoHelpEmail,
  requireRegisteredPhotoViewer,
  type PhotoAccount,
} from "@/modules/event-photos/access";
import { permittedChildren, withdrawEndedPhotoPermissions } from "@/modules/event-photos/consent";
import { lockEventPhotos } from "@/modules/event-photos/lock";
import {
  EVENT_PHOTO_RETENTION_DAYS,
  MAX_EVENT_PHOTOS_PER_PERSON,
  type EventPhotoChildrenChoice,
  type EventPhotoUploadFields,
  type eventPhotoTakedownReasons,
} from "@/modules/event-photos/domain";
import { createPhotoPost, publishPhotoPost, removePhotoPost, requirePhotoPosting } from "@/modules/community/repository";
import { quietly, recheckPhotoAward, recheckPostAward, syncCommunityActivity } from "@/modules/community/points";
import { retirePhotoPost } from "@/modules/community/photo-posts";
import { eventPhotoState, visibleToAttendees, type EventPhotoState } from "@/modules/event-photos/visibility";
import { eventPhotoNotFound, EventPhotoRequestError } from "@/modules/event-photos/errors";
import { processEventPhoto } from "@/modules/event-photos/processing";
import { eventPhotoScanner } from "@/modules/event-photos/scan";
import { OWN_CHILDREN_PERMISSION_VERSION } from "@/modules/event-photos/wording";

/**
 * Attendee event photos (#314, docs/decisions/0023). Another attendee sees a photo only while it is approved, has no
 * open takedown request and is not waiting for a permission re-check (visibility.ts). Outside this module only the
 * community reads them, for posts that carry a photo and by those same rules. They are not in exports, emails or public
 * pages. Audit entries carry ids and choices, never captions, request
 * details, file names, paths or image bytes.
 */

async function deleteFilesQuietly(keys: Array<string | null | undefined>) {
  for (const key of keys) {
    if (!key) continue;
    try {
      await deleteAsset(key);
    } catch (error) {
      logError("Could not delete a stored event photo file", error);
    }
  }
}

function countedPhotos(eventId: string, accountId: string): Prisma.EventPhotoWhereInput {
  return { eventId, uploaderAccountId: accountId, status: { not: "REJECTED" } };
}

function limitReached() {
  return new EventPhotoRequestError("LIMIT_REACHED", `You can share up to ${MAX_EVENT_PHOTOS_PER_PERSON} photos for one event. Delete one to add another.`);
}

export async function uploadEventPhoto(account: PhotoAccount, eventId: string, fields: EventPhotoUploadFields, bytes: Uint8Array) {
  const { event, registrationIds } = await requireRegisteredPhotoViewer(account, eventId);
  if (await accountIsKnownMinor(account)) {
    throw new EventPhotoRequestError("UNDER_18", "Only adults can share photos.");
  }
  if ((await getPrisma().eventPhoto.count({ where: countedPhotos(event.id, account.id) })) >= MAX_EVENT_PHOTOS_PER_PERSON) {
    throw limitReached();
  }
  // A photo shared from the community also becomes a post there, so the community's posting rules apply first.
  const posting = fields.shareToCommunity ? await requirePhotoPosting(account, event.id) : null;
  // Reads the type from the bytes and refuses what is not a photo before anything else looks at it.
  const processed = await processEventPhoto(bytes);
  if ((await eventPhotoScanner.scan({ bytes, contentType: "image/webp" })) === "REJECTED") {
    throw new EventPhotoRequestError("FILE_REJECTED", "That file could not be accepted.");
  }
  const written: string[] = [];
  try {
    const full = await writeStoredFile(EVENT_PHOTO_PARTITION, "webp", processed.full.bytes);
    written.push(full.storageKey);
    const thumb = await writeStoredFile(EVENT_PHOTO_PARTITION, "webp", processed.thumb.bytes);
    written.push(thumb.storageKey);
    return await getPrisma().$transaction(async (tx) => {
      await lockEventPhotos(tx, event.id);
      if ((await tx.eventPhoto.count({ where: countedPhotos(event.id, account.id) })) >= MAX_EVENT_PHOTOS_PER_PERSON) {
        throw limitReached();
      }
      const photo = await tx.eventPhoto.create({
        data: {
          eventId: event.id,
          uploaderAccountId: account.id,
          uploaderRegistrationIds: registrationIds,
          childrenShown: fields.childrenShown,
          caption: fields.caption,
          storageKey: full.storageKey,
          thumbStorageKey: thumb.storageKey,
          byteSize: full.byteSize,
          width: processed.full.width,
          height: processed.full.height,
          adultConfirmedAt: new Date(),
          permissionWordingVersion: fields.childrenShown === "OWN_ONLY" ? OWN_CHILDREN_PERMISSION_VERSION : null,
        },
        select: { id: true },
      });
      if (posting) {
        await createPhotoPost(tx, account, event.id, { photoId: photo.id, body: fields.caption, conductVersion: posting.conductVersion });
      }
      await writeAuditLog({
        eventId: event.id,
        action: "EVENT_PHOTO_UPLOADED",
        entityType: "EventPhoto",
        entityId: photo.id,
        summary: "An attendee shared an event photo for review.",
        metadata: { attendeeAccountId: account.id, childrenShown: fields.childrenShown },
      }, tx);
      return photo;
    });
  } catch (error) {
    await deleteFilesQuietly(written);
    throw error;
  }
}

export type AttendeeEventPhoto = {
  id: string;
  caption: string;
  uploaderName: string;
  createdAt: string;
};

export type OwnEventPhoto = AttendeeEventPhoto & {
  childrenShown: EventPhotoChildrenChoice;
  state: EventPhotoState;
};

const attendeeSelect = {
  id: true,
  caption: true,
  createdAt: true,
  uploader: { select: { displayName: true } },
} satisfies Prisma.EventPhotoSelect;

function attendeeRecord(photo: { id: string; caption: string; createdAt: Date; uploader: { displayName: string } | null }): AttendeeEventPhoto {
  return { id: photo.id, caption: photo.caption, uploaderName: photo.uploader?.displayName ?? "An attendee", createdAt: photo.createdAt.toISOString() };
}

/** The attendee photo page. Null when there is nothing this account may see: module off, or not registered and no photos of its own. */
export async function getAttendeePhotoPage(account: PhotoAccount, eventSlug: string) {
  let access;
  try {
    access = await attendeePhotoEvent(account, { slug: eventSlug });
  } catch (error) {
    if (error instanceof EventPhotoRequestError && error.code === "NOT_FOUND") return null;
    throw error;
  }
  await withdrawEndedPhotoPermissions(access.event.id);
  const registered = access.registrationIds.length > 0;
  const own = await getPrisma().eventPhoto.findMany({
    where: { eventId: access.event.id, uploaderAccountId: account.id, removalRequiredAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      ...attendeeSelect,
      childrenShown: true,
      status: true,
      recheckRequiredAt: true,
      takedowns: { where: { status: "OPEN" }, select: { id: true } },
    },
  });
  if (!registered && own.length === 0) return null;
  const shared = registered
    ? await getPrisma().eventPhoto.findMany({
        where: { eventId: access.event.id, ...visibleToAttendees, NOT: { uploaderAccountId: account.id } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: attendeeSelect,
      })
    : [];
  const mine: OwnEventPhoto[] = own.map((photo) => ({
    ...attendeeRecord(photo),
    childrenShown: photo.childrenShown,
    state: eventPhotoState(photo),
  }));
  return {
    event: { id: access.event.id, slug: access.event.slug, name: access.event.name },
    helpEmail: await photoHelpEmail(access.event.helpEmail),
    canUpload: registered && !(await accountIsKnownMinor(account)),
    registered,
    mine,
    shared: shared.map(attendeeRecord),
  };
}

/** The file an attendee may load: their own, or one visible to people registered for the event. */
export async function attendeePhotoFile(account: PhotoAccount, eventId: string, photoId: string, size: "thumb" | "full") {
  const { event, registrationIds } = await attendeePhotoEvent(account, { id: eventId });
  await withdrawEndedPhotoPermissions(event.id);
  const photo = await getPrisma().eventPhoto.findFirst({
    where: {
      id: photoId,
      eventId: event.id,
      removalRequiredAt: null,
      OR: [
        { uploaderAccountId: account.id },
        ...(registrationIds.length > 0 ? [visibleToAttendees] : []),
      ],
    },
    select: { storageKey: true, thumbStorageKey: true },
  });
  const key = size === "thumb" ? photo?.thumbStorageKey : photo?.storageKey;
  if (!key) throw eventPhotoNotFound();
  return key;
}

/**
 * The uploader removes their own photo, at any time: no registration or module check, so turning the module off or
 * cancelling never traps a photo. The row goes first, so the photo disappears even if a file cannot be removed.
 */
export async function deleteOwnEventPhoto(account: PhotoAccount, eventId: string, photoId: string) {
  const keys = await getPrisma().$transaction(async (tx) => {
    await lockEventPhotos(tx, eventId);
    const photo = await tx.eventPhoto.findFirst({
      where: { id: photoId, eventId, uploaderAccountId: account.id },
      select: { id: true, storageKey: true, thumbStorageKey: true },
    });
    if (!photo) throw eventPhotoNotFound();
    await retirePhotoPost(tx, photo.id, "AUTHOR");
    await tx.eventPhoto.delete({ where: { id: photo.id } });
    await writeAuditLog({
      eventId,
      action: "EVENT_PHOTO_DELETED_BY_UPLOADER",
      entityType: "EventPhoto",
      entityId: photo.id,
      summary: "An attendee deleted their own event photo.",
      metadata: { attendeeAccountId: account.id },
    }, tx);
    return [photo.storageKey, photo.thumbStorageKey];
  });
  await deleteFilesQuietly(keys);
}

/** Any registered attendee asks for a shared photo to be taken down. The photo is hidden from that moment. */
export async function requestEventPhotoTakedown(
  account: PhotoAccount,
  eventId: string,
  photoId: string,
  input: { reason: (typeof eventPhotoTakedownReasons)[number]; detail?: string },
) {
  const { event } = await requireRegisteredPhotoViewer(account, eventId);
  await withdrawEndedPhotoPermissions(event.id);
  await getPrisma().$transaction(async (tx) => {
    await lockEventPhotos(tx, event.id);
    const earlier = await tx.eventPhotoTakedown.findFirst({
      // A closed request does not stop a new one: the photo may have changed hands or circumstances since.
      where: { photoId, eventId: event.id, reporterAccountId: account.id, status: "OPEN" },
      select: { id: true },
    });
    if (earlier) throw new EventPhotoRequestError("ALREADY_REQUESTED", "You already asked about this photo. Event staff have your request.");
    const photo = await tx.eventPhoto.findFirst({ where: { id: photoId, eventId: event.id, ...visibleToAttendees }, select: { id: true } });
    if (!photo) throw eventPhotoNotFound();
    const takedown = await tx.eventPhotoTakedown.create({
      data: { eventId: event.id, photoId: photo.id, reporterAccountId: account.id, reason: input.reason, detail: input.detail || null },
      select: { id: true },
    });
    await writeAuditLog({
      eventId: event.id,
      action: "EVENT_PHOTO_TAKEDOWN_REQUESTED",
      entityType: "EventPhoto",
      entityId: photo.id,
      summary: "A takedown request hid an event photo until staff decide.",
      metadata: { attendeeAccountId: account.id, takedownId: takedown.id, reason: input.reason },
    }, tx);
  });
}

/* Staff: the caller has already required MANAGE_COMMUNICATIONS for the event. */

const staffSelect = {
  id: true,
  caption: true,
  childrenShown: true,
  status: true,
  createdAt: true,
  recheckRequiredAt: true,
  uploader: { select: { displayName: true, email: true } },
  takedowns: {
    where: { status: "OPEN" },
    orderBy: { createdAt: "asc" },
    select: { id: true, reason: true, detail: true, createdAt: true, reporter: { select: { displayName: true, email: true } } },
  },
} satisfies Prisma.EventPhotoSelect;

function staffRecord(photo: Prisma.EventPhotoGetPayload<{ select: typeof staffSelect }>) {
  return {
    id: photo.id,
    caption: photo.caption,
    childrenShown: photo.childrenShown,
    status: photo.status,
    createdAt: photo.createdAt.toISOString(),
    needsRecheck: photo.recheckRequiredAt !== null,
    uploaderName: photo.uploader?.displayName ?? "A removed account",
    uploaderEmail: photo.uploader?.email ?? "",
    takedowns: photo.takedowns.map((takedown) => ({
      id: takedown.id,
      reason: takedown.reason,
      detail: takedown.detail,
      createdAt: takedown.createdAt.toISOString(),
      reporterName: takedown.reporter?.displayName ?? "A removed account",
      reporterEmail: takedown.reporter?.email ?? "",
    })),
  };
}

export type StaffEventPhoto = ReturnType<typeof staffRecord>;

/** The staff queue, or null when the module is off. Takedown requests first, then re-checks, then new photos. */
export async function getStaffEventPhotos(eventId: string) {
  if (!(await eventPhotosEnabled(eventId))) return null;
  await withdrawEndedPhotoPermissions(eventId);
  // Read before the list of children, so a No that arrives in between is counted as newer.
  const withdrawalsSeen = await getPrisma().eventPhotoConsent.count({ where: { eventId, granted: false } });
  const list = (where: Prisma.EventPhotoWhereInput, take?: number, newestFirst = false) => getPrisma().eventPhoto.findMany({
    where: { eventId, removalRequiredAt: null, ...where },
    orderBy: [{ createdAt: newestFirst ? "desc" : "asc" }, { id: "asc" }],
    take,
    select: staffSelect,
  });
  const openTakedown = { some: { status: "OPEN" } } satisfies Prisma.EventPhotoTakedownListRelationFilter;
  const [takedowns, recheck, pending, approved, pendingCount, children] = await Promise.all([
    list({ takedowns: openTakedown }, 100),
    list({ status: "APPROVED", recheckRequiredAt: { not: null }, takedowns: { none: { status: "OPEN" } } }, 100),
    list({ status: "PENDING" }, 50),
    list({ status: "APPROVED", recheckRequiredAt: null, takedowns: { none: { status: "OPEN" } } }, undefined, true),
    getPrisma().eventPhoto.count({ where: { eventId, status: "PENDING", removalRequiredAt: null } }),
    permittedChildren(eventId),
  ]);
  return {
    eventId,
    withdrawalsSeen,
    pendingCount,
    permittedChildren: children.map((child) => child.name),
    takedowns: takedowns.map(staffRecord),
    recheck: recheck.map(staffRecord),
    pending: pending.map(staffRecord),
    approved: approved.map(staffRecord),
  };
}

export type StaffEventPhotoQueue = NonNullable<Awaited<ReturnType<typeof getStaffEventPhotos>>>;

export async function staffEventPhotoFile(eventId: string, photoId: string, size: "thumb" | "full") {
  if (!(await eventPhotosEnabled(eventId))) throw eventPhotoNotFound();
  const photo = await getPrisma().eventPhoto.findFirst({
    where: { id: photoId, eventId, removalRequiredAt: null },
    select: { storageKey: true, thumbStorageKey: true },
  });
  const key = size === "thumb" ? photo?.thumbStorageKey : photo?.storageKey;
  if (!key) throw eventPhotoNotFound();
  return key;
}

async function staffTransaction<T>(eventId: string, run: (tx: Prisma.TransactionClient) => Promise<T>) {
  if (!(await eventPhotosEnabled(eventId))) throw eventPhotoNotFound();
  return getPrisma().$transaction(async (tx) => {
    await lockEventPhotos(tx, eventId);
    return run(tx);
  });
}

export async function approveEventPhoto(
  eventId: string,
  actorUserId: string,
  input: { photoId: string; childrenConfirmed: boolean; withdrawalsSeen: number },
) {
  if (!(await eventPhotosEnabled(eventId))) throw eventPhotoNotFound();
  await withdrawEndedPhotoPermissions(eventId);
  const uploaderId = await staffTransaction(eventId, async (tx) => {
    const photo = await tx.eventPhoto.findFirst({
      where: {
        id: input.photoId,
        eventId,
        storageKey: { not: null },
        removalRequiredAt: null,
        OR: [{ status: "PENDING" }, { status: "APPROVED", recheckRequiredAt: { not: null } }],
      },
      select: { id: true, childrenShown: true, status: true, uploaderAccountId: true },
    });
    if (!photo) throw eventPhotoNotFound();
    const showsChildren = photo.childrenShown !== "NONE";
    if (showsChildren) {
      if (!input.childrenConfirmed) {
        throw new EventPhotoRequestError("CHILDREN_NOT_CONFIRMED", "Confirm that every child shown has permission, or do not approve the photo.");
      }
      // Answers are only ever added, under this lock, so a changed count is a No this staff page has not seen.
      const withdrawals = await tx.eventPhotoConsent.count({ where: { eventId, granted: false } });
      if (withdrawals !== input.withdrawalsSeen) {
        throw new EventPhotoRequestError("PERMISSIONS_CHANGED", "A parent changed an answer. Reload the page and check the photo again.");
      }
    }
    const now = new Date();
    await tx.eventPhoto.update({
      where: { id: photo.id },
      data: {
        status: "APPROVED",
        decidedByUserId: actorUserId,
        decidedAt: now,
        childrenConfirmedAt: showsChildren ? now : null,
        recheckRequiredAt: null,
      },
    });
    // The community post, if the photo has one, appears from its first approval.
    if (photo.status === "PENDING") await publishPhotoPost(tx, eventId, photo.id, now);
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "EVENT_PHOTO_APPROVED",
      entityType: "EventPhoto",
      entityId: photo.id,
      summary: "Approved an event photo.",
      metadata: { childrenShown: photo.childrenShown, childrenConfirmed: showsChildren },
    }, tx);
    return photo.uploaderAccountId;
  });
  if (uploaderId) await quietly(() => syncCommunityActivity({ accountId: uploaderId }));
}

/** A photo that is not approved loses its files at once; the uploader sees that it was not approved. */
export async function rejectEventPhoto(eventId: string, actorUserId: string, photoId: string) {
  const keys = await staffTransaction(eventId, async (tx) => {
    const photo = await tx.eventPhoto.findFirst({
      where: { id: photoId, eventId, status: "PENDING" },
      select: { id: true, storageKey: true, thumbStorageKey: true },
    });
    if (!photo) throw eventPhotoNotFound();
    await tx.eventPhoto.update({
      where: { id: photo.id },
      data: { status: "REJECTED", decidedByUserId: actorUserId, decidedAt: new Date(), storageKey: null, thumbStorageKey: null },
    });
    await removePhotoPost(tx, photo.id);
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "EVENT_PHOTO_REJECTED",
      entityType: "EventPhoto",
      entityId: photo.id,
      summary: "Did not approve an event photo and deleted its files.",
    }, tx);
    return [photo.storageKey, photo.thumbStorageKey];
  });
  await deleteFilesQuietly(keys);
}

/** Staff take a photo down for good: the way to uphold a takedown request. */
export async function removeEventPhoto(eventId: string, actorUserId: string, photoId: string) {
  const { keys, uploaderId, postId } = await staffTransaction(eventId, async (tx) => {
    const photo = await tx.eventPhoto.findFirst({
      where: { id: photoId, eventId },
      select: { id: true, communityPost: { select: { id: true } }, uploaderAccountId: true, storageKey: true, thumbStorageKey: true, takedowns: { where: { status: "OPEN" }, select: { id: true } } },
    });
    if (!photo) throw eventPhotoNotFound();
    await retirePhotoPost(tx, photo.id, "REMOVAL", actorUserId);
    await tx.eventPhoto.delete({ where: { id: photo.id } });
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "EVENT_PHOTO_REMOVED",
      entityType: "EventPhoto",
      entityId: photo.id,
      summary: "Removed an event photo and deleted its files.",
      metadata: { takedownIds: photo.takedowns.map((takedown) => takedown.id) },
    }, tx);
    return { keys: [photo.storageKey, photo.thumbStorageKey], uploaderId: photo.uploaderAccountId, postId: photo.communityPost?.id ?? null };
  });
  if (uploaderId) {
    await quietly(() => recheckPhotoAward({ eventId, accountId: uploaderId, photoId }));
    if (postId) await quietly(() => recheckPostAward({ eventId, accountId: uploaderId, reply: false, postId }));
  }
  await deleteFilesQuietly(keys);
}

export async function dismissEventPhotoTakedown(eventId: string, actorUserId: string, takedownId: string) {
  await staffTransaction(eventId, async (tx) => {
    const takedown = await tx.eventPhotoTakedown.findFirst({
      where: { id: takedownId, eventId, status: "OPEN" },
      select: { id: true, photoId: true },
    });
    if (!takedown) throw eventPhotoNotFound();
    await tx.eventPhotoTakedown.update({
      where: { id: takedown.id },
      data: { status: "DISMISSED", resolvedByUserId: actorUserId, resolvedAt: new Date() },
    });
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "EVENT_PHOTO_TAKEDOWN_DISMISSED",
      entityType: "EventPhoto",
      entityId: takedown.photoId,
      summary: "Kept an event photo after a takedown request.",
      metadata: { takedownId: takedown.id },
    }, tx);
  });
}

/**
 * The scheduled clean-up, whether or not the module is still on: photos 90 days after their event ended, photos marked
 * for removal that an earlier try left, and stored files no row points to. Files go before the row, so a file that
 * cannot be removed leaves its row for the next run.
 */
export async function deleteExpiredEventPhotos(now = new Date()) {
  const marked = await removeMarkedEventPhotos();
  const cutoff = new Date(now.getTime() - EVENT_PHOTO_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired = { event: { endsAt: { lte: cutoff } } } satisfies Prisma.EventPhotoWhereInput;
  const photos = await getPrisma().eventPhoto.findMany({
    where: expired,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 500,
    select: { id: true, eventId: true, storageKey: true, thumbStorageKey: true },
  });
  let deleted = marked.deleted;
  for (const photo of photos) {
    try {
      if (photo.storageKey) await deleteAsset(photo.storageKey);
      if (photo.thumbStorageKey) await deleteAsset(photo.thumbStorageKey);
      await getPrisma().$transaction(async (tx) => {
        await retirePhotoPost(tx, photo.id, "EXPIRY");
        const removed = await tx.eventPhoto.deleteMany({ where: { id: photo.id } });
        if (removed.count === 0) return;
        await writeAuditLog({
          eventId: photo.eventId,
          action: "EVENT_PHOTO_RETENTION_DELETED",
          entityType: "EventPhoto",
          entityId: photo.id,
          summary: "Deleted an event photo at the end of its retention period.",
        }, tx);
      });
      deleted += 1;
    } catch (error) {
      logError("Could not delete an expired event photo", error);
    }
  }
  const orphanedFilesDeleted = await deleteOrphanedEventPhotoFiles();
  const remaining = marked.remaining + (photos.length > 0 ? await getPrisma().eventPhoto.count({ where: expired }) : 0);
  return { deleted, remaining, orphanedFilesDeleted };
}
