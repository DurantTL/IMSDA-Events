import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { viewerAuditFields, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import {
  CLUB_FORM_FILES_PER_QUESTION,
  CLUB_FORM_FILES_PER_SAVE_MAX_BYTES,
  CLUB_FORM_FILES_TOTAL_MAX_BYTES,
  CLUB_FORM_FILE_MAX_BYTES,
  acceptedFileFields,
  clubFormTakesFiles,
  withoutFileFields,
} from "@/modules/club-forms/file-rules";
import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import { ALLOWED_ASSET_TYPES, deleteAsset, isAllowedAssetType, safeDisplayName, writeStoredFile, type AllowedAssetType } from "@/modules/events/asset-storage";
import { eventAssetResponse } from "@/modules/events/asset-response";
import { createFormUploadAccessToken, verifyFormUploadAccessToken } from "@/modules/form-uploads/access-token";
import { FORM_UPLOAD_ALLOWED_TYPES, FormUploadError, formUploadMessages } from "@/modules/form-uploads/policy";
import { formUploadScanner } from "@/modules/form-uploads/scan";
import { verifyFormUploadBytes } from "@/modules/form-uploads/verify";
import { anyPersonUnderActiveHold, clubFormAnswersUnderHold, clubFormPeople, loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";

/**
 * Files on conference club forms (#2361). The bytes use the event-asset storage (a generated non-public key, the type read
 * from the bytes) with the form uploads' type, size and scanner checks. They are saved in the same transaction as the form,
 * so a refused save leaves nothing behind. Only the club's own director or deputy and system administrators see that a file
 * is there or open it; audit rows hold ids, the type and the size, never a file name, a storage key or contents.
 *
 * A row whose form was deleted keeps its storage key with a null `submissionId` until the file is deleted
 * (`purgeOrphanedClubFormFiles`), so no deletion path can leave a file nobody knows about.
 */

const PARTITION = "club-form-uploads";

export type ClubFormFileInput = { fieldKey: string; bytes: Uint8Array; claimedType: string; fileName: string };

type StagedFile = { fieldKey: string; displayName: string; contentType: AllowedAssetType; byteSize: number; checksum: string; storageKey: string; scan: string };

/**
 * The same files are refused to everyone else: Area Coordinators, Event Admins, Clubs and Youth Administrators (also when
 * acting as a director), the TLT director and private-link fillers.
 */
export async function viewerCanSeeClubFormFiles(viewer: ClubFormsViewer, organizationId: string | null) {
  if (viewer.kind === "STAFF") return viewer.systemAdmin;
  if (viewer.kind !== "CLUB_LEADER" || organizationId === null || viewer.organizationId !== organizationId) return false;
  if (viewer.actor.kind === "ATTENDEE") return true;
  // Staff acting as the club's director: only a system administrator, checked on the user row itself.
  const user = await getPrisma().user.findUnique({ where: { id: viewer.actor.userId }, select: { globalRole: true } });
  return user?.globalRole === "SYSTEM_ADMIN";
}

async function checkOne(input: ClubFormFileInput) {
  let type: AllowedAssetType;
  try {
    type = verifyFormUploadBytes(input.bytes, input.claimedType, { allowedTypes: FORM_UPLOAD_ALLOWED_TYPES, maxBytes: CLUB_FORM_FILE_MAX_BYTES });
  } catch (error) {
    if (!(error instanceof FormUploadError)) throw error;
    const message = error.code === "FILE_TOO_LARGE" ? "Each file can be up to 10 MB." : error.message;
    throw new ClubFormError("VALIDATION_FAILED", message, [{ key: input.fieldKey, message }]);
  }
  let verdict;
  try {
    verdict = await formUploadScanner.scan({ bytes: input.bytes, contentType: type });
  } catch (error) {
    logError("The club form file scanner failed", error);
    throw new ClubFormError("FILE_CHECK_UNAVAILABLE", formUploadMessages.SCAN_UNAVAILABLE);
  }
  if (verdict === "REJECTED") throw new ClubFormError("VALIDATION_FAILED", formUploadMessages.FILE_REJECTED, [{ key: input.fieldKey, message: formUploadMessages.FILE_REJECTED }]);
  return { type, verdict };
}

function tooMany(fieldKey: string) {
  const message = `You can add up to ${CLUB_FORM_FILES_PER_QUESTION} files to one question. Remove one before adding another.`;
  return new ClubFormError("VALIDATION_FAILED", message, [{ key: fieldKey, message }]);
}

function clubFull() {
  return new ClubFormError("VALIDATION_FAILED", "Your club's form files are full (100 MB in all), so this file can't be added. Ask the conference office for help.");
}

async function clubFileBytes(client: Pick<Prisma.TransactionClient, "clubFormUpload">, organizationId: string, leavingOut: readonly string[]) {
  const sum = await client.clubFormUpload.aggregate({
    where: { organizationId, submissionId: { not: null }, ...(leavingOut.length > 0 ? { id: { notIn: [...leavingOut] } } : {}) },
    _sum: { byteSize: true },
  });
  return sum._sum.byteSize ?? 0;
}

/**
 * Checks every new file (question, count, type from the bytes, size, scan, the club's total) and only then writes the bytes.
 * The caller saves them with `commitClubFormFiles` inside its transaction, and calls `discardStagedClubFormFiles` if that fails.
 */
export async function stageClubFormFiles(input: {
  organizationId: string;
  files: readonly ClubFormFileInput[];
  /** The file questions that may take files now (`acceptedFileFields`). */
  accepted: ReadonlyMap<string, unknown>;
  removeIds?: readonly string[];
}): Promise<StagedFile[]> {
  if (input.files.length === 0) return [];
  const perField = new Map<string, number>();
  let total = 0;
  for (const file of input.files) {
    if (!input.accepted.has(file.fieldKey)) throw new ClubFormError("VALIDATION_FAILED", "That question doesn't take files.");
    perField.set(file.fieldKey, (perField.get(file.fieldKey) ?? 0) + 1);
    if (perField.get(file.fieldKey)! > CLUB_FORM_FILES_PER_QUESTION) throw tooMany(file.fieldKey);
    total += file.bytes.byteLength;
  }
  if (total > CLUB_FORM_FILES_PER_SAVE_MAX_BYTES) {
    throw new ClubFormError("VALIDATION_FAILED", "These files are too large to send together (30 MB at most). Add fewer at a time or use smaller files.");
  }
  const checked = [];
  for (const file of input.files) checked.push({ file, ...(await checkOne(file)) });
  if (await clubFileBytes(getPrisma(), input.organizationId, input.removeIds ?? []) + total > CLUB_FORM_FILES_TOTAL_MAX_BYTES) throw clubFull();
  const staged: StagedFile[] = [];
  try {
    for (const { file, type, verdict } of checked) {
      const stored = await writeStoredFile(`${PARTITION}/${input.organizationId}`, ALLOWED_ASSET_TYPES[type].extension, file.bytes);
      staged.push({ fieldKey: file.fieldKey, displayName: safeDisplayName(file.fileName, type), contentType: type, byteSize: stored.byteSize, checksum: stored.checksum, storageKey: stored.storageKey, scan: verdict });
    }
  } catch (error) {
    await discardStagedClubFormFiles(staged);
    throw error;
  }
  return staged;
}

/** Deletes the bytes of files whose form was not saved. Never throws. */
export async function discardStagedClubFormFiles(staged: readonly StagedFile[]) {
  for (const file of staged) {
    try {
      await deleteAsset(file.storageKey);
    } catch (error) {
      logError("Could not delete a club form file whose record was not saved", error);
    }
  }
}

/**
 * Keeps the ids of the people a form is about on each of its files, so anonymization and holds still find the files after
 * a roster removal or transfer. Ids are only ever added. Run inside the transaction that changes the form.
 */
export async function stampClubFormFilePeople(tx: Prisma.TransactionClient, submissionId: string) {
  const form = await tx.clubFormSubmission.findUnique({
    where: { id: submissionId },
    select: {
      rosterMember: { select: { personId: true } },
      rosterActionMember: { select: { personId: true } },
      uploads: { select: { id: true, personIds: true } },
    },
  });
  const people = clubFormPeople(form);
  for (const upload of form?.uploads ?? []) {
    if (people.some((id) => !upload.personIds?.includes(id))) {
      await tx.clubFormUpload.update({ where: { id: upload.id }, data: { personIds: people } });
    }
  }
}

/**
 * Inside the saving transaction: detaches the files the person removed (their bytes go after the commit) and records the
 * new ones, with the per-question and per-club limits checked again under a per-club lock.
 */
export async function commitClubFormFiles(tx: Prisma.TransactionClient, input: {
  submissionId: string;
  organizationId: string;
  /** The form's club year. A file added to an older form is kept through the year it was added in. */
  clubYear: string;
  staged: readonly StagedFile[];
  removeIds?: readonly string[];
  /** The form already had files, so their people are brought up to date even when none is added or removed. */
  hasFiles?: boolean;
  viewer: ClubFormsViewer | null;
  now: Date;
}) {
  const removeIds = input.removeIds ?? [];
  if (input.staged.length === 0 && removeIds.length === 0) {
    if (input.hasFiles) await stampClubFormFilePeople(tx, input.submissionId);
    return;
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`club-form-files:${input.organizationId}`}, 0))`;
  const who = input.viewer ? viewerAuditFields(input.viewer) : { actorUserId: undefined, metadata: {} };
  const audit = (action: string, id: string, summary: string, metadata: Record<string, Prisma.InputJsonValue>) => writeAuditLog({
    ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}),
    action,
    entityType: "ClubFormUpload",
    entityId: id,
    summary,
    metadata: { ...who.metadata, organizationId: input.organizationId, submissionId: input.submissionId, ...metadata },
  }, tx);
  if (removeIds.length > 0 && await clubFormAnswersUnderHold(tx, input.submissionId)) {
    throw new ClubFormError("UNDER_LEGAL_HOLD", "A legal hold covers this form, so files can't be removed from it until the hold is lifted.");
  }
  for (const id of new Set(removeIds)) {
    // Scoped to this form, so another form's file id removes nothing.
    const removed = await tx.clubFormUpload.updateMany({ where: { id, submissionId: input.submissionId }, data: { submissionId: null } });
    if (removed.count > 0) await audit("CLUB_FORM_FILE_REMOVED", id, "Removed a file from a club form.", {});
  }
  const current = clubYearFor(input.now);
  const clubYear = input.clubYear > current ? input.clubYear : current;
  const actor = input.viewer?.kind === "CLUB_LEADER" ? input.viewer.actor : null;
  for (const file of input.staged) {
    const count = await tx.clubFormUpload.count({ where: { submissionId: input.submissionId, fieldKey: file.fieldKey } });
    if (count >= CLUB_FORM_FILES_PER_QUESTION) throw tooMany(file.fieldKey);
    if (await clubFileBytes(tx, input.organizationId, []) + file.byteSize > CLUB_FORM_FILES_TOTAL_MAX_BYTES) throw clubFull();
    const { scan, ...data } = file;
    const row = await tx.clubFormUpload.create({
      data: {
        ...data,
        submissionId: input.submissionId,
        organizationId: input.organizationId,
        clubYear,
        uploadedByAccountId: actor?.kind === "ATTENDEE" ? actor.accountId : null,
        uploadedByUserId: actor?.kind === "STAFF_ACTING" ? actor.userId : null,
      },
      select: { id: true },
    });
    await audit("CLUB_FORM_FILE_ADDED", row.id, "A file was added to a club form.", { contentType: file.contentType, byteSize: file.byteSize, clubYear, scan });
  }
  await stampClubFormFilePeople(tx, input.submissionId);
}

/** The definition a director fills in: file questions only when this form takes files and this person may see them. */
export async function fileFillDefinition(
  viewer: ClubFormsViewer,
  organizationId: string,
  template: { key: string; fillMode?: string | null; name: string; description?: string; sectionNotes: Record<string, string[]>; sensitiveFieldKeys: readonly string[] },
  definition: RegistrationFormDefinition,
) {
  const allowed = clubFormTakesFiles(template) && (await viewerCanSeeClubFormFiles(viewer, organizationId));
  return withoutFileFields(definition, allowed ? acceptedFileFields(template, definition) : undefined);
}

export type ClubFormFileView = { id: string; fieldKey: string; fileName: string; byteSize: number };

/** A form's files, for a viewer who already passed `viewerCanSeeClubFormFiles`. */
export async function listClubFormFiles(submissionId: string): Promise<ClubFormFileView[]> {
  const rows = await getPrisma().clubFormUpload.findMany({
    where: { submissionId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, fieldKey: true, displayName: true, byteSize: true },
  });
  return rows.map((row) => ({ id: row.id, fieldKey: row.fieldKey, fileName: row.displayName, byteSize: row.byteSize }));
}

async function findFileFor(viewer: ClubFormsViewer, fileId: string) {
  const file = await getPrisma().clubFormUpload.findFirst({
    where: {
      id: fileId,
      submissionId: { not: null },
      // A club leader only ever reaches their own club's files; staff only submitted forms (they don't see drafts).
      ...(viewer.kind === "CLUB_LEADER" ? { organizationId: viewer.organizationId } : { submission: { status: "SUBMITTED" } }),
    },
    select: { id: true, organizationId: true, submissionId: true, displayName: true, contentType: true, storageKey: true, byteSize: true },
  });
  if (!file) throw new ClubFormError("FILE_NOT_FOUND", "That file is no longer available.");
  return file;
}

function holderId(viewer: ClubFormsViewer) {
  const { actorUserId, metadata } = viewerAuditFields(viewer);
  return actorUserId ? `user:${actorUserId}` : `account:${metadata.actorAttendeeAccountId ?? ""}`;
}

async function auditFile(viewer: ClubFormsViewer, file: { id: string; organizationId: string; submissionId: string | null }, action: string, summary: string, metadata: Record<string, Prisma.InputJsonValue> = {}) {
  const who = viewerAuditFields(viewer);
  await writeAuditLog({
    ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}),
    action,
    entityType: "ClubFormUpload",
    entityId: file.id,
    summary,
    metadata: { ...who.metadata, organizationId: file.organizationId, submissionId: file.submissionId, ...metadata },
  });
}

async function requireFileAccess(viewer: ClubFormsViewer, fileId: string) {
  const file = await findFileFor(viewer, fileId);
  if (!(await viewerCanSeeClubFormFiles(viewer, file.organizationId))) {
    await auditFile(viewer, file, "CLUB_FORM_FILE_ACCESS_DENIED", "Someone tried to open a club form file their role does not allow.");
    throw new ClubFormError("FORBIDDEN", "Your role doesn't include opening these files.");
  }
  return file;
}

/** A link to one file that lasts a minute and works for this person only. */
export async function issueClubFormFileAccess(viewer: ClubFormsViewer, fileId: string, now = new Date()) {
  const file = await requireFileAccess(viewer, fileId);
  const { token, expiresAt } = createFormUploadAccessToken({ uploadId: `club-form:${file.id}`, userId: holderId(viewer), now });
  await auditFile(viewer, file, "CLUB_FORM_FILE_ACCESS_GRANTED", "A short-lived link to a club form file was issued.", { expiresAt: expiresAt.toISOString() });
  return { token, expiresAt };
}

/** Sends one file as a download. The token and the role are checked again, and the read is audited before the bytes go. */
export async function readClubFormFile(viewer: ClubFormsViewer, fileId: string, token: string, now = new Date()) {
  verifyFormUploadAccessToken(token, { uploadId: `club-form:${fileId}`, userId: holderId(viewer), now });
  const file = await requireFileAccess(viewer, fileId);
  if (!isAllowedAssetType(file.contentType)) throw new ClubFormError("FILE_NOT_FOUND", "That file is no longer available.");
  let response: Response;
  try {
    response = await eventAssetResponse({ displayName: file.displayName, contentType: file.contentType, storageKey: file.storageKey }, "attachment");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") throw new ClubFormError("FILE_NOT_FOUND", "That file is no longer available.");
    throw error;
  }
  await auditFile(viewer, file, "CLUB_FORM_FILE_READ", "A club form file was downloaded.", { contentType: file.contentType, byteSize: file.byteSize });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

const deletable = { id: true, organizationId: true, submissionId: true, storageKey: true } as const;
type Deletable = { id: string; organizationId: string; submissionId: string | null; storageKey: string };

/**
 * The file first, then the row with its audit entry, so a failure keeps the row for the next run. A file about a person
 * under an active legal hold is kept, checked here so a hold placed just before still counts. For anonymization, a file
 * is also kept while anyone it is about has not been anonymized (a form can be moved from one person to another).
 */
async function deleteFile(file: Deletable, reason: "FORM_DELETED_OR_REMOVED" | "CLUB_YEAR_ENDED" | "PERSON_ANONYMIZED", actorUserId?: string): Promise<"DELETED" | "HELD" | "KEPT"> {
  return getPrisma().$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE "HealthSnapshotHold" IN SHARE MODE`;
    await tx.$queryRaw`SELECT "id" FROM "ClubFormUpload" WHERE "id" = ${file.id} FOR UPDATE`;
    const row = await tx.clubFormUpload.findUnique({
      where: { id: file.id },
      select: { personIds: true, submission: { select: { rosterMember: { select: { personId: true } }, rosterActionMember: { select: { personId: true } } } } },
    });
    const people = row ? clubFormPeople({ ...row.submission, uploads: [row] }) : [];
    if (row && reason === "PERSON_ANONYMIZED") {
      // Only a person still on file who has not been anonymized keeps it: an id whose record is gone does not.
      const rows = await tx.person.findMany({ where: { id: { in: people }, anonymizedAt: null }, select: { id: true } });
      const remaining = new Set(rows.map((person) => person.id));
      if (remaining.size > 0) {
        // The form now names someone else: the file is theirs, so the anonymized ids come off it, except held ones.
        if (clubFormPeople(row.submission).some((id) => remaining.has(id))) {
          const drop = new Set<string>();
          for (const id of row.personIds ?? []) if (!remaining.has(id) && !(await anyPersonUnderActiveHold(tx, [id]))) drop.add(id);
          if (drop.size > 0) await tx.clubFormUpload.update({ where: { id: file.id }, data: { personIds: (row.personIds ?? []).filter((id) => !drop.has(id)) } });
        }
        return "KEPT";
      }
    }
    if (await anyPersonUnderActiveHold(tx, people)) return "HELD";
    await deleteAsset(file.storageKey);
    const removed = await tx.clubFormUpload.deleteMany({ where: { id: file.id } });
    if (removed.count === 0) return "DELETED";
    await writeAuditLog({
      ...(actorUserId ? { actorUserId } : {}),
      action: "CLUB_FORM_FILE_DELETED",
      entityType: "ClubFormUpload",
      entityId: file.id,
      summary: "A club form file was deleted.",
      metadata: { organizationId: file.organizationId, reason },
    }, tx);
    return "DELETED";
  });
}

