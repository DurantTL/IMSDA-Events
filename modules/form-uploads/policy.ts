import { eventRoles, type EventRole } from "@/modules/access/permissions";
import { localDateKey, localMidnightInstant } from "@/modules/cancellation-policy/event-time";
import { isHealthTypeField, type FlagField } from "@/modules/forms/field-flags";

/**
 * Rules for permissioned form file uploads (#151). Pure: no database, no storage, no secrets.
 *
 * Caleb's decision (December 7, 2026): a non-health upload is kept for the year of the event (the year it ends)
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
 * Words in a field's key, label, help text or section title that mean the field asks for a health document, whatever
 * purpose was declared. Stems with a distinctive start carry no leading word boundary, so a run-together key such as
 * "proofofinsurance" is still caught; short words keep theirs ("rx", "tb").
 */
const HEALTH_DOCUMENT_PATTERN = new RegExp(
  [
    "medic", "prescri", "insur", "health", "immuni[sz]", "vaccin", "allerg", "physician", "doctor", "diagnos", "hospital",
    "clinic", "dental", "dentist", "nurse", "surgery", "inhaler", "asthma", "diabet", "covid", "coronavirus", "tubercul",
    "policy\\s*(?:number|card|holder)", "epi\\W?pen", "physical\\s*(?:exam|form|record)", "shot\\s*(?:record|card|history)",
    "\\b(?:lab|test|pcr|screening)\\s*results?", "\\brx\\b", "\\btb\\b", "\\bx\\W?rays?\\b", "\\bmedi\\W?cal", "\\bcdc\\b",
  ].join("|"),
  "i",
);

/** Splits camelCase and PascalCase, underscores, dashes and dots into words so "insuranceCard" reads as "insurance Card". */
export function splitIntoWords(text: string) {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[_\-.]+/g, " ");
}

/** Whether any of the given wording (key, label, help text, section title) reads as a health document. */
export function readsAsHealthDocument(fieldKey: string, fieldLabel: string, otherWording: readonly string[] = []) {
  return [fieldKey, fieldLabel, ...otherWording].some((text) => HEALTH_DOCUMENT_PATTERN.test(text) || HEALTH_DOCUMENT_PATTERN.test(splitIntoWords(text)));
}

/** The facts about a form field this check reads. The key and label are the form's own, never the client's. */
export type FormUploadFieldFacts = Pick<FlagField, "key" | "label" | "helpText" | "type"> &
  Partial<Pick<FlagField, "options" | "optionLabels" | "optionSource" | "filterable" | "sensitive">>;

/**
 * Whether a form's own field is a health field: flagged `sensitive: true`, caught by the form builder's health-type rule
 * (`isHealthTypeField`), or worded like a health document in its key, label, help text or section title. An explicit
 * `sensitive: false` does not clear it: a file field must be clearly non-health, so any one signal refuses it.
 */
export function formFieldIsHealthField(field: FormUploadFieldFacts, sectionTitle = "") {
  if (field.sensitive === true) return true;
  const flagField: FlagField = {
    type: field.type,
    key: field.key,
    label: field.label,
    helpText: field.helpText ?? "",
    options: field.options ?? [],
    optionLabels: field.optionLabels ?? {},
    optionSource: field.optionSource,
    filterable: field.filterable,
    sensitive: field.sensitive,
  } as FlagField;
  if (isHealthTypeField(flagField, sectionTitle)) return true;
  return readsAsHealthDocument(field.key, field.label, [field.helpText ?? "", sectionTitle]);
}

export const FIELD_WORDING_MESSAGE = "This question's label, help text or section title reads as health-related, so it can't take files. Reword it.";
const FIELD_NAME_MESSAGE = "This question was first named with health-related wording, so it can't take files. Remove it and add a new File upload question.";
const FIELD_SENSITIVE_MESSAGE = "This question is marked Sensitive, so it can't take files.";

/** Why a form field can't take files, in words staff can act on, or null when nothing blocks it (`formFieldIsHealthField`). */
export function fileQuestionBlock(field: FormUploadFieldFacts, sectionTitle = ""): string | null {
  const unflagged = { ...field, sensitive: undefined };
  if (formFieldIsHealthField({ ...unflagged, key: "file_question" }, sectionTitle)) return FIELD_WORDING_MESSAGE;
  if (formFieldIsHealthField(unflagged, sectionTitle)) return FIELD_NAME_MESSAGE;
  return field.sensitive === true ? FIELD_SENSITIVE_MESSAGE : null;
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

/** The most files one registration may keep for one field. */
export const FORM_UPLOAD_MAX_FILES_PER_FIELD = 3;

/** The most bytes one registration may keep across all its questions and people (#2361). */
export const FORM_UPLOAD_MAX_BYTES_PER_REGISTRATION = 100 * 1024 * 1024;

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
  | "TOO_MANY_FILES"
  | "REGISTRATION_STORAGE_FULL"
  | "ATTENDEE_NOT_FOUND"
  | "FILE_REJECTED"
  | "SCAN_UNAVAILABLE"
  | "UPLOAD_KEPT"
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
  TOO_MANY_FILES: `You can add up to ${FORM_UPLOAD_MAX_FILES_PER_FIELD} files here. Remove one before adding another.`,
  REGISTRATION_STORAGE_FULL: "This registration has reached 100 MB of files. Remove one before adding another.",
  ATTENDEE_NOT_FOUND: "That person isn't on this registration. Reload the page and try again.",
  FILE_REJECTED: "That file didn't pass the safety check, so it wasn't saved.",
  SCAN_UNAVAILABLE: "Files can't be checked right now. Try again later.",
  UPLOAD_KEPT: "That file can't be removed here. Contact the event team.",
};

export class FormUploadError extends Error {
  constructor(public readonly code: FormUploadErrorCode, message: string = formUploadMessages[code]) {
    super(message);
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
  if ((PROTECTED_FORM_UPLOAD_PURPOSES as readonly string[]).includes(input.purpose)) throw new FormUploadError("PURPOSE_PROTECTED");
  if (readsAsHealthDocument(input.fieldKey, input.fieldLabel)) throw new FormUploadError("PURPOSE_PROTECTED", FIELD_WORDING_MESSAGE);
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
 * time zone. The year is the year the event ENDS in (its end date, in the event's time zone), so an event that runs over
 * New Year keeps its files through the year it finished. Computed from the event's current dates each time the sweep
 * runs, so a rescheduled event moves its files' deletion with it.
 */
export function formUploadRetention(eventEndsAt: Date, timeZone: string) {
  const retentionYear = Number(localDateKey(eventEndsAt, timeZone).slice(0, 4));
  return { retentionYear, expiresAt: localMidnightInstant(`${String(retentionYear + 1).padStart(4, "0")}-01-01`, timeZone) };
}

export type FormUploadActor = {
  userId: string;
  globalRole?: "SYSTEM_ADMIN" | null;
  /** The person's active role on the event, or null when they have none. */
  eventRole: EventRole | null;
};

/** Who may place or release a retention hold: a system administrator, or the event's Event Admin. */
export function mayManageFormUploadHolds(actor: FormUploadActor) {
  return actor.globalRole === "SYSTEM_ADMIN" || actor.eventRole === "EVENT_ADMIN";
}

/** Whether the actor may open files for a field with these authorized roles. A system administrator always may. */
export function mayOpenFormUploads(actor: FormUploadActor, authorizedRoles: readonly string[]) {
  if (actor.globalRole === "SYSTEM_ADMIN") return true;
  return actor.eventRole !== null && authorizedRoles.includes(actor.eventRole);
}
