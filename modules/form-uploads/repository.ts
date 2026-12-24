import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { formatPersonName } from "@/lib/person-name";
import { eventRoles } from "@/modules/access/permissions";
import { ALLOWED_ASSET_TYPES, deleteAsset, safeDisplayName, writeStoredFile } from "@/modules/events/asset-storage";
import { eventAssetResponse } from "@/modules/events/asset-response";
import { FORMER_ATTENDEE_NAME, FORMER_OWNER, listUploadAttendees, uploadOwner } from "@/modules/form-uploads/attendees";
import { createFormUploadAccessToken, verifyFormUploadAccessToken } from "@/modules/form-uploads/access-token";
import { verifyFormUploadBytes } from "@/modules/form-uploads/verify";
import { formUploadScanner, type FormUploadScanVerdict } from "@/modules/form-uploads/scan";
import {
  FORM_UPLOAD_MAX_BYTES_PER_REGISTRATION,
  FORM_UPLOAD_MAX_FILES_PER_FIELD,
  FormUploadError,
  fileQuestionBlock,
  PROTECTED_FORM_UPLOAD_PURPOSES,
  formFieldIsHealthField,
  formUploadRetention,
  mayManageFormUploadHolds,
  mayOpenFormUploads,
  readsAsHealthDocument,
  type FormUploadFieldFacts,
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

/** Kept exported from here for the callers that already import it; the check itself is in `verify.ts`. */
export { verifyFormUploadBytes };

const PARTITION = "form-uploads";

type FormFieldInDefinition = { field: FormUploadFieldFacts; sectionTitle: string; perPerson: boolean };

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function textList(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** Every field in a stored form definition with its section title, read loosely so an odd shape never hides a field. */
function fieldsOfDefinition(definition: unknown): FormFieldInDefinition[] {
  const sections = (definition as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(sections)) return [];
  return sections.flatMap((section: { title?: unknown; fields?: unknown }) => {
    if (!section || typeof section !== "object" || !Array.isArray(section.fields)) return [];
    return section.fields.flatMap((raw: Record<string, unknown>) => {
      if (!raw || typeof raw !== "object" || typeof raw.key !== "string") return [];
      const optionLabels = raw.optionLabels && typeof raw.optionLabels === "object" ? (raw.optionLabels as Record<string, string>) : {};
      const field = {
        key: raw.key,
        label: text(raw.label),
        helpText: text(raw.helpText),
        type: (typeof raw.type === "string" ? raw.type : "TEXT") as FormUploadFieldFacts["type"],
        options: textList(raw.options),
        optionLabels,
        ...(typeof raw.optionSource === "string" ? { optionSource: raw.optionSource as never } : {}),
        ...(typeof raw.filterable === "boolean" ? { filterable: raw.filterable } : {}),
        ...(typeof raw.sensitive === "boolean" ? { sensitive: raw.sensitive } : {}),
      } satisfies FormUploadFieldFacts;
      return [{ field, sectionTitle: text(section.title), perPerson: raw.scope === "ATTENDEE" }];
    });
  });
}

/**
 * The form's OWN field for a key, from the stored definitions (never the client's key or label). `statuses` picks which
 * versions to read: saving a setting reads the draft and the published version (the field must exist in at least one,
 * and a health reading in either refuses it); storing a file reads only the published one, which is what people fill in.
 * Throws FIELD_NOT_FOUND when the key is in none of them or is not a file-upload question, and PURPOSE_PROTECTED when any
 * copy reads as a health field.
 */
async function requireNonHealthFormField(
  client: Pick<ReturnType<typeof getPrisma>, "registrationFormVersion">,
  registrationFormId: string,
  fieldKey: string,
  statuses: readonly ("DRAFT" | "PUBLISHED")[],
) {
  const versions = await client.registrationFormVersion.findMany({
    where: { formId: registrationFormId, status: { in: [...statuses] } },
    orderBy: { versionNumber: "desc" },
    select: { status: true, definition: true },
  });
  const found = versions.flatMap((version) => fieldsOfDefinition(version.definition).filter((entry) => entry.field.key === fieldKey));
  if (found.length === 0) throw new FormUploadError("FIELD_NOT_FOUND");
  const block = found.map((entry) => fileQuestionBlock(entry.field, entry.sectionTitle)).find(Boolean);
  if (block) throw new FormUploadError("PURPOSE_PROTECTED", block);
  const fileField = found.find((entry) => entry.field.type === "FILE");
  if (!fileField) throw new FormUploadError("FIELD_NOT_FOUND");
  return { ...fileField.field, perPerson: fileField.perPerson };
}

/** The published form's file-upload questions that do not read as health fields, in form order. */
export async function publishedFileFields(registrationFormId: string) {
  const version = await getPrisma().registrationFormVersion.findFirst({
    where: { formId: registrationFormId, status: "PUBLISHED" },
    orderBy: { versionNumber: "desc" },
    select: { definition: true },
  });
  return fieldsOfDefinition(version?.definition)
    .filter((entry) => entry.field.type === "FILE" && !formFieldIsHealthField(entry.field, entry.sectionTitle))
    .map((entry) => ({ ...entry.field, perPerson: entry.perPerson }));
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
  // The client's key and label are never trusted: the field must exist on the form, and its real wording is checked.
  const realField = await requireNonHealthFormField(client, input.registrationFormId, setting.fieldKey, ["DRAFT", "PUBLISHED"]);
  const data = {
    fieldLabel: realField.label,
    enabled: input.enabled,
    purpose: setting.purpose,
    retentionRule: setting.retentionRule,
    authorizedRoles: setting.authorizedRoles,
    allowedTypes: setting.allowedTypes,
    maxBytes: setting.maxBytes,
    updatedByUserId: actorUserId,
  };
  return client.$transaction(async (tx) => {
    const previous = await tx.formUploadFieldSetting.findUnique({
      where: { registrationFormId_fieldKey: { registrationFormId: input.registrationFormId, fieldKey: setting.fieldKey } },
    });
    const accessFacts = (row: { enabled: boolean; purpose: string; authorizedRoles: string[]; allowedTypes: string[]; maxBytes: number }) =>
      ({ enabled: row.enabled, purpose: row.purpose, authorizedRoles: row.authorizedRoles, allowedTypes: row.allowedTypes, maxBytes: row.maxBytes });
    const before = previous ? accessFacts(previous) : null;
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
      metadata: { eventId: input.eventId, registrationFormId: input.registrationFormId, fieldKey: setting.fieldKey, purpose: setting.purpose, enabled: input.enabled, before, after: accessFacts(data) },
    }, tx);
    return saved;
  });
}

