import "server-only";

import type { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  CLUB_DOCUMENTS_FEATURE_KEY,
  CLUB_DOCUMENTS_PARTITION,
  CLUB_DOCUMENTS_PER_CLUB_MAX,
  CLUB_DOCUMENTS_TOTAL_MAX_BYTES,
  CLUB_DOCUMENTS_TOTAL_MAX_LABEL,
  CLUB_DOCUMENT_MAX_BYTES,
  canManageClubDocuments,
  clubDocumentFileMessages,
  exceedsClubDocumentsTotal,
  type ClubDocumentFileCode,
} from "@/modules/club-documents/domain";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { eventAssetResponse } from "@/modules/events/asset-response";
import { ALLOWED_ASSET_TYPES, deleteAsset, isAllowedAssetType, safeDisplayName, writeStoredFile } from "@/modules/events/asset-storage";
import { FORM_UPLOAD_ALLOWED_TYPES, FormUploadError } from "@/modules/form-uploads/policy";
import { verifyFormUploadBytes } from "@/modules/form-uploads/repository";
import { formUploadScanner } from "@/modules/form-uploads/scan";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Optional club documents (#1708): files a club's director or deputy keeps for the club (bylaws, budgets, plans). Storage,
 * the type check from the file's bytes, the per-file size limit, the scanner hook and the download headers are the form
 * uploads' own (#151, `modules/form-uploads`, `modules/events/asset-response`). The caller (the page, the route handlers) has
 * already checked the club role; every read and write here also needs the feature switched on and only touches this club's
 * rows, so another club's document id finds nothing. A file is kept until the club deletes it.
 *
 * Every upload, download and delete is audited with ids, the type and the size, never the file name or its contents.
 */

/** Who did it: the attendee account of a director or deputy, or a staff user acting as the club's director (#442). */
export type ClubDocumentActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export type ClubDocumentErrorCode =
  | "FEATURE_OFF" | "DOCUMENT_NOT_FOUND" | "TOTAL_LIMIT" | "COUNT_LIMIT" | "FILE_REJECTED" | "SCAN_UNAVAILABLE" | ClubDocumentFileCode;

export class ClubDocumentError extends Error {
  constructor(public readonly code: ClubDocumentErrorCode, message: string) {
    super(message);
    this.name = "ClubDocumentError";
  }
}

export type ClubDocumentView = { id: string; displayName: string; contentType: string; byteSize: number; createdAt: Date };
export type ClubDocumentList = { documents: ClubDocumentView[]; usedBytes: number };

/** Whether this viewer and club may use documents: the one check the page and the route handlers share. */
export async function clubDocumentsAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<boolean> {
  if (!canManageClubDocuments(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_DOCUMENTS_FEATURE_KEY);
}

/** The club's files, newest first, and how much space they use; null when this viewer or club may not use documents. */
export async function loadClubDocuments(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<ClubDocumentList | null> {
  if (!(await clubDocumentsAvailable(organizationId, capabilities))) return null;
  const documents = await getPrisma().clubDocument.findMany({
    where: { organizationId },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: { id: true, displayName: true, contentType: true, byteSize: true, createdAt: true },
  });
  return { documents, usedBytes: documents.reduce((sum, document) => sum + document.byteSize, 0) };
}

/** The count the Club tools tile shows: files and bytes used. Read only for a role that can open the page. */
export async function clubDocumentsStatus(organizationId: string): Promise<{ files: number; usedBytes: number }> {
  const result = await getPrisma().clubDocument.aggregate({ where: { organizationId }, _count: { _all: true }, _sum: { byteSize: true } });
  return { files: result._count._all, usedBytes: result._sum.byteSize ?? 0 };
}

function actorFields(actor: ClubDocumentActor) {
  return "accountId" in actor ? { uploadedByAccountId: actor.accountId } : { uploadedByUserId: actor.userId };
}

function auditActor(actor: ClubDocumentActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

type Tx = Prisma.TransactionClient;

async function requireFeature(tx: Tx, organizationId: string) {
  const on = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_DOCUMENTS_FEATURE_KEY } },
    select: { id: true },
  });
  if (!on) throw new ClubDocumentError("FEATURE_OFF", "That page could not be found.");
}

