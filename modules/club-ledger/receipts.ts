import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  ALLOWED_ASSET_TYPES,
  bytesMatchType,
  deleteAsset,
  isAllowedAssetType,
  safeDisplayName,
  writeStoredFile,
  type AllowedAssetType,
} from "@/modules/events/asset-storage";
import { eventAssetResponse } from "@/modules/events/asset-response";
import {
  CLUB_LEDGER_RECEIPT_MAX_BYTES,
  CLUB_LEDGER_RECEIPT_PARTITION,
  clubLedgerReceiptFileMessages,
  type ClubLedgerReceiptFileCode,
} from "@/modules/club-ledger/receipt-rules";
import {
  ClubLedgerError,
  actorFields,
  auditActor,
  guardWrite,
  type ClubLedgerActor,
} from "@/modules/club-ledger/repository";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Receipt uploads on the club ledger (#1693, piece 3). One photo or PDF per line; replacing one is removing it and adding
 * another. The type comes from the file's bytes (the type a browser claims is only checked against it), the stored name
 * is generated, and the uploader's file name is kept only as a sanitized label. The caller (the receipt route) has
 * already checked the club role and the feature; the writes here check them again, and every read and write is scoped to
 * the club that owns the line, so another club's line id finds nothing.
 *
 * A voided line keeps its receipt: viewing and removing still work, adding to it does not. Removing records who and when
 * in the audit log (ids only) and deletes the file. The file stays as long as the line does; retention for uploads in
 * general is #151, not this change.
 */

export class ClubLedgerReceiptFileError extends ClubLedgerError {
  constructor(public readonly fileCode: ClubLedgerReceiptFileCode) {
    super(fileCode, clubLedgerReceiptFileMessages[fileCode]);
    this.name = "ClubLedgerReceiptFileError";
  }
}

/** What the bytes are, from their signature: null for anything not on the receipt allow-list (SVG and the like are never on it). */
function typeFromBytes(bytes: Uint8Array): AllowedAssetType | null {
  for (const type of Object.keys(ALLOWED_ASSET_TYPES)) {
    if (isAllowedAssetType(type) && bytesMatchType(bytes, type)) return type;
  }
  return null;
}

/** Older browsers and some phone pickers label real JPEGs and PDFs with these; map them before the check. */
const CLAIMED_TYPE_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "application/x-pdf": "application/pdf",
};

function normalizeClaimedType(claimedType: string): string {
  const claimed = claimedType.trim().toLowerCase();
  return CLAIMED_TYPE_ALIASES[claimed] ?? claimed;
}

/** The verified type of an upload, or the reason it is refused. A claimed type that disagrees with the bytes is refused. */
export function verifyReceiptUpload(bytes: Uint8Array, claimedType: string): AllowedAssetType {
  if (bytes.byteLength === 0) throw new ClubLedgerReceiptFileError("FILE_EMPTY");
  if (bytes.byteLength > CLUB_LEDGER_RECEIPT_MAX_BYTES) throw new ClubLedgerReceiptFileError("FILE_TOO_LARGE");
  const claimed = normalizeClaimedType(claimedType);
  // A claimed type of anything off the list (SVG, HTML, a script) is refused outright, whatever the bytes say.
  if (claimed && claimed !== "application/octet-stream" && !isAllowedAssetType(claimed)) throw new ClubLedgerReceiptFileError("FILE_TYPE_NOT_ALLOWED");
  const actual = typeFromBytes(bytes);
  if (!actual) throw new ClubLedgerReceiptFileError("FILE_TYPE_NOT_ALLOWED");
  if (isAllowedAssetType(claimed) && claimed !== actual) throw new ClubLedgerReceiptFileError("FILE_TYPE_NOT_ALLOWED");
  return actual;
}

async function deleteQuietly(storageKey: string | null | undefined) {
  if (!storageKey) return;
  try {
    await deleteAsset(storageKey);
  } catch (error) {
    // The line no longer points at it; a leftover file is worth a log line but never fails the request.
    logError("Could not delete a stored club ledger receipt file", error);
  }
}

/** Takes the line's row lock for the rest of the transaction, so two overlapping changes to one line queue. */
async function lockEntry(tx: Parameters<typeof guardWrite>[0], organizationId: string, entryId: string) {
  await tx.$queryRaw`SELECT "id" FROM "ClubLedgerEntry" WHERE "id" = ${entryId} AND "organizationId" = ${organizationId} FOR UPDATE`;
  return tx.clubLedgerEntry.findFirst({
    where: { id: entryId, organizationId },
    select: { id: true, kind: true, voidedAt: true, receiptStorageKey: true },
  });
}