async function deleteAll(files: readonly Deletable[], reason: Parameters<typeof deleteFile>[1], actorUserId?: string) {
  const counts = { deleted: 0, failed: 0, held: 0, kept: 0 };
  for (const file of files) {
    try {
      const outcome = await deleteFile(file, reason, actorUserId);
      counts[outcome === "HELD" ? "held" : outcome === "KEPT" ? "kept" : "deleted"] += 1;
    } catch (error) {
      counts.failed += 1;
      logError("Could not delete a club form file", error);
    }
  }
  return counts;
}

/** Forms of these people: the member a form was filled in for, or added to the roster as. */
const formsOfPerson = (person: Prisma.PersonWhereInput): Prisma.ClubFormSubmissionWhereInput => ({
  OR: [{ rosterMember: { person } }, { rosterActionMember: { person } }],
});

/** The people under an active hold, to leave their files out of a batch so they never fill it up. */
async function heldPersonIds() {
  return [...(await loadActiveHoldTargets(getPrisma())).personIds];
}

/** Deletes the files whose form is gone or that were removed from a draft. Never throws. */
export async function purgeOrphanedClubFormFiles(limit = 200) {
  try {
    const held = await heldPersonIds();
    const rows = await getPrisma().clubFormUpload.findMany({
      where: { submissionId: null, ...(held.length > 0 ? { NOT: { personIds: { hasSome: held } } } : {}) },
      take: limit,
      orderBy: { id: "asc" },
      select: deletable,
    });
    return await deleteAll(rows, "FORM_DELETED_OR_REMOVED");
  } catch (error) {
    logError("Could not purge deleted club form files", error);
    return { deleted: 0, failed: 1, held: 0, kept: 0 };
  }
}

