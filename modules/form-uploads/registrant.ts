import "server-only";

import { isArchivedReadOnly } from "@/modules/events/archived-read-only";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { deleteAsset } from "@/modules/events/asset-storage";
import { FORM_UPLOAD_MAX_FILES_PER_FIELD, FormUploadError, PROTECTED_FORM_UPLOAD_PURPOSES, formUploadRetention, readsAsHealthDocument, type FormUploadType } from "@/modules/form-uploads/policy";
import { FORMER_ATTENDEE_NAME, FORMER_OWNER, listUploadAttendees, uploadOwner } from "@/modules/form-uploads/attendees";
import { publishedFileFields, storeFormUpload } from "@/modules/form-uploads/repository";

/**
 * The registrant's side of form file uploads (#151): from their private registration link they may add files to the file
 * questions of the form they registered with, and remove their own. They are never given a file back to download. The
 * caller has already resolved the link to one registration; nothing here trusts an id the browser chose without checking it
 * belongs to that registration.
 */

export type RegistrantUploadAccess = { registrationId: string; eventId: string };

export type RegistrantUploadField = {
  /** Unique on the page: the question, and the person for a per-person question (#2361). */
  entryKey: string;
  fieldKey: string;
  /** Who a file added here is for; null for a question of the whole registration. */
  attendeeId: string | null;
  /** The person these files belong to, or null for files of the whole registration. */
  personName: string | null;
  label: string;
  helpText: string;
  /** False when the question no longer takes files: what was added can still be seen and removed. */
  canAdd: boolean;
  allowedTypes: FormUploadType[];
  maxBytes: number;
  maxFiles: number;
  files: Array<{ id: string; fileName: string; byteSize: number }>;
};

const ACTIVE_STATUSES = new Set(["SUBMITTED", "CONFIRMED", "WAITLISTED"]);

/**
 * The file questions of one form that accept files right now, in the published form's order: uploads on, a non-health
 * purpose and wording. The public form's note and the private page both read this, so they agree.
 */
async function openUploadFields(eventId: string, registrationFormId: string) {
  const settings = await getPrisma().formUploadFieldSetting.findMany({
    where: { eventId, registrationFormId, enabled: true },
    select: { fieldKey: true, fieldLabel: true, purpose: true, allowedTypes: true, maxBytes: true },
  });
  if (settings.length === 0) return [];
  const fields = await publishedFileFields(registrationFormId);
  return fields.flatMap((field) => {
    const setting = settings.find((row) => row.fieldKey === field.key);
    if (!setting || (PROTECTED_FORM_UPLOAD_PURPOSES as readonly string[]).includes(setting.purpose) || readsAsHealthDocument(setting.fieldKey, setting.fieldLabel)) return [];
    return [{ field, setting }];
  });
}

/** The registration's form, or null when this registration has no files page: club, inactive, or past the retention year. */
async function uploadFormId(access: RegistrantUploadAccess, now: Date) {
  const registration = await getPrisma().registration.findFirst({
    where: { id: access.registrationId, eventId: access.eventId },
    select: {
      status: true,
      clubRegistration: { select: { id: true } },
      event: { select: { endsAt: true, timezone: true, archivedAt: true, isBillingContainer: true } },
      publicFormSubmission: { select: { formVersion: { select: { formId: true } } } },
    },
  });
  const formId = registration?.publicFormSubmission?.formVersion.formId;
  if (!registration || !formId || registration.clubRegistration || !ACTIVE_STATUSES.has(registration.status)) return null;
  if (formUploadRetention(registration.event.endsAt, registration.event.timezone).expiresAt <= now) return null;
  return { formId, archived: isArchivedReadOnly(registration.event) };
}

/**
 * The file questions this registration can add files to, then any other question it already has files on (uploads turned
 * off, or the question changed), which only allows removing them. Empty for a registration that has no files page.
 */
