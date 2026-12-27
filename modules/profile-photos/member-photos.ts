import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deleteAsset, writeStoredFile } from "@/modules/events/asset-storage";
import { processProfilePhoto } from "@/modules/profile-photos/processing";
import { PROFILE_PHOTO_PARTITION } from "@/modules/profile-photos/repository";
import {
  CLUB_MEMBER_PHOTO_CONSENT_VERSION,
  MEMBER_PHOTO_HAS_ACCOUNT_MESSAGE,
  MEMBER_PHOTO_MINOR_MESSAGE,
  MEMBER_PHOTO_OFF_MESSAGE,
  canRosterMemberHavePhoto,
  type MemberPhotoSubject,
} from "@/modules/profile-photos/member-photo-domain";

/**
 * Photos of adults who have no staff account (#1640): an attendee account's own photo, and a photo a club director adds
 * for an adult club member with no account. One table, one set of rules: bytes are checked and re-encoded by
 * `processProfilePhoto` (hidden camera data dropped), files go to the shared asset storage, and every add and removal is
 * audited without names or file paths.
 */

export class MemberPhotoError extends Error {
  constructor(public readonly code: "NOT_ADULT" | "SWITCHED_OFF" | "HAS_ACCOUNT" | "NOT_FOUND", message: string) {
    super(message);
    this.name = "MemberPhotoError";
  }
}

export type MemberPhotoState = {
  hasPhoto: boolean;
  version: number | null;
  removedByStaffAt: Date | null;
  /** Set only on a photo a director added. */
  addedByName: string | null;
};

const ownerWhere = (subject: MemberPhotoSubject): Prisma.MemberProfilePhotoWhereUniqueInput =>
  subject.kind === "account" ? { attendeeAccountId: subject.id } : { rosterMemberId: subject.id };

export async function getMemberPhotoState(subject: MemberPhotoSubject): Promise<MemberPhotoState> {
  const row = await getPrisma().memberProfilePhoto.findUnique({
    where: ownerWhere(subject),
    select: { storageKey: true, uploadedAt: true, removedByStaffAt: true, addedByName: true },
  });
  const hasPhoto = Boolean(row?.storageKey && row.uploadedAt);
  return {
    hasPhoto,
    version: hasPhoto && row?.uploadedAt ? row.uploadedAt.getTime() : null,
    removedByStaffAt: row?.removedByStaffAt ?? null,
    addedByName: hasPhoto ? row?.addedByName ?? null : null,
  };
}

export async function findMemberPhotoFile(subject: MemberPhotoSubject, size: "thumb" | "full") {
  const row = await getPrisma().memberProfilePhoto.findUnique({
    where: ownerWhere(subject),
    select: { storageKey: true, thumbStorageKey: true },
  });
  return (size === "thumb" ? row?.thumbStorageKey : row?.storageKey) ?? null;
}

export async function deleteMemberPhotoFilesQuietly(keys: Array<string | null | undefined>) {
  await deleteFilesQuietly(keys);
}

/** The stored file keys of every director-added photo in a club, for a caller that deletes the roster rows itself. */
export async function rosterPhotoFileKeys(tx: Prisma.TransactionClient, organizationId: string): Promise<string[]> {
  const rows = await tx.memberProfilePhoto.findMany({
    where: { rosterMember: { organizationId } },
    select: { storageKey: true, thumbStorageKey: true },
  });
  return rows.flatMap((row) => [row.storageKey, row.thumbStorageKey].filter((key): key is string => Boolean(key)));
}

async function deleteFilesQuietly(keys: Array<string | null | undefined>) {
  for (const key of keys) {
    if (!key) continue;
    try {
      await deleteAsset(key);
    } catch (error) {
      logError("Could not delete a stored member photo file", error);
    }
  }
}

type PhotoKeys = { storageKey: string | null; thumbStorageKey: string | null };

/** Takes the row's lock for the rest of the transaction (creating the row first when asked) and returns the keys now stored. */
async function lockRow(tx: Prisma.TransactionClient, subject: MemberPhotoSubject, createIfMissing: boolean): Promise<PhotoKeys> {
  if (createIfMissing) {
    await tx.memberProfilePhoto.createMany({
      data: [subject.kind === "account" ? { attendeeAccountId: subject.id } : { rosterMemberId: subject.id }],
      skipDuplicates: true,
    });
  }
  if (subject.kind === "account") {
    await tx.$queryRaw`SELECT "id" FROM "MemberProfilePhoto" WHERE "attendeeAccountId" = ${subject.id} FOR UPDATE`;
  } else {
    await tx.$queryRaw`SELECT "id" FROM "MemberProfilePhoto" WHERE "rosterMemberId" = ${subject.id} FOR UPDATE`;
  }
  const row = await tx.memberProfilePhoto.findUnique({ where: ownerWhere(subject), select: { storageKey: true, thumbStorageKey: true } });
  return { storageKey: row?.storageKey ?? null, thumbStorageKey: row?.thumbStorageKey ?? null };
}