/** The saved upload settings of one form, for the form builder (the route checks MANAGE_FORMS first). */
export async function listFormUploadSettings(eventId: string, registrationFormId: string) {
  return getPrisma().formUploadFieldSetting.findMany({
    where: { eventId, registrationFormId },
    select: { fieldKey: true, enabled: true, purpose: true, retentionRule: true, authorizedRoles: true, allowedTypes: true, maxBytes: true },
    orderBy: { fieldKey: "asc" },
  });
}

async function scanUpload(bytes: Uint8Array, contentType: string): Promise<FormUploadScanVerdict> {
  let verdict: FormUploadScanVerdict;
  try {
    verdict = await formUploadScanner.scan({ bytes, contentType });
  } catch (error) {
    logError("The form upload scanner failed", error);
    throw new FormUploadError("SCAN_UNAVAILABLE");
  }
  if (verdict === "REJECTED") throw new FormUploadError("FILE_REJECTED");
  return verdict;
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
  /** Required for a question asked of each person (#2361), refused for any other. */
  attendeeId?: string | null;
  upload: { bytes: Uint8Array; claimedType: string; fileName: string };
  uploadedByUserId?: string | null;
  now?: Date;
}) {
  const client = getPrisma();
  const setting = await client.formUploadFieldSetting.findUnique({
    where: { registrationFormId_fieldKey: { registrationFormId: input.registrationFormId, fieldKey: input.fieldKey } },
  });
  if (!setting || setting.eventId !== input.eventId) throw new FormUploadError("FIELD_NOT_FOUND");
  if (!setting.enabled) throw new FormUploadError("UPLOADS_OFF");
  // Settings are validated when saved; checked again here, against the published form as it is now, so a setting written
  // any other way, or a field reworded or flagged since, still cannot take a health file.
  if ((PROTECTED_FORM_UPLOAD_PURPOSES as readonly string[]).includes(setting.purpose) || readsAsHealthDocument(setting.fieldKey, setting.fieldLabel)) {
    throw new FormUploadError("PURPOSE_PROTECTED");
  }
  // Whether the question is asked of each person is the published form's say, never the caller's.
  const { perPerson } = await requireNonHealthFormField(client, input.registrationFormId, input.fieldKey, ["PUBLISHED"]);
  const attendeeId = input.attendeeId || null;
  if (perPerson !== Boolean(attendeeId) || (attendeeId && !input.registrationId)) throw new FormUploadError("ATTENDEE_NOT_FOUND");
  // The attendee must be on this registration, whatever id the browser sent.
  const findAttendee = (db: Pick<typeof client, "registrationAttendee">) => db.registrationAttendee.findFirst({
    where: { id: attendeeId!, registrationId: input.registrationId!, eventId: input.eventId },
    select: { personId: true },
  });
  const attendee = attendeeId ? await findAttendee(client) : null;
  if (attendeeId && !attendee) throw new FormUploadError("ATTENDEE_NOT_FOUND");
  const attendeePersonId = attendee?.personId ?? null;
  const type = verifyFormUploadBytes(input.upload.bytes, input.upload.claimedType, setting);
  // The file limit is per question, and per person for a question asked of each person (a substitute starts from none).
  const perField = input.registrationId
    ? { eventId: input.eventId, registrationId: input.registrationId, registrationFormId: input.registrationFormId, fieldKey: input.fieldKey, attendeeId, attendeePersonId }
    : null;
  const requireRoom = async (db: Pick<typeof client, "formUpload">) => {
    if (!perField) return;
    if (await db.formUpload.count({ where: perField }) >= FORM_UPLOAD_MAX_FILES_PER_FIELD) throw new FormUploadError("TOO_MANY_FILES");
    const { _sum } = await db.formUpload.aggregate({ where: { eventId: perField.eventId, registrationId: perField.registrationId }, _sum: { byteSize: true } });
    if ((_sum.byteSize ?? 0) + input.upload.bytes.byteLength > FORM_UPLOAD_MAX_BYTES_PER_REGISTRATION) throw new FormUploadError("REGISTRATION_STORAGE_FULL");
  };
  await requireRoom(client);
  const scan = await scanUpload(input.upload.bytes, type);
  const event = await client.event.findUnique({ where: { id: input.eventId }, select: { endsAt: true, timezone: true } });
  if (!event) throw new FormUploadError("FIELD_NOT_FOUND");
  // Recorded at upload for reference; the sweep works the date out again from the event's dates as they are then.
  const { retentionYear, expiresAt } = formUploadRetention(event.endsAt, event.timezone);
  // The year the file would be kept for is over, so it would be deleted at once.
  if (expiresAt <= (input.now ?? new Date())) throw new FormUploadError("UPLOADS_OFF");
  const stored = await writeStoredFile(`${PARTITION}/${input.eventId}`, ALLOWED_ASSET_TYPES[type].extension, input.upload.bytes);
  try {
    return await client.$transaction(async (tx) => {
      if (perField) {
        // One upload at a time per registration, so requests sent together cannot pass the file or size limit.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`form-upload:${perField.registrationId}`}, 0))`;
        await requireRoom(tx);
        // Checked again here, so a person removed or substituted while the file was read gets nothing attached.
        if (attendeeId && (await findAttendee(tx))?.personId !== attendeePersonId) throw new FormUploadError("ATTENDEE_NOT_FOUND");
      }
      const row = await tx.formUpload.create({
        data: {
          eventId: input.eventId,
          registrationFormId: input.registrationFormId,
          fieldKey: input.fieldKey,
          registrationId: input.registrationId ?? null,
          attendeeId,
          attendeePersonId,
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
        metadata: { eventId: input.eventId, fieldKey: input.fieldKey, ...(attendeeId ? { attendeeId } : {}), purpose: row.purpose, contentType: row.contentType, byteSize: row.byteSize, retentionYear: row.retentionYear, scan },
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

/**
 * The files on one registration that this person's role may open, for the staff registration panel. A file of a field
 * whose roles don't include theirs is left out altogether. Listing names is a read, so it is audited (ids only).
 */
export async function listRegistrationFormUploads(input: { eventId: string; registrationId: string; actor: FormUploadActor }) {
  const client = getPrisma();
  const uploads = await client.formUpload.findMany({
    where: { eventId: input.eventId, registrationId: input.registrationId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, registrationFormId: true, fieldKey: true, attendeeId: true, attendeePersonId: true, displayName: true, byteSize: true, retentionYear: true, heldAt: true, createdAt: true },
  });
  if (uploads.length === 0) return { files: [], canHold: mayManageFormUploadHolds(input.actor) };
  const settings = await client.formUploadFieldSetting.findMany({
    where: { eventId: input.eventId, registrationFormId: { in: [...new Set(uploads.map((upload) => upload.registrationFormId))] } },
    select: { registrationFormId: true, fieldKey: true, fieldLabel: true, authorizedRoles: true },
  });
  const attendees = uploads.some((upload) => upload.attendeeId) ? await listUploadAttendees(input) : [];
  // Staff check anonymizations by hand, so each person who is gone is named: by their record, or as anonymized (#2361).
  const formerIds = [...new Set(uploads.flatMap((upload) => (uploadOwner(upload, attendees) === FORMER_OWNER && upload.attendeePersonId ? [upload.attendeePersonId] : [])))];
  const formerPeople = formerIds.length === 0 ? [] : await client.person.findMany({
    where: { id: { in: formerIds } },
    select: { id: true, firstName: true, lastName: true, anonymizedAt: true },
  });
  const personName = (upload: (typeof uploads)[number]) => {
    if (!upload.attendeeId) return null;
    const current = attendees.find((attendee) => attendee.id === uploadOwner(upload, attendees));
    if (current) return current.name;
    const former = formerPeople.find((person) => person.id === upload.attendeePersonId);
    if (!former) return FORMER_ATTENDEE_NAME;
    return `${former.anonymizedAt ? "Anonymized person" : formatPersonName(former)} (no longer on this registration)`;
  };
  const files = uploads.flatMap((upload) => {
    const setting = settings.find((row) => row.registrationFormId === upload.registrationFormId && row.fieldKey === upload.fieldKey);
    if (!mayOpenFormUploads(input.actor, setting?.authorizedRoles ?? [])) return [];
    return [{
      id: upload.id,
      fieldLabel: setting?.fieldLabel ?? "Uploaded file",
      // Null for a file of the whole registration (#2361).
      personName: personName(upload),
      fileName: upload.displayName,
      byteSize: upload.byteSize,
      retentionYear: upload.retentionYear,
      held: upload.heldAt !== null,
      uploadedAt: upload.createdAt.toISOString(),
    }];
  });
  if (files.length > 0) {
    await writeAuditLog({
      eventId: input.eventId,
      actorUserId: input.actor.userId,
      action: "FORM_UPLOAD_LISTED",
      entityType: "Registration",
      entityId: input.registrationId,
      summary: "The list of a registration's uploaded files was viewed.",
      metadata: { eventId: input.eventId, fileCount: files.length },
    });
  }
  return { files, canHold: mayManageFormUploadHolds(input.actor) };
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

type UploadToDelete = { id: string; eventId: string; fieldKey: string; storageKey: string };

/** Registrations this person is on now, as account holder or attendee. */
function registrationsInvolving(person: Prisma.PersonWhereInput): Prisma.RegistrationWhereInput {
  return { OR: [{ accountHolderPerson: person }, { attendees: { some: { person } } }] };
}

/**
 * Registrations where every person on them now, holder and attendees alike, matches. `FormUpload` has no person of its own,
 * so files are only deleted automatically when nobody else is on the registration (or everyone else is anonymized too).
 * Who was on it before is checked separately (`sharedByHistory`).
 */
function registrationsOnlyOf(person: Prisma.PersonWhereInput): Prisma.RegistrationWhereInput {
  return { accountHolderPerson: person, attendees: { every: { person } } };
}

async function registrationIds(where: Prisma.RegistrationWhereInput) {
  return (await getPrisma().registration.findMany({ where, select: { id: true } })).map((row) => row.id);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * Registrations a person was on before: named in a transfer, substitution or amendment snapshot, or moved off it by a club
 * transfer. A person substituted out or removed has left no current row, but their files may still be there.
 */
async function pastRegistrationIds(personId: string) {
  const client = getPrisma();
  const attendee = { path: ["attendees"], array_contains: [{ personId }] };
  const holder = { path: ["registration", "accountHolder", "personId"], equals: personId };
  const [operations, moves] = await Promise.all([
    client.registrationOperation.findMany({
      where: { OR: [{ beforeSnapshot: attendee }, { afterSnapshot: attendee }, { beforeSnapshot: holder }, { afterSnapshot: holder }] },
      select: { registrationId: true },
    }),
    client.memberTransferRegistrationMove.findMany({
      where: { status: "APPROVED", transfer: { personId } },
      select: { fromRegistrationId: true },
    }),
  ]);
  return [
    ...operations.map((row) => row.registrationId),
    ...moves.flatMap((row) => (row.fromRegistrationId ? [row.fromRegistrationId] : [])),
  ];
}

/** Audit actions of edits that rewrite a registration's contact name in place, with no snapshot of who it was before. */
const IN_PLACE_EDIT_ACTIONS = [
  "REGISTRATION_UPDATED",
  "PUBLIC_REGISTRATION_CONTACT_UPDATED",
  "ATTENDEE_ACCOUNT_REGISTRATION_CONTACT_UPDATED",
];

function attendeeSnapshotName(profileSnapshot: unknown) {
  const profile = record(profileSnapshot);
  return [profile.firstName, profile.lastName].map((part) => (typeof part === "string" ? part.trim().toLowerCase() : "")).join("|");
}

/**
 * Of these registrations, the ones whose recorded history shows someone else: another person in a transfer, substitution or
 * amendment snapshot or a club transfer who is not `personId` or anonymized. A contact edit (staff, private link or
 * attendee account) or an import update rewrites names in place, and no record says whether that, or a changed attendee
 * name, was a spelling fix or a different person, so any of those also counts, as does a snapshot that cannot be read.
 * Such files are left for staff, because deleting cannot be undone.
 */
async function sharedByHistory(ids: string[], personId?: string) {
  const shared = new Set<string>();
  if (ids.length === 0) return shared;
  const client = getPrisma();
  const [operations, moves, edits, imports, current] = await Promise.all([
    client.registrationOperation.findMany({
      where: { registrationId: { in: ids } },
      select: { registrationId: true, beforeSnapshot: true, afterSnapshot: true },
    }),
    client.memberTransferRegistrationMove.findMany({
      where: { status: "APPROVED", fromRegistrationId: { in: ids } },
      select: { fromRegistrationId: true, transfer: { select: { personId: true } } },
    }),
    client.auditLog.findMany({
      where: { entityType: "Registration", entityId: { in: ids }, action: { in: IN_PLACE_EDIT_ACTIONS } },
      select: { entityId: true },
    }),
    client.importRecord.findMany({
      where: { status: "UPDATED", committedEntityId: { in: ids } },
      select: { committedEntityId: true },
    }),
    client.registrationAttendee.findMany({
      where: { registrationId: { in: ids } },
      select: { id: true, registrationId: true, profileSnapshot: true },
    }),
  ]);
  for (const edit of edits) shared.add(edit.entityId!);
  for (const row of imports) shared.add(row.committedEntityId!);
  const past = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  const noteName = (registrationId: string, attendeeId: unknown, profileSnapshot: unknown) => {
    const name = attendeeSnapshotName(profileSnapshot);
    if (name === "|") return;
    const key = `${registrationId}:${String(attendeeId)}`;
    if ((names.get(key) ?? name) !== name) shared.add(registrationId);
    names.set(key, name);
  };
  const note = (registrationId: string, value: unknown) => {
    if (typeof value !== "string" || value === "") shared.add(registrationId);
    else past.set(registrationId, (past.get(registrationId) ?? new Set()).add(value));
  };
  for (const operation of operations) {
    const id = operation.registrationId;
    for (const snapshot of [record(operation.beforeSnapshot), record(operation.afterSnapshot)]) {
      const holder = record(snapshot.registration).accountHolder;
      if (holder !== undefined) note(id, record(holder).personId);
      if (!Array.isArray(snapshot.attendees)) {
        shared.add(id);
        continue;
      }
      for (const entry of snapshot.attendees) {
        const attendee = record(entry);
        note(id, attendee.personId);
        noteName(id, attendee.id, attendee.profileSnapshot);
      }
    }
  }
  // An attendee renamed since the last snapshot.
  for (const attendee of current) noteName(attendee.registrationId, attendee.id, attendee.profileSnapshot);
  for (const move of moves) note(move.fromRegistrationId!, move.transfer.personId);
  const others = [...new Set([...past.values()].flatMap((people) => [...people]))].filter((id) => id !== personId);
  const anonymized = new Set(others.length === 0 ? [] : (await client.person.findMany({
    where: { id: { in: others }, anonymizedAt: { not: null } },
    select: { id: true },
  })).map((row) => row.id));
  for (const [registrationId, people] of past) {
    if ([...people].some((id) => id !== personId && !anonymized.has(id))) shared.add(registrationId);
  }
  return shared;
}

/** Registrations holding a file that was added for any of these people (#2361). */
async function fileRegistrationIds(personIds: string[]) {
  const rows = await getPrisma().formUpload.findMany({ where: { attendeePersonId: { in: personIds } }, select: { registrationId: true } });
  return rows.flatMap((row) => (row.registrationId ? [row.registrationId] : []));
}

/**
 * The files, among these, added for someone who is neither `personId` nor anonymized (#2361). They are never deleted
 * automatically, whatever the registration's history says.
 */
async function otherPeoplesFiles(uploads: Array<{ attendeePersonId: string | null }>, personId?: string) {
  const ids = [...new Set(uploads.flatMap((upload) => (upload.attendeePersonId && upload.attendeePersonId !== personId ? [upload.attendeePersonId] : [])))];
  if (ids.length === 0) return () => false;
  const anonymized = new Set((await getPrisma().person.findMany({ where: { id: { in: ids }, anonymizedAt: { not: null } }, select: { id: true } })).map((row) => row.id));
  return (upload: { attendeePersonId: string | null }) => Boolean(upload.attendeePersonId) && upload.attendeePersonId !== personId && !anonymized.has(upload.attendeePersonId!);
}

/**
 * The registrations one person is or was on, split into those where their files may be deleted automatically and those
 * shared with someone who is not anonymized, now or in the past. A record merged with this person counts as someone else
 * until it is anonymized.
 */
async function registrationsOfPerson(personId: string) {
  const current = await registrationIds(registrationsInvolving({ id: personId }));
  const involved = [...new Set([...current, ...await pastRegistrationIds(personId), ...await fileRegistrationIds([personId])])];
  if (involved.length === 0) return { involved, own: new Set<string>() };
  const onlyNow = await registrationIds({
    AND: [{ id: { in: involved } }, registrationsOnlyOf({ OR: [{ id: personId }, { anonymizedAt: { not: null } }] })],
  });
  const shared = await sharedByHistory(onlyNow, personId);
  return { involved, own: new Set(onlyNow.filter((id) => !shared.has(id))) };
}

/**
 * Locks the row, checks no hold is on it, then removes the file and the row with its audit entry, all in one transaction,
 * so a hold placed while a run is going wins. A file that cannot be deleted keeps its row for the next run (a file already
 * gone counts as deleted). "gone" means the row was removed by someone else first.
 */
async function deleteUpload(upload: UploadToDelete, audit: { actorUserId?: string; action: string; summary: string; metadata?: Record<string, string | number> }) {
  return getPrisma().$transaction(async (tx: Prisma.TransactionClient) => {
    const [row] = await tx.$queryRaw<Array<{ heldAt: Date | null }>>`SELECT "heldAt" FROM "FormUpload" WHERE "id" = ${upload.id} FOR UPDATE`;
    if (!row) return "gone" as const;
    if (row.heldAt !== null) return "held" as const;
    await deleteAsset(upload.storageKey);
    await tx.formUpload.delete({ where: { id: upload.id } });
    await writeAuditLog({
      eventId: upload.eventId,
      ...(audit.actorUserId ? { actorUserId: audit.actorUserId } : {}),
      action: audit.action,
      entityType: "FormUpload",
      entityId: upload.id,
      summary: audit.summary,
      metadata: { eventId: upload.eventId, fieldKey: upload.fieldKey, ...audit.metadata },
    }, tx);
    return "deleted" as const;
  });
}

const uploadToDeleteSelect = { id: true, eventId: true, fieldKey: true, storageKey: true } as const;
const anonymizedDeletionAudit = { action: "FORM_UPLOAD_ANONYMIZED_DELETED", summary: "A form file was deleted because the person it belongs to was anonymized." };

/** A registration whose files anonymizing leaves alone, for staff to open. */
export type RegistrationToCheck = { registrationId: string; eventId: string; eventName: string; confirmationCode: string };

/**
 * What anonymizing one person does with their files: deleted, kept by a retention hold, or left alone because the
 * registration has or had someone else on it (held or not; staff check those by hand). Counts, and which registrations to check.
 */
export async function countFormUploadsForPerson(personId: string) {
  const { involved, own } = await registrationsOfPerson(personId);
  const counts = { toDelete: 0, keptOnHold: 0, onSharedRegistrations: 0, registrationsToCheck: [] as RegistrationToCheck[] };
  if (involved.length === 0) return counts;
  const uploads = await getPrisma().formUpload.findMany({
    where: { registrationId: { in: involved } },
    select: { registrationId: true, attendeePersonId: true, heldAt: true },
  });
  const anothers = await otherPeoplesFiles(uploads, personId);
  const isShared = (upload: (typeof uploads)[number]) => !own.has(upload.registrationId!) || anothers(upload);
  for (const upload of uploads) {
    if (isShared(upload)) counts.onSharedRegistrations += 1;
    else if (upload.heldAt !== null) counts.keptOnHold += 1;
    else counts.toDelete += 1;
  }
  const toCheck = [...new Set(uploads.flatMap((upload) => (isShared(upload) ? [upload.registrationId!] : [])))];
  if (toCheck.length > 0) {
    const rows = await getPrisma().registration.findMany({
      where: { id: { in: toCheck } },
      orderBy: [{ confirmationCode: "asc" }, { id: "asc" }],
      select: { id: true, eventId: true, confirmationCode: true, event: { select: { name: true } } },
    });
    counts.registrationsToCheck = rows.map((row) => ({
      registrationId: row.id, eventId: row.eventId, eventName: row.event.name, confirmationCode: row.confirmationCode,
    }));
  }
  return counts;
}

/** How many files are on any registration these people are on, for records that still have to be anonymized. Counts only. */
export async function countFormUploadsOnRegistrationsOf(personIds: string[]) {
  const current = await registrationIds(registrationsInvolving({ id: { in: personIds } }));
  const past = await Promise.all(personIds.map((id) => pastRegistrationIds(id)));
  const involved = [...new Set([...current, ...past.flat(), ...await fileRegistrationIds(personIds)])];
  return involved.length === 0 ? 0 : getPrisma().formUpload.count({ where: { registrationId: { in: involved } } });
}

/**
 * Deletes the files of an anonymized person on registrations with nobody else on them (see `registrationsOfPerson`),
 * leaving those on a retention hold. Never throws, so a file problem cannot undo or fail the anonymization: a file that
 * could not be deleted keeps its row and the sweep tries it again. Writes one audit entry with the counts when the person
 * had any files. Returns null when the files could not even be looked up (the sweep still finds them). The caller has
 * already anonymized the person and checked who may do that.
 */
export async function removeFormUploadsForPerson(personId: string, actorUserId: string) {
  try {
    const { involved, own } = await registrationsOfPerson(personId);
    const uploads = involved.length === 0 ? [] : await getPrisma().formUpload.findMany({
      where: { registrationId: { in: involved } },
      select: { ...uploadToDeleteSelect, registrationId: true, attendeePersonId: true, heldAt: true },
    });
    const anothers = await otherPeoplesFiles(uploads, personId);
    const counts = { deleted: 0, keptOnHold: 0, failed: 0, onSharedRegistrations: 0 };
    for (const upload of uploads) {
      if (!own.has(upload.registrationId!) || anothers(upload)) {
        counts.onSharedRegistrations += 1;
      } else if (upload.heldAt !== null) {
        counts.keptOnHold += 1;
      } else {
        try {
          const outcome = await deleteUpload(upload, { ...anonymizedDeletionAudit, actorUserId, metadata: { personId } });
          if (outcome === "deleted") counts.deleted += 1;
          if (outcome === "held") counts.keptOnHold += 1;
        } catch (error) {
          counts.failed += 1;
          logError("Could not delete a form upload after anonymization", error);
        }
      }
    }
    if (uploads.length > 0) {
      await writeAuditLog({
        actorUserId,
        action: "PERSON_ANONYMIZED_FILES_REMOVED",
        entityType: "Person",
        entityId: personId,
        summary: `Form files of anonymized person ${personId}: ${counts.deleted} deleted, ${counts.keptOnHold} kept on hold, ${counts.failed} not yet deleted, ${counts.onSharedRegistrations} on shared registrations, check by hand.`,
        metadata: { personId, ...counts },
      });
    }
    return counts;
  } catch (error) {
    logError("Could not remove form uploads after anonymization", error);
    return null;
  }
}

/** The sweep's retry: files still here, not on a hold, on registrations where everyone, now and in the recorded history, is anonymized. */
async function findAnonymizedPeopleUploads(limit: number): Promise<UploadToDelete[]> {
  const onlyNow = await registrationIds(registrationsOnlyOf({ anonymizedAt: { not: null } }));
  const shared = await sharedByHistory(onlyNow);
  const ids = onlyNow.filter((id) => !shared.has(id));
  if (ids.length === 0) return [];
  const uploads = await getPrisma().formUpload.findMany({
    where: { heldAt: null, registrationId: { in: ids } },
    orderBy: { id: "asc" },
    select: { ...uploadToDeleteSelect, attendeePersonId: true },
  });
  const anothers = await otherPeoplesFiles(uploads);
  return uploads.filter((upload) => !anothers(upload)).slice(0, limit);
}

/** Uploads the sweep looks at in one query, and the most it looks at in one run. */
const SWEEP_BATCH = 200;
const SWEEP_MAX_SCANNED = 5000;

/**
 * Deletes every upload that is not on a retention hold and is either past its keep-until time or is on a registration where
 * everyone is anonymized (see `removeFormUploadsForPerson`): the file first, then the row with its audit entry. The keep-until time is worked out here from the event's CURRENT end date and time zone (the stored
 * `expiresAt` is the value at upload and can go stale when an event is rescheduled), so a moved event moves its files'
 * deletion with it. A failure is logged and the upload is tried again on the next run (a file already gone counts as
 * deleted), so a row never outlives its file for more than one run. `limit` applies to each of the two passes separately.
 * `remaining` counts uploads that were due but failed.
 */
export async function deleteExpiredFormUploads(now: Date = new Date(), limit = 200) {
  const client = getPrisma();
  let deleted = 0;
  let failed = 0;
  let scanned = 0;
  let cursor: string | undefined;
  const tried = new Set<string>();
  try {
    for (const upload of await findAnonymizedPeopleUploads(limit)) {
      tried.add(upload.id);
      try {
        if (await deleteUpload(upload, anonymizedDeletionAudit) === "deleted") deleted += 1;
      } catch (error) {
        failed += 1;
        logError("Could not delete an anonymized person's form upload", error);
      }
    }
  } catch (error) {
    // Counted so the run is not reported as a success; expired files are still swept below.
    failed += 1;
    logError("Could not look up anonymized people's form uploads", error);
  }
  // The retention pass has its own limit, so a backlog of anonymized files cannot hold up expired ones.
  let expiredTried = 0;
  while (expiredTried < limit && scanned < SWEEP_MAX_SCANNED) {
    // Only uploads of an event that has already ended can be due: the keep-until time is after the event's end.
    const batch = await client.formUpload.findMany({
      where: { heldAt: null, event: { endsAt: { lte: now } } },
      orderBy: { id: "asc" },
      take: SWEEP_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, eventId: true, fieldKey: true, storageKey: true, event: { select: { endsAt: true, timezone: true } } },
    });
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1]!.id;
    scanned += batch.length;
    for (const upload of batch) {
      if (expiredTried >= limit) break;
      const { retentionYear, expiresAt } = formUploadRetention(upload.event.endsAt, upload.event.timezone);
      if (expiresAt > now || tried.has(upload.id)) continue;
      expiredTried += 1;
      try {
        const outcome = await deleteUpload(upload, {
          action: "FORM_UPLOAD_EXPIRED_DELETED",
          summary: "A form file was deleted at the end of its retention year.",
          metadata: { retentionYear },
        });
        if (outcome === "deleted") deleted += 1;
      } catch (error) {
        failed += 1;
        logError("Could not delete an expired form upload", error);
      }
    }
    if (batch.length < SWEEP_BATCH) break;
  }
  return { deleted, remaining: failed };
}

async function setFormUploadHold(input: { eventId: string; uploadId: string; actor: FormUploadActor; hold: boolean; now?: Date }) {
  const client = getPrisma();
  const upload = await client.formUpload.findFirst({ where: { id: input.uploadId, eventId: input.eventId }, select: { id: true, fieldKey: true, heldAt: true } });
  if (!upload) throw new FormUploadError("UPLOAD_NOT_FOUND");
  if (!mayManageFormUploadHolds(input.actor)) {
    await writeAuditLog({
      eventId: input.eventId,
      actorUserId: input.actor.userId,
      action: "FORM_UPLOAD_HOLD_DENIED",
      entityType: "FormUpload",
      entityId: upload.id,
      summary: "Someone tried to change a retention hold on a form file without permission.",
      metadata: { eventId: input.eventId, fieldKey: upload.fieldKey },
    });
    throw new FormUploadError("ACCESS_DENIED");
  }
  // Already in the wanted state: nothing to change, nothing to audit.
  if (input.hold === (upload.heldAt !== null)) return { held: input.hold, changed: false };
  await client.$transaction(async (tx: Prisma.TransactionClient) => {
    // Waits for a deletion that has the row locked; if that removed it, there is nothing left to hold.
    const changed = await tx.formUpload.updateMany({ where: { id: upload.id }, data: { heldAt: input.hold ? (input.now ?? new Date()) : null } });
    if (changed.count === 0) throw new FormUploadError("UPLOAD_NOT_FOUND");
    await writeAuditLog({
      eventId: input.eventId,
      actorUserId: input.actor.userId,
      action: input.hold ? "FORM_UPLOAD_HOLD_PLACED" : "FORM_UPLOAD_HOLD_RELEASED",
      entityType: "FormUpload",
      entityId: upload.id,
      summary: input.hold ? "A retention hold was placed on a form file." : "A retention hold was released from a form file.",
      metadata: { eventId: input.eventId, fieldKey: upload.fieldKey },
    }, tx);
  });
  return { held: input.hold, changed: true };
}

/** Places a retention hold: the sweep and event deletion leave the file alone until it is released. A system administrator or the event's Event Admin only. Audited. */
export function placeFormUploadHold(input: { eventId: string; uploadId: string; actor: FormUploadActor; now?: Date }) {
  return setFormUploadHold({ ...input, hold: true });
}

/**
 * Releases a retention hold. The next sweep then deletes the file if its retention year has passed, or if everyone on its
 * registration has been anonymized. Same permission and audit as placing one.
 */
export function releaseFormUploadHold(input: { eventId: string; uploadId: string; actor: FormUploadActor }) {
  return setFormUploadHold({ ...input, hold: false });
}