export async function getRegistrantUploadFields(access: RegistrantUploadAccess, now: Date = new Date()): Promise<RegistrantUploadField[]> {
  const target = await uploadFormId(access, now);
  if (!target) return [];
  const { formId, archived } = target;
  const client = getPrisma();
  const open = await openUploadFields(access.eventId, formId);
  const uploads = await client.formUpload.findMany({
    where: { eventId: access.eventId, registrationId: access.registrationId, registrationFormId: formId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, fieldKey: true, attendeeId: true, attendeePersonId: true, displayName: true, byteSize: true },
  });
  const attendees = open.some(({ field }) => field.perPerson) || uploads.some((upload) => upload.attendeeId)
    ? await listUploadAttendees(access)
    : [];
  const owned = uploads.map((upload) => ({ ...upload, owner: uploadOwner(upload, attendees) }));
  const entry = (fieldKey: string, owner: string) => ({
    entryKey: owner ? `${fieldKey}-${owner}` : fieldKey,
    fieldKey,
    attendeeId: owner && owner !== FORMER_OWNER ? owner : null,
    personName: owner ? attendees.find((attendee) => attendee.id === owner)?.name ?? FORMER_ATTENDEE_NAME : null,
    maxFiles: FORM_UPLOAD_MAX_FILES_PER_FIELD,
    files: owned.filter((upload) => upload.fieldKey === fieldKey && upload.owner === owner).map((upload) => ({ id: upload.id, fileName: upload.displayName, byteSize: upload.byteSize })),
  });
  const result: RegistrantUploadField[] = open.flatMap(({ field, setting }) => (
    (field.perPerson ? attendees.map((attendee) => attendee.id) : [""]).map((owner) => ({
      ...entry(field.key, owner),
      label: field.label,
      helpText: field.helpText ?? "",
      canAdd: true,
      allowedTypes: setting.allowedTypes as FormUploadType[],
      maxBytes: setting.maxBytes,
    }))
  ));
  // Files with no open place: the question takes none now, or the person they were added for is gone.
  const closed = [...new Map(owned
    .map((upload) => ({ fieldKey: upload.fieldKey, owner: upload.owner, entryKey: entry(upload.fieldKey, upload.owner).entryKey }))
    .filter((upload) => !result.some((field) => field.entryKey === upload.entryKey))
    .map((upload) => [upload.entryKey, upload] as const)).values()];
  // An archived event (#159) lists only what was added, with nothing to add.
  const shown = archived ? result.filter((field) => field.files.length > 0).map((field) => ({ ...field, canAdd: false })) : result;
  if (closed.length === 0) return shown;
  const settings = await client.formUploadFieldSetting.findMany({
    where: { eventId: access.eventId, registrationFormId: formId },
    select: { fieldKey: true, fieldLabel: true },
  });
  return [...shown, ...closed.map(({ fieldKey, owner }) => ({
    ...entry(fieldKey, owner),
    label: settings.find((row) => row.fieldKey === fieldKey)?.fieldLabel ?? "Uploaded file",
    helpText: "",
    canAdd: false,
    allowedTypes: [],
    maxBytes: 0,
  }))];
}

/** Adds one file to one of the registration's open file questions. Every rule of `storeFormUpload` applies. */
export async function addRegistrantUpload(
  access: RegistrantUploadAccess,
  input: { fieldKey: string; attendeeId?: string | null; bytes: Uint8Array; claimedType: string; fileName: string },
  now: Date = new Date(),
) {
  const formId = (await uploadFormId(access, now))?.formId;
  if (!formId || !(await openUploadFields(access.eventId, formId)).some(({ field }) => field.key === input.fieldKey)) throw new FormUploadError("UPLOADS_OFF");
  await storeFormUpload({
    eventId: access.eventId,
    registrationFormId: formId,
    fieldKey: input.fieldKey,
    registrationId: access.registrationId,
    attendeeId: input.attendeeId,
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
  return (await openUploadFields(eventId, registrationFormId)).map(({ field }) => field.key);
}