export async function addClubLedgerReceipt(
  organizationId: string,
  entryId: string,
  upload: { bytes: Uint8Array; claimedType: string; fileName: string },
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubLedgerActor,
) {
  const type = verifyReceiptUpload(upload.bytes, upload.claimedType);
  const fileName = safeDisplayName(upload.fileName, type);
  let written: { storageKey: string; byteSize: number; checksum: string } | null = null;
  try {
    // The club and the line are checked before any bytes are written, so a refused request leaves no file behind.
    await getPrisma().$transaction(async (tx) => {
      await guardWrite(tx, organizationId, capabilities);
      const line = await tx.clubLedgerEntry.findFirst({ where: { id: entryId, organizationId }, select: { id: true } });
      if (!line) throw new ClubLedgerError("ENTRY_NOT_FOUND", "That line could not be found.");
    });
    written = await writeStoredFile(`${CLUB_LEDGER_RECEIPT_PARTITION}/${organizationId}`, ALLOWED_ASSET_TYPES[type].extension, upload.bytes);
    const stored = written;
    const who = actorFields(actor);
    await getPrisma().$transaction(async (tx) => {
      await guardWrite(tx, organizationId, capabilities);
      const line = await lockEntry(tx, organizationId, entryId);
      if (!line) throw new ClubLedgerError("ENTRY_NOT_FOUND", "That line could not be found.");
      if (line.voidedAt) throw new ClubLedgerError("ALREADY_VOIDED", "That line was voided. A receipt can't be added to it.");
      if (line.receiptStorageKey) throw new ClubLedgerError("RECEIPT_EXISTS", "That line already has a receipt. Remove it first to attach a different one.");
      await tx.clubLedgerEntry.update({
        where: { id: entryId },
        data: {
          receiptStorageKey: stored.storageKey,
          receiptFileName: fileName,
          receiptContentType: type,
          receiptByteSize: stored.byteSize,
          receiptChecksum: stored.checksum,
          receiptAddedAt: new Date(),
          receiptAddedByAccountId: who.accountId,
          receiptAddedByUserId: who.userId,
        },
      });
      const audit = auditActor(actor);
      await writeAuditLog({
        ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
        action: "CLUB_LEDGER_RECEIPT_ADDED",
        entityType: "ClubLedgerEntry",
        entityId: entryId,
        summary: "Attached a receipt to a club ledger line.",
        metadata: { organizationId, entryId, byteSize: stored.byteSize, contentType: type, ...audit.metadata },
      }, tx);
    }, { timeout: 15000 });
    return { id: entryId, fileName, contentType: type, byteSize: stored.byteSize };
  } catch (error) {
    // Anything that went wrong after the file was written: the line does not point at it, so it is deleted.
    await deleteQuietly(written?.storageKey);
    throw error;
  }
}

export async function removeClubLedgerReceipt(
  organizationId: string,
  entryId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubLedgerActor,
) {
  const removedKey = await getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const line = await lockEntry(tx, organizationId, entryId);
    if (!line) throw new ClubLedgerError("ENTRY_NOT_FOUND", "That line could not be found.");
    if (!line.receiptStorageKey) throw new ClubLedgerError("RECEIPT_NOT_FOUND", "That line has no receipt.");
    await tx.clubLedgerEntry.update({
      where: { id: entryId },
      data: {
        receiptStorageKey: null,
        receiptFileName: null,
        receiptContentType: null,
        receiptByteSize: null,
        receiptChecksum: null,
        receiptAddedAt: null,
        receiptAddedByAccountId: null,
        receiptAddedByUserId: null,
      },
    });
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_LEDGER_RECEIPT_REMOVED",
      entityType: "ClubLedgerEntry",
      entityId: entryId,
      summary: "Removed the receipt from a club ledger line.",
      metadata: { organizationId, entryId, ...audit.metadata },
    }, tx);
    return line.receiptStorageKey;
  }, { timeout: 15000 });
  // Deleted only after the line stopped pointing at it committed.
  await deleteQuietly(removedKey);
  return { id: entryId };
}

/**
 * The response for one line's receipt, or null when the club has no such line or the line has no receipt. Scoped to the
 * club in the query, so another club's line id gets the same answer as a line with no receipt. Photos open in the
 * browser; a PDF is always offered as a download. Never cached.
 */
export async function clubLedgerReceiptResponse(organizationId: string, entryId: string): Promise<Response | null> {
  const line = await getPrisma().clubLedgerEntry.findFirst({
    where: { id: entryId, organizationId },
    select: { receiptStorageKey: true, receiptFileName: true, receiptContentType: true },
  });
  if (!line?.receiptStorageKey || !line.receiptContentType || !isAllowedAssetType(line.receiptContentType)) return null;
  let response: Response;
  try {
    response = await eventAssetResponse(
      { displayName: line.receiptFileName ?? `receipt.${ALLOWED_ASSET_TYPES[line.receiptContentType].extension}`, contentType: line.receiptContentType, storageKey: line.receiptStorageKey },
      "inline",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
  response.headers.set("Cache-Control", "private, no-store");
  if (line.receiptContentType.startsWith("image/")) {
    // A picture opened on its own page still needs to be allowed to draw itself; nothing else is permitted.
    response.headers.set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  }
  return response;
}
