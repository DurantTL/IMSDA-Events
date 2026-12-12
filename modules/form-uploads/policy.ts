import { eventRoles, type EventRole } from "@/modules/access/permissions";
import { localDateKey, localMidnightInstant } from "@/modules/cancellation-policy/event-time";

/**
 * Rules for permissioned form file uploads (#151). Pure: no database, no storage, no secrets.
 *
 * Caleb's decision (December 7, 2026): a non-health upload is kept for the year it was uploaded for (the event's year)
 * and deleted after it. A health upload (insurance cards, medical documents) follows the health-record rules and stays
 * off until those are settled (#389, #2139), so a health purpose is refused here: it is never stored as a setting and
 * never accepted as an upload. The purposes are an allow-list, so a purpose nobody has approved is refused too.
 */

/** The only purposes an upload field may declare. Each is a non-health use. */
export const FORM_UPLOAD_PURPOSES = {
  SIGNED_FORM: "A signed permission or release form",
  PHOTO: "A photo for the event (not a medical or identity photo)",
  CLUB_DOCUMENT: "A club paperwork document (travel, roster or program paperwork)",
  GENERAL_DOCUMENT: "Another non-health document the event asks for",
} as const;

export type FormUploadPurpose = keyof typeof FORM_UPLOAD_PURPOSES;

export function isFormUploadPurpose(value: string): value is FormUploadPurpose {
  return Object.hasOwn(FORM_UPLOAD_PURPOSES, value);
}

/** Purposes that are health records. Named so the refusal says why; none can ever be enabled by this feature. */
export const PROTECTED_FORM_UPLOAD_PURPOSES = [
  "INSURANCE_CARD",
  "MEDICAL_DOCUMENT",
  "MEDICAL_FORM",
  "IMMUNIZATION_RECORD",
  "HEALTH_OTHER",
] as const;

/**
 * Words in a field's own key or label that mean the field asks for a health document, whatever purpose was declared.
 * Deliberately narrow (document words, not the broad sensitive-field list) so "Parent permission slip" still works.
 */
const HEALTH_DOCUMENT_PATTERN = /\b(?:medic|prescri|insur|health|immuni[sz]|vaccin|allerg|physician|doctor|diagnos|policy\s*(?:number|card)|epi\W?pen|physical\s*exam)/i;

export function readsAsHealthDocument(fieldKey: string, fieldLabel: string) {
  return HEALTH_DOCUMENT_PATTERN.test(fieldKey.replaceAll("_", " ")) || HEALTH_DOCUMENT_PATTERN.test(fieldLabel);
}

export const FORM_UPLOAD_RETENTION_RULES = ["SAME_YEAR"] as const;
export type FormUploadRetentionRule = (typeof FORM_UPLOAD_RETENTION_RULES)[number];

/** The biggest file any field may allow. A field may set a lower limit. */
export const FORM_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** Types a form upload may use: the verified asset types, never SVG or anything a browser would run. */
export const FORM_UPLOAD_ALLOWED_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"] as const;
export type FormUploadType = (typeof FORM_UPLOAD_ALLOWED_TYPES)[number];

export function isFormUploadType(value: string): value is FormUploadType {
  return (FORM_UPLOAD_ALLOWED_TYPES as readonly string[]).includes(value);
}

/** Roles that may be named to open files. Kitchen staff have no event view, so they are never offered it. */
export const FORM_UPLOAD_ROLE_CHOICES: readonly EventRole[] = eventRoles.filter((role) => role !== "KITCHEN_STAFF");

/** How long an access link lasts. */
export const FORM_UPLOAD_ACCESS_SECONDS = 60;

export type FormUploadErrorCode =
  | "PURPOSE_PROTECTED"
  | "PURPOSE_NOT_ALLOWED"
  | "RETENTION_RULE_NOT_ALLOWED"
  | "ROLES_REQUIRED"
  | "ROLE_NOT_ALLOWED"
  | "TYPES_REQUIRED"
  | "TYPE_NOT_ALLOWED"
  | "SIZE_LIMIT_INVALID"
  | "FIELD_NOT_FOUND"
  | "UPLOADS_OFF"
  | "FILE_EMPTY"
  | "FILE_TOO_LARGE"
  | "FILE_TYPE_NOT_ALLOWED"
  | "UPLOAD_NOT_FOUND"
  | "ACCESS_DENIED"
  | "ACCESS_EXPIRED"
  | "ACCESS_INVALID";