async function recordAudit(tx: Tx | null, actor: ClubDocumentActor, action: string, documentId: string, summary: string, metadata: Record<string, Prisma.InputJsonValue>) {
  const who = auditActor(actor);
  await writeAuditLog({
    ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
    action,
    entityType: "ClubDocument",
    entityId: documentId,
    summary,
    metadata: { ...metadata, ...who.metadata },
  }, tx ?? undefined);
}

async function deleteQuietly(storageKey: string | null | undefined) {
  if (!storageKey) return;
  try {
    await deleteAsset(storageKey);
  } catch (error) {
    // The row no longer points at it; a leftover file is worth a log line but never fails the request.
    logError("Could not delete a stored club document file", error);
  }
}

/** The verified type of an upload, or the reason it is refused (the form uploads' own check, so the same types and the same per-file limit). */
function verifyClubDocument(bytes: Uint8Array, claimedType: string) {
  try {
    return verifyFormUploadBytes(bytes, claimedType, { allowedTypes: FORM_UPLOAD_ALLOWED_TYPES, maxBytes: CLUB_DOCUMENT_MAX_BYTES });
  } catch (error) {
    if (error instanceof FormUploadError && (error.code === "FILE_EMPTY" || error.code === "FILE_TOO_LARGE" || error.code === "FILE_TYPE_NOT_ALLOWED")) {
      throw new ClubDocumentError(error.code, clubDocumentFileMessages[error.code]);
    }
    throw error;
  }
}

async function scan(bytes: Uint8Array, contentType: string) {
  let verdict;
  try {
    verdict = await formUploadScanner.scan({ bytes, contentType });
  } catch (error) {
    logError("The club document scanner failed", error);
    throw new ClubDocumentError("SCAN_UNAVAILABLE", "Files can't be checked right now. Try again later.");
  }
  if (verdict === "REJECTED") throw new ClubDocumentError("FILE_REJECTED", "That file didn't pass the safety check, so it wasn't saved.");
  return verdict;
}

function totalLimitError(usedBytes: number) {
  const left = Math.max(0, CLUB_DOCUMENTS_TOTAL_MAX_BYTES - usedBytes);
  return new ClubDocumentError("TOTAL_LIMIT", `Your club's documents can use up to ${CLUB_DOCUMENTS_TOTAL_MAX_LABEL} in all, and this file doesn't fit in what is left (${Math.floor(left / (1024 * 1024))} MB). Delete a file you no longer need first.`);
}

/**
 * Adds one file. Type and size are checked from the bytes before anything is written, and the club's total and count are
 * checked again under a per-club lock when the row is saved, so uploads sent together cannot pass the limit. A file whose row
 * could not be saved is deleted.
 */