export type MemberPhotoActor =
  | { kind: "account"; accountId: string }
  | { kind: "user"; userId: string };

const auditActor = (actor: MemberPhotoActor) =>
  actor.kind === "user" ? { actorUserId: actor.userId } : {};
const auditActorMetadata = (actor: MemberPhotoActor) =>
  actor.kind === "user" ? { actorUserId: actor.userId } : { actorAttendeeAccountId: actor.accountId };

async function saveFiles(subject: MemberPhotoSubject, bytes: Uint8Array, extra: Prisma.MemberProfilePhotoUncheckedUpdateInput, audit: (tx: Prisma.TransactionClient) => Promise<void>) {
  const { full, thumb } = await processProfilePhoto(bytes);
  const written: string[] = [];
  try {
    const fullFile = await writeStoredFile(PROFILE_PHOTO_PARTITION, "webp", full);
    written.push(fullFile.storageKey);
    const thumbFile = await writeStoredFile(PROFILE_PHOTO_PARTITION, "webp", thumb);
    written.push(thumbFile.storageKey);
    const uploadedAt = new Date();
    const previous = await getPrisma().$transaction(async (tx) => {
      const keys = await lockRow(tx, subject, true);
      await tx.memberProfilePhoto.update({
        where: ownerWhere(subject),
        data: {
          storageKey: fullFile.storageKey,
          thumbStorageKey: thumbFile.storageKey,
          byteSize: fullFile.byteSize,
          checksum: fullFile.checksum,
          uploadedAt,
          removedByStaffAt: null,
          removedByUserId: null,
          ...extra,
        },
      });
      await audit(tx);
      return keys;
    }, { timeout: 15000 });
    await deleteFilesQuietly([previous.storageKey, previous.thumbStorageKey]);
    return { version: uploadedAt.getTime() };
  } catch (error) {
    await deleteFilesQuietly(written);
    throw error;
  }
}

/**
 * Whether an attendee account may keep its own photo: false when a person linked to it has an active roster row that is
 * not an adult row (a youth or under-18 row). Accounts hold no birth date, so a youth row is the only signal there is.
 */
export async function accountMayHaveOwnPhoto(accountId: string): Promise<boolean> {
  const links = await getPrisma().attendeeAccountPersonLink.findMany({ where: { accountId }, select: { personId: true } });
  if (links.length === 0) return true;
  const rows = await getPrisma().clubRosterMember.findMany({
    where: { personId: { in: links.map((link) => link.personId) }, status: "ACTIVE", removedAt: null },
    select: { attendeeType: true, reportedAge: true },
  });
  return rows.every((row) => canRosterMemberHavePhoto(row));
}

/** An attendee account adds or replaces its own photo. A photo a director added earlier is replaced, and its label goes. */
export async function saveOwnAccountPhoto(accountId: string, bytes: Uint8Array) {
  // Adults only. Accounts hold no birth date, so a linked person with an active youth or under-18 roster row is refused.
  if (!(await accountMayHaveOwnPhoto(accountId))) throw new MemberPhotoError("NOT_ADULT", MEMBER_PHOTO_MINOR_MESSAGE);
  const subject: MemberPhotoSubject = { kind: "account", id: accountId };
  return saveFiles(
    subject,
    bytes,
    { addedByName: null, addedByAccountId: null, addedByUserId: null, consentTextVersion: null },
    async (tx) => {
      await writeAuditLog({
        action: "MEMBER_PHOTO_ADDED",
        entityType: "AttendeeAccount",
        entityId: accountId,
        summary: "Added or changed a profile photo on an attendee account.",
        metadata: { subject: "account", actorAttendeeAccountId: accountId },
      }, tx);
    },
  );
}

/** Whether the setting that lets directors add photos is on. Off unless a system administrator switched it on. */
export async function clubMemberPhotosEnabled() {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: "platform" }, select: { clubMemberPhotosEnabled: true } });
  return row?.clubMemberPhotosEnabled === true;
}

/**
 * Loads the roster row and decides whether a director may add a photo for it: the setting is on, the row belongs to the
 * club, is active, is an adult or staff row, and no account is linked to the person. Throws a MemberPhotoError otherwise.
 */