export const formUploadMessages: Record<FormUploadErrorCode, string> = {
  PURPOSE_PROTECTED: "File uploads can't be used for insurance cards or medical documents. Those follow the health-record rules and are not available here.",
  PURPOSE_NOT_ALLOWED: "Choose one of the approved purposes for this upload.",
  RETENTION_RULE_NOT_ALLOWED: "Choose how long the file is kept from the approved options.",
  ROLES_REQUIRED: "Choose at least one role that may open these files.",
  ROLE_NOT_ALLOWED: "One of those roles can't be given access to uploaded files.",
  TYPES_REQUIRED: "Choose at least one file type.",
  TYPE_NOT_ALLOWED: "Only PDF, PNG, JPEG and WebP files can be accepted.",
  SIZE_LIMIT_INVALID: "Set a size limit between 1 byte and 10 MB.",
  FIELD_NOT_FOUND: "That form field could not be found.",
  UPLOADS_OFF: "File uploads are not turned on for this field.",
  FILE_EMPTY: "That file is empty. Choose a different one.",
  FILE_TOO_LARGE: "That file is larger than this field allows.",
  FILE_TYPE_NOT_ALLOWED: "That file isn't an allowed type, or its contents don't match its type.",
  UPLOAD_NOT_FOUND: "That file is no longer available.",
  ACCESS_DENIED: "Your role doesn't include opening these files.",
  ACCESS_EXPIRED: "That link has expired. Ask for a new one.",
  ACCESS_INVALID: "That link isn't valid.",
};

export class FormUploadError extends Error {
  constructor(public readonly code: FormUploadErrorCode) {
    super(formUploadMessages[code]);
    this.name = "FormUploadError";
  }
}

export type FormUploadSettingInput = {
  fieldKey: string;
  fieldLabel: string;
  purpose: string;
  retentionRule: string;
  authorizedRoles: readonly string[];
  allowedTypes: readonly string[];
  maxBytes: number;
};

export type ValidatedFormUploadSetting = {
  fieldKey: string;
  fieldLabel: string;
  purpose: FormUploadPurpose;
  retentionRule: FormUploadRetentionRule;
  authorizedRoles: EventRole[];
  allowedTypes: FormUploadType[];
  maxBytes: number;
};

/** The setting a staff member asked for, or the first reason it is refused. Health purposes are refused before anything else. */
export function validateFormUploadSetting(input: FormUploadSettingInput): ValidatedFormUploadSetting {
  if ((PROTECTED_FORM_UPLOAD_PURPOSES as readonly string[]).includes(input.purpose) || readsAsHealthDocument(input.fieldKey, input.fieldLabel)) {
    throw new FormUploadError("PURPOSE_PROTECTED");
  }
  if (!isFormUploadPurpose(input.purpose)) throw new FormUploadError("PURPOSE_NOT_ALLOWED");
  if (!(FORM_UPLOAD_RETENTION_RULES as readonly string[]).includes(input.retentionRule)) throw new FormUploadError("RETENTION_RULE_NOT_ALLOWED");
  const roles = [...new Set(input.authorizedRoles)];
  if (roles.length === 0) throw new FormUploadError("ROLES_REQUIRED");
  if (!roles.every((role) => (FORM_UPLOAD_ROLE_CHOICES as readonly string[]).includes(role))) throw new FormUploadError("ROLE_NOT_ALLOWED");
  const types = [...new Set(input.allowedTypes)];
  if (types.length === 0) throw new FormUploadError("TYPES_REQUIRED");
  if (!types.every(isFormUploadType)) throw new FormUploadError("TYPE_NOT_ALLOWED");
  if (!Number.isInteger(input.maxBytes) || input.maxBytes < 1 || input.maxBytes > FORM_UPLOAD_MAX_BYTES) throw new FormUploadError("SIZE_LIMIT_INVALID");
  return {
    fieldKey: input.fieldKey,
    fieldLabel: input.fieldLabel,
    purpose: input.purpose,
    retentionRule: input.retentionRule as FormUploadRetentionRule,
    authorizedRoles: roles as EventRole[],
    allowedTypes: types,
    maxBytes: input.maxBytes,
  };
}

/**
 * The year an event upload is kept for, and the instant it is deleted: the start of the next calendar year in the event's
 * time zone. The year is the event's own start year.
 */
export function formUploadRetention(eventStartsAt: Date, timeZone: string) {
  const retentionYear = Number(localDateKey(eventStartsAt, timeZone).slice(0, 4));
  return { retentionYear, expiresAt: localMidnightInstant(`${String(retentionYear + 1).padStart(4, "0")}-01-01`, timeZone) };
}

export type FormUploadActor = {
  userId: string;
  globalRole?: "SYSTEM_ADMIN" | null;
  /** The person's active role on the event, or null when they have none. */
  eventRole: EventRole | null;
};

/** Whether the actor may open files for a field with these authorized roles. A system administrator always may. */
export function mayOpenFormUploads(actor: FormUploadActor, authorizedRoles: readonly string[]) {
  if (actor.globalRole === "SYSTEM_ADMIN") return true;
  return actor.eventRole !== null && authorizedRoles.includes(actor.eventRole);
}