export async function addClubDocument(
  organizationId: string,
  upload: { bytes: Uint8Array; claimedType: string; fileName: string },
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubDocumentActor,
): Promise<ClubDocumentView> {
  if (!(await clubDocumentsAvailable(organizationId, capabilities))) throw new ClubDocumentError("FEATURE_OFF", "That page could not be found.");
  const type = verifyClubDocument(upload.bytes, upload.claimedType);
  const displayName = safeDisplayName(upload.fileName, type);
  const scanVerdict = await scan(upload.bytes, type);
  const prisma = getPrisma();
  // A quick look first, so a club that is full never writes the bytes.
  const before = await clubDocumentsStatus(organizationId);
  if (before.files >= CLUB_DOCUMENTS_PER_CLUB_MAX) throw new ClubDocumentError("COUNT_LIMIT", `A club can keep at most ${CLUB_DOCUMENTS_PER_CLUB_MAX} files. Delete one first.`);
  if (exceedsClubDocumentsTotal(before.usedBytes, upload.bytes.byteLength)) throw totalLimitError(before.usedBytes);
  const stored = await writeStoredFile(`${CLUB_DOCUMENTS_PARTITION}/${organizationId}`, ALLOWED_ASSET_TYPES[type].extension, upload.bytes);
  try {
    return await prisma.$transaction(async (tx) => {
      await requireFeature(tx, organizationId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`club-documents:${organizationId}`}, 0))`;
      const current = await tx.clubDocument.aggregate({ where: { organizationId }, _count: { _all: true }, _sum: { byteSize: true } });
      const used = current._sum.byteSize ?? 0;
      if (current._count._all >= CLUB_DOCUMENTS_PER_CLUB_MAX) throw new ClubDocumentError("COUNT_LIMIT", `A club can keep at most ${CLUB_DOCUMENTS_PER_CLUB_MAX} files. Delete one first.`);
      if (exceedsClubDocumentsTotal(used, stored.byteSize)) throw totalLimitError(used);
      const row = await tx.clubDocument.create({
        data: { organizationId, displayName, contentType: type, byteSize: stored.byteSize, checksum: stored.checksum, storageKey: stored.storageKey, ...actorFields(actor) },
        select: { id: true, displayName: true, contentType: true, byteSize: true, createdAt: true },
      });
      await recordAudit(tx, actor, "CLUB_DOCUMENT_ADDED", row.id, "Uploaded a file to the club's documents.", { organizationId, contentType: type, byteSize: row.byteSize, scan: scanVerdict });
      return row;
    });
  } catch (error) {
    await deleteQuietly(stored.storageKey);
    throw error;
  }
}

/** Deletes one of this club's files: the row and the stored file. A made-up id and another club's file give the same "not found". */
export async function deleteClubDocument(organizationId: string, documentId: string, capabilities: Pick<ClubCapabilities, "editProfile">, actor: ClubDocumentActor): Promise<void> {
  if (!(await clubDocumentsAvailable(organizationId, capabilities))) throw new ClubDocumentError("FEATURE_OFF", "That page could not be found.");
  const removedKey = await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const document = await tx.clubDocument.findFirst({ where: { id: documentId, organizationId }, select: { id: true, storageKey: true, contentType: true, byteSize: true } });
    if (!document) throw new ClubDocumentError("DOCUMENT_NOT_FOUND", "That file could not be found.");
    const removed = await tx.clubDocument.deleteMany({ where: { id: document.id, organizationId } });
    if (removed.count === 0) throw new ClubDocumentError("DOCUMENT_NOT_FOUND", "That file could not be found.");
    await recordAudit(tx, actor, "CLUB_DOCUMENT_DELETED", document.id, "Deleted a file from the club's documents.", { organizationId, contentType: document.contentType, byteSize: document.byteSize });
    return document.storageKey;
  });
  // Deleted only after the row stopped pointing at it committed.
  await deleteQuietly(removedKey);
}

/**
 * The download for one of this club's files, or null when the club has no such file. Scoped to the club in the query. Always
 * an attachment with the verified type and the form uploads' safety headers; never cached. Each download is audited (ids,
 * type and size only); if that record can't be written the file is not sent.
 */
export async function clubDocumentResponse(organizationId: string, documentId: string, capabilities: Pick<ClubCapabilities, "editProfile">, actor: ClubDocumentActor): Promise<Response | null> {
  if (!(await clubDocumentsAvailable(organizationId, capabilities))) throw new ClubDocumentError("FEATURE_OFF", "That page could not be found.");
  const document = await getPrisma().clubDocument.findFirst({
    where: { id: documentId, organizationId },
    select: { id: true, displayName: true, contentType: true, storageKey: true, byteSize: true },
  });
  if (!document || !isAllowedAssetType(document.contentType)) return null;
  let response: Response;
  try {
    response = await eventAssetResponse({ displayName: document.displayName, contentType: document.contentType, storageKey: document.storageKey }, "attachment");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
  await recordAudit(null, actor, "CLUB_DOCUMENT_DOWNLOADED", document.id, "Downloaded a file from the club's documents.", { organizationId, contentType: document.contentType, byteSize: document.byteSize });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