export async function assertRosterMemberPhotoAllowed(organizationId: string, memberId: string) {
  if (!(await clubMemberPhotosEnabled())) throw new MemberPhotoError("SWITCHED_OFF", MEMBER_PHOTO_OFF_MESSAGE);
  const member = await getPrisma().clubRosterMember.findFirst({
    where: { id: memberId, organizationId, status: "ACTIVE", removedAt: null },
    select: { id: true, attendeeType: true, reportedAge: true, personId: true },
  });
  if (!member) throw new MemberPhotoError("NOT_FOUND", "That member could not be found.");
  if (!canRosterMemberHavePhoto(member)) throw new MemberPhotoError("NOT_ADULT", MEMBER_PHOTO_MINOR_MESSAGE);
  if (member.personId) {
    const linked = await getPrisma().attendeeAccountPersonLink.count({ where: { personId: member.personId } });
    if (linked > 0) throw new MemberPhotoError("HAS_ACCOUNT", MEMBER_PHOTO_HAS_ACCOUNT_MESSAGE);
  }
  return member;
}

/** A club director adds or replaces the photo of an adult member who has no account. Audited with the consent version. */
export async function saveRosterMemberPhoto(
  organizationId: string,
  memberId: string,
  bytes: Uint8Array,
  actor: MemberPhotoActor,
  addedByName: string,
) {
  const member = await assertRosterMemberPhotoAllowed(organizationId, memberId);
  const subject: MemberPhotoSubject = { kind: "roster", id: member.id };
  return saveFiles(
    subject,
    bytes,
    {
      addedByName: addedByName.trim().slice(0, 120) || null,
      addedByAccountId: actor.kind === "account" ? actor.accountId : null,
      addedByUserId: actor.kind === "user" ? actor.userId : null,
      consentTextVersion: CLUB_MEMBER_PHOTO_CONSENT_VERSION,
    },
    async (tx) => {
      await writeAuditLog({
        ...auditActor(actor),
        action: "MEMBER_PHOTO_ADDED",
        entityType: "ClubRosterMember",
        entityId: member.id,
        summary: "A club director added a profile photo for an adult club member.",
        metadata: { subject: "roster", organizationId, consentTextVersion: CLUB_MEMBER_PHOTO_CONSENT_VERSION, ...auditActorMetadata(actor) },
      }, tx);
    },
  );
}

type RemoveMode =
  | { kind: "own"; actor: MemberPhotoActor }
  | { kind: "director"; actor: MemberPhotoActor }
  | { kind: "staff"; actorUserId: string }
  | { kind: "erase"; reason: string };

const clearedFields = { storageKey: null, thumbStorageKey: null, byteSize: null, checksum: null, uploadedAt: null, addedByName: null, addedByAccountId: null, addedByUserId: null, consentTextVersion: null };

/** Clears the row under its lock, writes the audit entry in the same transaction, then deletes the files. Returns whether there was a photo. */
async function clearMemberPhoto(subject: MemberPhotoSubject, mode: RemoveMode) {
  const keys = await getPrisma().$transaction(async (tx) => {
    const current = await lockRow(tx, subject, false);
    // Removing an account's photo also ends showing it to others, so a later photo starts private.
    if (subject.kind === "account") {
      await tx.attendeeAccount.updateMany({ where: { id: subject.id, showPhotoToMembers: true }, data: { showPhotoToMembers: false } });
    }
    const hadPhoto = Boolean(current.storageKey || current.thumbStorageKey);
    if (!hadPhoto) {
      if (mode.kind === "erase") {
        await tx.memberProfilePhoto.updateMany({ where: ownerWhere(subject), data: { removedByStaffAt: null, removedByUserId: null } });
      }
      return null;
    }
    await tx.memberProfilePhoto.update({
      where: ownerWhere(subject),
      data: {
        ...clearedFields,
        ...(mode.kind === "staff"
          ? { removedByStaffAt: new Date(), removedByUserId: mode.actorUserId }
          : { removedByStaffAt: null, removedByUserId: null }),
      },
    });
    const entityType = subject.kind === "account" ? "AttendeeAccount" : "ClubRosterMember";
    const actor = mode.kind === "staff" ? { actorUserId: mode.actorUserId } : mode.kind === "erase" ? {} : auditActor(mode.actor);
    const actorMeta = mode.kind === "staff" ? { actorUserId: mode.actorUserId } : mode.kind === "erase" ? {} : auditActorMetadata(mode.actor);
    await writeAuditLog({
      ...actor,
      action: "MEMBER_PHOTO_REMOVED",
      entityType,
      entityId: subject.id,
      summary: mode.kind === "staff"
        ? "Staff removed a profile photo."
        : mode.kind === "erase"
          ? "A profile photo was deleted with the person's record."
          : "A profile photo was removed.",
      metadata: { subject: subject.kind, by: mode.kind, ...(mode.kind === "erase" ? { reason: mode.reason } : {}), ...actorMeta },
    }, tx);
    return current;
  }, { timeout: 15000 });
  if (!keys) return false;
  await deleteFilesQuietly([keys.storageKey, keys.thumbStorageKey]);
  return true;
}

