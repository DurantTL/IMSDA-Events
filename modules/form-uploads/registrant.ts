import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deleteAsset } from "@/modules/events/asset-storage";
import { FORM_UPLOAD_MAX_FILES_PER_FIELD, FormUploadError, formUploadRetention, type FormUploadType } from "@/modules/form-uploads/policy";
import { listFormUploadSettings, publishedFileFields, storeFormUpload } from "@/modules/form-uploads/repository";

/**
 * The registrant's side of form file uploads (#151): from their private registration link they may add files to the file
 * questions of the form they registered with, and remove their own. They are never given a file back to download. The
 * caller has already resolved the link to one registration; nothing here trusts an id the browser chose without checking it
 * belongs to that registration.
 */

export type RegistrantUploadAccess = { registrationId: string; eventId: string };

export type RegistrantUploadField = {
  fieldKey: string;
  label: string;
  helpText: string;
  allowedTypes: FormUploadType[];
  maxBytes: number;
  maxFiles: number;
  files: Array<{ id: string; fileName: string; byteSize: number }>;
};

const ACTIVE_STATUSES = new Set(["SUBMITTED", "CONFIRMED", "WAITLISTED"]);

/**
 * The registration's file questions that accept files right now, or an empty list: an active registration made with a
 * published form (not a club's, which the director manages in the club portal), before the end of the retention year.
 */
export async function getRegistrantUploadFields(access: RegistrantUploadAccess, now: Date = new Date()): Promise<RegistrantUploadField[]> {
  const client = getPrisma();
  const registration = await client.registration.findFirst({
    where: { id: access.registrationId, eventId: access.eventId },
    select: {
      status: true,
      clubRegistration: { select: { id: true } },
      event: { select: { endsAt: true, timezone: true } },
      publicFormSubmission: { select: { formVersion: { select: { formId: true } } } },
    },
  });
  const formId = registration?.publicFormSubmission?.formVersion.formId;
  if (!registration || !formId || registration.clubRegistration || !ACTIVE_STATUSES.has(registration.status)) return [];
  if (formUploadRetention(registration.event.endsAt, registration.event.timezone).expiresAt <= now) return [];
  const settings = await client.formUploadFieldSetting.findMany({
    where: { eventId: access.eventId, registrationFormId: formId, enabled: true },
    select: { fieldKey: true, allowedTypes: true, maxBytes: true },
  });
  if (settings.length === 0) return [];
  // The published form decides which questions are shown, in its order; a question reading as a health field is left out.
  const fields = await publishedFileFields(formId);
  const uploads = await client.formUpload.findMany({
    where: { eventId: access.eventId, registrationId: access.registrationId, registrationFormId: formId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, fieldKey: true, displayName: true, byteSize: true },
  });
  return fields.flatMap((field) => {
    const setting = settings.find((row) => row.fieldKey === field.key);
    if (!setting) return [];
    return [{
      fieldKey: field.key,
      label: field.label,
      helpText: field.helpText ?? "",
      allowedTypes: setting.allowedTypes as FormUploadType[],
      maxBytes: setting.maxBytes,
      maxFiles: FORM_UPLOAD_MAX_FILES_PER_FIELD,
      files: uploads.filter((upload) => upload.fieldKey === field.key).map((upload) => ({ id: upload.id, fileName: upload.displayName, byteSize: upload.byteSize })),
    }];
  });
}

/** Adds one file to one of the registration's open file questions. Every rule of `storeFormUpload` applies. */
export async function addRegistrantUpload(
  access: RegistrantUploadAccess,
  input: { fieldKey: string; bytes: Uint8Array; claimedType: string; fileName: string },
  now: Date = new Date(),
) {
  const fields = await getRegistrantUploadFields(access, now);
  if (!fields.some((field) => field.fieldKey === input.fieldKey)) throw new FormUploadError("UPLOADS_OFF");
  const registration = await getPrisma().registration.findFirst({
    where: { id: access.registrationId, eventId: access.eventId },
    select: { publicFormSubmission: { select: { formVersion: { select: { formId: true } } } } },
  });
  const formId = registration?.publicFormSubmission?.formVersion.formId;
  if (!formId) throw new FormUploadError("UPLOADS_OFF");
  await storeFormUpload({
    eventId: access.eventId,
    registrationFormId: formId,
    fieldKey: input.fieldKey,
    registrationId: access.registrationId,
    upload: { bytes: input.bytes, claimedType: input.claimedType, fileName: input.fileName },
    now,
  });
  return getRegistrantUploadFields(access, now);
}

/** Removes one of this registration's own files. A file on a retention hold is kept, and the registrant is not told why. */
export async function removeRegistrantUpload(access: RegistrantUploadAccess, uploadId: string, now: Date = new Date()) {
  const client = getPrisma();
  const fields = await getRegistrantUploadFields(access, now);
  const upload = await client.formUpload.findFirst({
    where: { id: uploadId, eventId: access.eventId, registrationId: access.registrationId },
    select: { id: true, fieldKey: true, storageKey: true },
  });
  if (!upload || !fields.some((field) => field.fieldKey === upload.fieldKey)) throw new FormUploadError("UPLOAD_NOT_FOUND");
  await client.$transaction(async (tx) => {
    // Delete only while no hold is on it, so a hold placed at the same moment wins.
    const removed = await tx.formUpload.deleteMany({ where: { id: upload.id, heldAt: null } });
    if (removed.count === 0) throw new FormUploadError("UPLOAD_KEPT");
    await writeAuditLog({
      eventId: access.eventId,
      action: "FORM_UPLOAD_REMOVED_BY_REGISTRANT",
      entityType: "FormUpload",
      entityId: upload.id,
      summary: "A registrant removed a file from their registration.",
      metadata: { eventId: access.eventId, fieldKey: upload.fieldKey },
    }, tx);
    // The file goes before the row's deletion commits: a file that cannot be deleted keeps its row for the sweep.
    await deleteAsset(upload.storageKey);
  });
  return getRegistrantUploadFields(access, now);
}

/** The field keys of one form that accept files, for the public form's note about adding them after registering. */
export async function listEnabledUploadFieldKeys(eventId: string, registrationFormId: string) {
  return (await listFormUploadSettings(eventId, registrationFormId)).filter((setting) => setting.enabled).map((setting) => setting.fieldKey);
}
