import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { eventRoles } from "@/modules/access/permissions";
import { ALLOWED_ASSET_TYPES, bytesMatchType, deleteAsset, isAllowedAssetType, safeDisplayName, writeStoredFile, type AllowedAssetType } from "@/modules/events/asset-storage";
import { eventAssetResponse } from "@/modules/events/asset-response";
import { createFormUploadAccessToken, verifyFormUploadAccessToken } from "@/modules/form-uploads/access-token";
import {
  FormUploadError,
  PROTECTED_FORM_UPLOAD_PURPOSES,
  formUploadRetention,
  isFormUploadType,
  mayOpenFormUploads,
  readsAsHealthDocument,
  validateFormUploadSetting,
  type FormUploadActor,
  type FormUploadSettingInput,
} from "@/modules/form-uploads/policy";

/**
 * Permissioned form file uploads (#151), non-health purposes only. Files use the event-asset storage pipeline: a generated
 * non-public key, the type read from the bytes, the stored name never the uploader's. A file is reachable only through a
 * short-lived access token issued to a person whose role the field names, and every issue, read, write and deletion is
 * audited with ids only (never the file name, the storage key or the file's contents).
 *
 * Nothing outside this module reads `FormUpload`: it is not in exports, reports, analytics, emails or public pages.
 */

const PARTITION = "form-uploads";