export function removeOwnAccountPhoto(accountId: string) {
  return clearMemberPhoto({ kind: "account", id: accountId }, { kind: "own", actor: { kind: "account", accountId } });
}

/** A system administrator removes an inappropriate photo; the person is told on their profile. */
export function removeMemberPhotoByStaff(subject: MemberPhotoSubject, actorUserId: string) {
  return clearMemberPhoto(subject, { kind: "staff", actorUserId });
}

/** A director removes a photo they added for a member of their club. The member must belong to the club. */
export async function removeRosterMemberPhotoByDirector(organizationId: string, memberId: string, actor: MemberPhotoActor) {
  const member = await getPrisma().clubRosterMember.findFirst({ where: { id: memberId, organizationId }, select: { id: true } });
  if (!member) throw new MemberPhotoError("NOT_FOUND", "That member could not be found.");
  return clearMemberPhoto({ kind: "roster", id: member.id }, { kind: "director", actor });
}

/**
 * Photos a director added for roster rows of the people linked to an account (#1640): a person who later gets an account
 * can see who added each one and remove it. Only while the director-added photos switch is on (they are hidden while off),
 * and only active adult rows. Names the director who added it, never the club's other members.
 */
export async function listLinkedRosterPhotos(accountId: string) {
  if (!(await clubMemberPhotosEnabled())) return [];
  const links = await getPrisma().attendeeAccountPersonLink.findMany({ where: { accountId }, select: { personId: true } });
  if (links.length === 0) return [];
  const rows = await getPrisma().clubRosterMember.findMany({
    where: {
      personId: { in: links.map((link) => link.personId) },
      status: "ACTIVE",
      removedAt: null,
      memberProfilePhoto: { is: { storageKey: { not: null } } },
    },
    select: { id: true, attendeeType: true, reportedAge: true, memberProfilePhoto: { select: { uploadedAt: true, addedByName: true } } },
    take: 20,
  });
  return rows.flatMap((row) => {
    const uploadedAt = row.memberProfilePhoto?.uploadedAt;
    return uploadedAt && canRosterMemberHavePhoto(row)
      ? [{ memberId: row.id, version: uploadedAt.getTime(), addedByName: row.memberProfilePhoto?.addedByName ?? null }]
      : [];
  });
}

/** A person with an account removes a photo a director added for their roster row. The row's person must be linked to the account. */
export async function removeLinkedRosterPhotoByAccount(accountId: string, memberId: string) {
  const member = await getPrisma().clubRosterMember.findUnique({ where: { id: memberId }, select: { id: true, personId: true } });
  const linked = member?.personId
    ? await getPrisma().attendeeAccountPersonLink.count({ where: { accountId, personId: member.personId } })
    : 0;
  if (!member || linked === 0) throw new MemberPhotoError("NOT_FOUND", "That photo could not be found.");
  return clearMemberPhoto({ kind: "roster", id: member.id }, { kind: "own", actor: { kind: "account", accountId } });
}

/** Deletes the photo of a roster row that is being erased or removed from the roster. Best effort: never throws. */
export async function removeRosterMemberPhotoQuietly(memberId: string, reason: string) {
  try {
    await clearMemberPhoto({ kind: "roster", id: memberId }, { kind: "erase", reason });
  } catch (error) {
    logError("Could not remove a member photo with the roster row", error);
  }
}

/** Deletes the photo of an attendee account that is being deleted or anonymized (#1519). Best effort: never throws. */
export async function removeAccountPhotoQuietly(accountId: string, reason: string) {
  try {
    await clearMemberPhoto({ kind: "account", id: accountId }, { kind: "erase", reason });
  } catch (error) {
    logError("Could not remove an account photo", error);
  }
}

/**
 * Deletes every adult photo that belongs to a person (used when the person is anonymized): the photos of attendee
 * accounts linked to them and of roster rows that point at them. Best effort, never thrown.
 */
export async function removeMemberPhotosForPerson(personId: string) {
  try {
    const [links, members] = await Promise.all([
      getPrisma().attendeeAccountPersonLink.findMany({ where: { personId }, select: { accountId: true } }),
      getPrisma().clubRosterMember.findMany({ where: { personId }, select: { id: true } }),
    ]);
    for (const { accountId } of links) await removeAccountPhotoQuietly(accountId, "person anonymized");
    for (const { id } of members) await removeRosterMemberPhotoQuietly(id, "person anonymized");
  } catch (error) {
    logError("Could not look up member photos after anonymization", error);
  }
}