/** Called after a person is anonymized. Never throws, so a file problem cannot undo or fail the anonymization. */
export async function removeClubFormFilesForPerson(personId: string, actorUserId: string) {
  try {
    const rows = await getPrisma().clubFormUpload.findMany({
      where: { OR: [{ personIds: { has: personId } }, { submission: formsOfPerson({ id: personId }) }] },
      select: deletable,
    });
    const { held, ...counts } = await deleteAll(rows, "PERSON_ANONYMIZED", actorUserId);
    return { ...counts, keptOnHold: held };
  } catch (error) {
    logError("Could not remove club form files after anonymization", error);
    return null;
  }
}

/**
 * The sweep's pass: files whose form is gone, files of a club year that has ended, and a retry for anonymized people. A
 * person under an active legal hold keeps their files until it is lifted.
 */
export async function deleteExpiredClubFormFiles(now: Date = new Date(), limit = 500) {
  const orphans = await purgeOrphanedClubFormFiles(limit);
  const held = await heldPersonIds();
  const anonymizedIds = (await getPrisma().person.findMany({ where: { anonymizedAt: { not: null } }, select: { id: true } })).map((person) => person.id);
  const notHeld = held.length > 0 ? { NOT: [{ personIds: { hasSome: held } }, { submission: formsOfPerson({ id: { in: held } }) }] } : {};
  const batch = { orderBy: { id: "asc" as const }, take: limit, select: deletable };
  const ended = { clubYear: { lt: clubYearFor(now) } };
  const old = await deleteAll(await getPrisma().clubFormUpload.findMany({ where: { submissionId: { not: null }, ...ended, ...notHeld }, ...batch }), "CLUB_YEAR_ENDED");
  // Its own batch: files kept for someone else must not take the places of files whose year has ended.
  const retry = await getPrisma().clubFormUpload.findMany({
    where: {
      submissionId: { not: null },
      clubYear: { gte: clubYearFor(now) },
      OR: [{ submission: formsOfPerson({ anonymizedAt: { not: null } }) }, { personIds: { hasSome: anonymizedIds } }],
      ...notHeld,
    },
    ...batch,
  });
  const anonymized = await deleteAll(retry, "PERSON_ANONYMIZED");
  return { deleted: orphans.deleted + old.deleted + anonymized.deleted, remaining: orphans.failed + old.failed + anonymized.failed };
}