/** The verified type of the bytes, or why the file is refused. A claimed type that disagrees with the bytes is refused. */
export function verifyFormUploadBytes(
  bytes: Uint8Array,
  claimedType: string,
  rules: { allowedTypes: readonly string[]; maxBytes: number },
): AllowedAssetType {
  if (bytes.byteLength === 0) throw new FormUploadError("FILE_EMPTY");
  if (bytes.byteLength > rules.maxBytes) throw new FormUploadError("FILE_TOO_LARGE");
  const claimed = claimedType.trim().toLowerCase();
  const aliases: Record<string, string> = { "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "application/x-pdf": "application/pdf" };
  const normalized = aliases[claimed] ?? claimed;
  if (normalized && normalized !== "application/octet-stream" && !isAllowedAssetType(normalized)) throw new FormUploadError("FILE_TYPE_NOT_ALLOWED");
  const actual = (Object.keys(ALLOWED_ASSET_TYPES) as AllowedAssetType[]).find((type) => bytesMatchType(bytes, type));
  if (!actual || !isFormUploadType(actual) || !rules.allowedTypes.includes(actual)) throw new FormUploadError("FILE_TYPE_NOT_ALLOWED");
  if (isAllowedAssetType(normalized) && normalized !== actual) throw new FormUploadError("FILE_TYPE_NOT_ALLOWED");
  return actual;
}

/** Saves a field's upload setting (a staff action; the route checks MANAGE_FORMS first). Health purposes are refused and nothing is stored. */
export async function saveFormUploadFieldSetting(
  input: FormUploadSettingInput & { eventId: string; registrationFormId: string; enabled: boolean },
  actorUserId: string,
) {
  const setting = validateFormUploadSetting(input);
  const client = getPrisma();
  const form = await client.registrationForm.findFirst({ where: { id: input.registrationFormId, eventId: input.eventId }, select: { id: true } });
  if (!form) throw new FormUploadError("FIELD_NOT_FOUND");
  const data = {
    fieldLabel: setting.fieldLabel,
    enabled: input.enabled,
    purpose: setting.purpose,
    retentionRule: setting.retentionRule,
    authorizedRoles: setting.authorizedRoles,
    allowedTypes: setting.allowedTypes,
    maxBytes: setting.maxBytes,
    updatedByUserId: actorUserId,
  };
  return client.$transaction(async (tx) => {
    const saved = await tx.formUploadFieldSetting.upsert({
      where: { registrationFormId_fieldKey: { registrationFormId: input.registrationFormId, fieldKey: setting.fieldKey } },
      create: { ...data, eventId: input.eventId, registrationFormId: input.registrationFormId, fieldKey: setting.fieldKey },
      update: data,
    });
    await writeAuditLog({
      eventId: input.eventId,
      actorUserId,
      action: "FORM_UPLOAD_SETTING_SAVED",
      entityType: "FormUploadFieldSetting",
      entityId: saved.id,
      summary: input.enabled ? "Turned on file uploads for a form field." : "Saved file upload settings for a form field (off).",
      metadata: { eventId: input.eventId, registrationFormId: input.registrationFormId, fieldKey: setting.fieldKey, purpose: setting.purpose, enabled: input.enabled },
    }, tx);
    return saved;
  });
}

/**
 * Stores one upload. The caller has already decided the person may submit this form (the public form flow does); this
 * checks the field's own rules: uploads on, a non-health purpose, size and type from the bytes. Nothing is written to
 * disk for a refused file, and a file whose row could not be saved is deleted.
 */
export async function storeFormUpload(input: {
  eventId: string;
  registrationFormId: string;
  fieldKey: string;
  registrationId?: string | null;
  upload: { bytes: Uint8Array; claimedType: string; fileName: string };
  uploadedByUserId?: string | null;
}) {
  const client = getPrisma();
  const setting = await client.formUploadFieldSetting.findUnique({
    where: { registrationFormId_fieldKey: { registrationFormId: input.registrationFormId, fieldKey: input.fieldKey } },
  });
  if (!setting || setting.eventId !== input.eventId) throw new FormUploadError("FIELD_NOT_FOUND");
  if (!setting.enabled) throw new FormUploadError("UPLOADS_OFF");
  // Settings are validated when saved; checked again here so a row written any other way still cannot take a health file.
  if ((PROTECTED_FORM_UPLOAD_PURPOSES as readonly string[]).includes(setting.purpose) || readsAsHealthDocument(setting.fieldKey, setting.fieldLabel)) {
    throw new FormUploadError("PURPOSE_PROTECTED");
  }
  const type = verifyFormUploadBytes(input.upload.bytes, input.upload.claimedType, setting);
  const event = await client.event.findUnique({ where: { id: input.eventId }, select: { startsAt: true, timezone: true } });
  if (!event) throw new FormUploadError("FIELD_NOT_FOUND");
  const { retentionYear, expiresAt } = formUploadRetention(event.startsAt, event.timezone);
  const stored = await writeStoredFile(`${PARTITION}/${input.eventId}`, ALLOWED_ASSET_TYPES[type].extension, input.upload.bytes);
  try {
    return await client.$transaction(async (tx) => {
      const row = await tx.formUpload.create({
        data: {
          eventId: input.eventId,
          registrationFormId: input.registrationFormId,
          fieldKey: input.fieldKey,
          registrationId: input.registrationId ?? null,
          purpose: setting.purpose,
          displayName: safeDisplayName(input.upload.fileName, type),
          contentType: type,
          byteSize: stored.byteSize,
          checksum: stored.checksum,
          storageKey: stored.storageKey,
          retentionYear,
          expiresAt,
          uploadedByUserId: input.uploadedByUserId ?? null,
        },
        select: { id: true, purpose: true, contentType: true, byteSize: true, retentionYear: true },
      });
      await writeAuditLog({
        eventId: input.eventId,
        ...(input.uploadedByUserId ? { actorUserId: input.uploadedByUserId } : {}),
        action: "FORM_UPLOAD_ADDED",
        entityType: "FormUpload",
        entityId: row.id,
        summary: "A file was uploaded to a form field.",
        metadata: { eventId: input.eventId, fieldKey: input.fieldKey, purpose: row.purpose, contentType: row.contentType, byteSize: row.byteSize, retentionYear: row.retentionYear },
      }, tx);
      return row;
    });
  } catch (error) {
    try {
      await deleteAsset(stored.storageKey);
    } catch (cleanupError) {
      logError("Could not delete a form upload whose record was not saved", cleanupError);
    }
    throw error;
  }
}

/** Loads the file and the roles its field names, scoped to the event so another event's id finds nothing. */
async function findUploadForAccess(eventId: string, uploadId: string) {
  const client = getPrisma();
  const upload = await client.formUpload.findFirst({
    where: { id: uploadId, eventId },
    select: { id: true, eventId: true, registrationFormId: true, fieldKey: true, purpose: true, displayName: true, contentType: true, storageKey: true, byteSize: true },
  });
  if (!upload) throw new FormUploadError("UPLOAD_NOT_FOUND");
  const setting = await client.formUploadFieldSetting.findUnique({
    where: { registrationFormId_fieldKey: { registrationFormId: upload.registrationFormId, fieldKey: upload.fieldKey } },
    select: { authorizedRoles: true },
  });
  // A field whose setting is gone names no roles, so only a system administrator can still open its files.
  const authorizedRoles = (setting?.authorizedRoles ?? []).filter((role) => (eventRoles as readonly string[]).includes(role));
  return { upload, authorizedRoles };
}

/** Issues a short-lived link to one file for one authorized person. A refusal is audited without the file's details. */
export async function issueFormUploadAccess(input: { eventId: string; uploadId: string; actor: FormUploadActor; now?: Date }) {
  const now = input.now ?? new Date();
  const { upload, authorizedRoles } = await findUploadForAccess(input.eventId, input.uploadId);
  if (!mayOpenFormUploads(input.actor, authorizedRoles)) {
    await writeAuditLog({
      eventId: input.eventId,
      actorUserId: input.actor.userId,
      action: "FORM_UPLOAD_ACCESS_DENIED",
      entityType: "FormUpload",
      entityId: upload.id,
      summary: "Someone tried to open a form file their role does not allow.",
      metadata: { eventId: input.eventId, fieldKey: upload.fieldKey },
    });
    throw new FormUploadError("ACCESS_DENIED");
  }
  const { token, expiresAt } = createFormUploadAccessToken({ uploadId: upload.id, userId: input.actor.userId, now });
  await writeAuditLog({
    eventId: input.eventId,
    actorUserId: input.actor.userId,
    action: "FORM_UPLOAD_ACCESS_GRANTED",
    entityType: "FormUpload",
    entityId: upload.id,
    summary: "A short-lived link to a form file was issued.",
    metadata: { eventId: input.eventId, fieldKey: upload.fieldKey, purpose: upload.purpose, expiresAt: expiresAt.toISOString() },
  });
  return { token, expiresAt };
}

/** Opens one file for a token's owner. The token, the role and the event are all checked again, and the read is audited. Never cached. */
export async function readFormUpload(input: { eventId: string; uploadId: string; token: string; actor: FormUploadActor; now?: Date }) {
  const now = input.now ?? new Date();
  verifyFormUploadAccessToken(input.token, { uploadId: input.uploadId, userId: input.actor.userId, now });
  const { upload, authorizedRoles } = await findUploadForAccess(input.eventId, input.uploadId);
  if (!mayOpenFormUploads(input.actor, authorizedRoles)) throw new FormUploadError("ACCESS_DENIED");
  let response: Response;
  try {
    response = await eventAssetResponse({ displayName: upload.displayName, contentType: upload.contentType, storageKey: upload.storageKey }, "attachment");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") throw new FormUploadError("UPLOAD_NOT_FOUND");
    throw error;
  }
  await writeAuditLog({
    eventId: input.eventId,
    actorUserId: input.actor.userId,
    action: "FORM_UPLOAD_READ",
    entityType: "FormUpload",
    entityId: upload.id,
    summary: "A form file was opened.",
    metadata: { eventId: input.eventId, fieldKey: upload.fieldKey, purpose: upload.purpose, byteSize: upload.byteSize },
  });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/**
 * Deletes every upload past its keep-until time that is not on a retention hold: the file first, then the row with its
 * audit entry. A failure is logged and the upload is tried again on the next run (a file already gone counts as deleted),
 * so a row never outlives its file for more than one run.
 */
export async function deleteExpiredFormUploads(now: Date = new Date(), limit = 200) {
  const client = getPrisma();
  const due = await client.formUpload.findMany({
    where: { expiresAt: { lte: now }, heldAt: null },
    orderBy: { expiresAt: "asc" },
    take: limit,
    select: { id: true, eventId: true, fieldKey: true, storageKey: true, retentionYear: true },
  });
  let deleted = 0;
  for (const upload of due) {
    try {
      await deleteAsset(upload.storageKey);
      await client.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.formUpload.delete({ where: { id: upload.id } });
        await writeAuditLog({
          eventId: upload.eventId,
          action: "FORM_UPLOAD_EXPIRED_DELETED",
          entityType: "FormUpload",
          entityId: upload.id,
          summary: "A form file was deleted at the end of its retention year.",
          metadata: { eventId: upload.eventId, fieldKey: upload.fieldKey, retentionYear: upload.retentionYear },
        }, tx);
      });
      deleted += 1;
    } catch (error) {
      logError("Could not delete an expired form upload", error);
    }
  }
  return { deleted, remaining: due.length - deleted };
}

/** The stored keys of an event's uploads, for event deletion to remove the files once the rows are gone. */
export async function listFormUploadStorageKeys(eventId: string, client: Pick<Prisma.TransactionClient, "formUpload"> = getPrisma()) {
  const rows = await client.formUpload.findMany({ where: { eventId }, select: { storageKey: true } });
  return rows.map((row) => row.storageKey);
}
