import { z } from "zod";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import { EMAIL_FIELD_MESSAGE, PHONE_FIELD_MESSAGE, isUnchangedFromStored, storedContactPhone, normalizePhoneAnswer, validateEmail, validatePhone, validateZip, type FieldCheck } from "@/lib/field-validation";
import { clubYearFor, parseCalendarDate } from "@/modules/club-rosters/domain";
import { overLimitFields, tetanusNeedsCorrection } from "@/modules/health-records/field-limits";

/**
 * Pure rules for the Pathfinder Health Record (#611): the field list, input
 * validation, the club-year status, and who may do what. No database, no
 * secrets and no I/O, so it can be tested without either.
 */

/** Stored on every record so a later change to the wording is visible. */
export const HEALTH_CONSENT_VERSION = "pathfinder-health-record-2026";

/**
 * The three consent statements, verbatim from the bottom of the 2026 Pathfinder
 * Health Record, just above the signature (supplied by the Communication
 * Director on 2026-10-09). Kept here, in one place, so a later wording change is
 * a one-file change together with a new `HEALTH_CONSENT_VERSION`.
 */
export const HEALTH_CONSENT_TEXT = {
  emergencyTreatment:
    "In case of emergency, I hereby give permission to the physician selected by the club directors or conference leadership to hospitalize, secure proper treatment for and to order injection, anesthesia or surgery for my child.",
  activities:
    "As parent or legal guardian of the applicant, I am in favor of him/her attending club functions and accept the conditions named. The health history stated is correct so far as I know, and the person herein described has permission to engage in all prescribed club activities except as noted. In addition, I have read and understand the Emergency Authorization statement and give my full consent to the terms found therein.",
  photocopy: "Permission for photo copying of this health record is granted.",
} as const;

export const HEALTH_RECORD_LINK_DEFAULT_DAYS = 14;
export const HEALTH_RECORD_LINK_MAX_DAYS = 30;

export const MAX_EMERGENCY_CONTACTS = 6;

/** Every field a record can hold, each sealed on its own. */
export const HEALTH_FIELD_KEYS = [
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "zip",
  "phone",
  "email",
  "lastTetanusBooster",
  "hasAllergies",
  "allergyDetails",
  "medications",
  "medicalRestrictions",
  "hasInsurance",
  "insuranceCompany",
  "insuranceGroupNumber",
  "insurancePolicyNumber",
  "insurancePhone",
  /** True only on an imported record (#878): the parent had uploaded a card on the old online form. Never a link or a file name. */
  "insuranceCardInCognito",
  "guardianFirstName",
  "guardianLastName",
  "guardianAddress",
  "guardianPhone",
  "guardianEmail",
  "emergencyContacts",
  "consent",
  "signature",
] as const;

export type HealthFieldKey = (typeof HEALTH_FIELD_KEYS)[number];

export function isHealthFieldKey(value: string): value is HealthFieldKey {
  return (HEALTH_FIELD_KEYS as readonly string[]).includes(value);
}

/** Free text and short values: trimmed, control characters removed. */
function text(max: number) {
  return z
    .string()
    .transform((value) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim())
    .pipe(z.string().max(max, `Keep this to ${max} characters or fewer.`));
}

const optionalText = (max: number) => text(max).optional().default("");
const yesNo = z.enum(["YES", "NO"]);

const emergencyContactSchema = z.object({
  firstName: text(80).pipe(z.string().min(1, "Enter each contact's first name.")),
  lastName: text(80).pipe(z.string().min(1, "Enter each contact's last name.")),
  phone: text(40).pipe(z.string().min(1, "Enter each contact's phone number.")),
  relationship: text(80).pipe(z.string().min(1, "Enter each contact's relationship to the minor.")),
});

export type EmergencyContact = z.infer<typeof emergencyContactSchema>;

const isoDate = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => value === "" || parseCalendarDate(value) !== null, "Enter the date as year-month-day.");

/** What a director or parent submits. Unknown keys are dropped, never stored. */
const healthRecordShape = z
  .object({
    addressLine1: optionalText(120),
    addressLine2: optionalText(120),
    city: optionalText(80),
    state: optionalText(40),
    zip: optionalText(20),
    phone: optionalText(40),
    email: optionalText(160),
    lastTetanusBooster: isoDate.optional().default(""),
    hasAllergies: yesNo,
    allergyDetails: optionalText(2000),
    medications: optionalText(2000),
    medicalRestrictions: optionalText(2000),
    hasInsurance: yesNo,
    insuranceCompany: optionalText(160),
    insuranceGroupNumber: optionalText(80),
    insurancePolicyNumber: optionalText(80),
    insurancePhone: optionalText(40),
    guardianFirstName: text(80).pipe(z.string().min(1, "Enter the guardian's first name.")),
    guardianLastName: text(80).pipe(z.string().min(1, "Enter the guardian's last name.")),
    guardianAddress: optionalText(300),
    guardianPhone: text(40).pipe(z.string().min(1, "Enter the guardian's phone number.")),
    guardianEmail: optionalText(160),
    emergencyContacts: z
      .array(emergencyContactSchema)
      .min(1, "Add at least one emergency contact.")
      .max(MAX_EMERGENCY_CONTACTS, `Add at most ${MAX_EMERGENCY_CONTACTS} contacts.`),
    consentEmergencyTreatment: z.literal(true, { error: "The emergency treatment authorization must be agreed to." }),
    consentActivities: z.literal(true, { error: "The attendance and activity permission statement must be agreed to." }),
    consentPhotocopy: z.literal(true, { error: "The permission for photocopying must be agreed to." }),
    signature: text(160).pipe(z.string().min(1, "Type the guardian's name as the signature.")),
  });

type TypedHealthCheck = (value: string) => FieldCheck;

const typedChecks: Array<{ key: "zip" | "phone" | "email" | "insurancePhone" | "guardianPhone" | "guardianEmail"; check: TypedHealthCheck; message: string }> = [
  { key: "zip", check: validateZip, message: "Enter a 5-digit ZIP code, like 50010." },
  { key: "phone", check: validatePhone, message: PHONE_FIELD_MESSAGE },
  { key: "email", check: validateEmail, message: EMAIL_FIELD_MESSAGE },
  { key: "insurancePhone", check: validatePhone, message: PHONE_FIELD_MESSAGE },
  { key: "guardianPhone", check: validatePhone, message: PHONE_FIELD_MESSAGE },
  { key: "guardianEmail", check: validateEmail, message: EMAIL_FIELD_MESSAGE },
];

const CONTACT_PHONE_MESSAGE = PHONE_FIELD_MESSAGE;

/**
 * The input schema (#855). Phones, emails and ZIP codes are checked by type
 * and phones are stored in one form. `stored` holds the record's current
 * values, so an old answer that fails today's checks and was left alone does
 * not block the save (it is flagged on the form instead). Messages carry no
 * submitted value.
 */
export function healthRecordInputSchemaFor(stored: Record<string, unknown> = {}) {
  // Per contact: the same position, or the same name with the same phone. A stored bad phone excuses only that
  // contact's unchanged phone, never the same text typed into another contact.
  const storedContacts: unknown[] = Array.isArray(stored.emergencyContacts) ? stored.emergencyContacts : [];
  return healthRecordShape
    .superRefine((value, context) => {
      if (value.hasAllergies === "YES" && value.allergyDetails === "") {
        context.addIssue({ code: "custom", path: ["allergyDetails"], message: "Describe the allergies, reactions, severity and normal remedy." });
      }
      if (value.hasInsurance === "YES" && value.insuranceCompany === "") {
        context.addIssue({ code: "custom", path: ["insuranceCompany"], message: "Enter the insurance company." });
      }
      for (const { key, check, message } of typedChecks) {
        const submitted = value[key];
        if (submitted === "" || isUnchangedFromStored(submitted, stored[key])) continue;
        if (!check(submitted).ok) context.addIssue({ code: "custom", path: [key], message });
      }
      value.emergencyContacts.forEach((contact, index) => {
        if (contact.phone === "" || isUnchangedFromStored(contact.phone, storedContactPhone(storedContacts as never[], index, contact))) return;
        if (!validatePhone(contact.phone).ok) context.addIssue({ code: "custom", path: ["emergencyContacts", index, "phone"], message: CONTACT_PHONE_MESSAGE });
      });
    })
    .transform((value) => ({
      ...value,
      phone: normalizePhoneAnswer(value.phone) as string,
      insurancePhone: normalizePhoneAnswer(value.insurancePhone) as string,
      guardianPhone: normalizePhoneAnswer(value.guardianPhone) as string,
      emergencyContacts: value.emergencyContacts.map((contact) => ({ ...contact, phone: normalizePhoneAnswer(contact.phone) as string })),
    }));
}

export const healthRecordInputSchema = healthRecordInputSchemaFor();

/** The stored keys a typed check can need to compare against (#855). */
export const TYPED_HEALTH_KEYS = ["zip", "phone", "email", "insurancePhone", "guardianPhone", "guardianEmail", "emergencyContacts"] as const;

/**
 * True when every issue is a typed phone, email or ZIP failure, the only kind a
 * stored old answer could excuse. Anything else is a plain failure: nothing
 * stored needs to be opened to report it.
 */
export function failsOnlyTypedChecks(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>) {
  return issues.length > 0 && issues.every((issue) => {
    const [first, index, last] = issue.path;
    if (first === "emergencyContacts") return issue.path.length === 3 && typeof index === "number" && last === "phone";
    return typeof first === "string" && (TYPED_HEALTH_KEYS as readonly string[]).includes(first) && first !== "emergencyContacts";
  });
}

export type HealthRecordInput = z.infer<typeof healthRecordInputSchema>;

/**
 * The fields of a stored record that fail today's checks, so the form can flag
 * them for correction (#855). Keys only, never a value.
 */
export function healthFieldsNeedingCorrection(values: Record<string, unknown>): string[] {
  const flagged: string[] = [];
  for (const { key, check } of typedChecks) {
    const value = values[key];
    if (typeof value === "string" && value.trim() !== "" && !check(value).ok) flagged.push(key);
  }
  if (Array.isArray(values.emergencyContacts)) {
    values.emergencyContacts.forEach((contact, index) => {
      const phone = (contact as { phone?: unknown } | null)?.phone;
      if (typeof phone === "string" && phone.trim() !== "" && !validatePhone(phone).ok) flagged.push(`emergencyContacts.${index}.phone`);
    });
  }
  // A stored date that is not year-month-day (an imported "2019"), and text longer than the form accepts (#878).
  if (tetanusNeedsCorrection(values.lastTetanusBooster)) flagged.push("lastTetanusBooster");
  flagged.push(...overLimitFields(values));
  return [...new Set(flagged)];
}

/**
 * The record as stored: one value per field key. `consent` and `signature`
 * are structured values; everything else is a string or the contacts list.
 */
export type HealthFieldValues = Partial<Record<HealthFieldKey, unknown>>;

/** Splits a validated submission into the per-field values that are sealed one by one. */
export function fieldValuesFromInput(input: HealthRecordInput, now: Date): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const plainKeys: Array<keyof HealthRecordInput & HealthFieldKey> = [
    "addressLine1", "addressLine2", "city", "state", "zip", "phone", "email", "lastTetanusBooster",
    "hasAllergies", "allergyDetails", "medications", "medicalRestrictions", "hasInsurance",
    "insuranceCompany", "insuranceGroupNumber", "insurancePolicyNumber", "insurancePhone",
    "guardianFirstName", "guardianLastName", "guardianAddress", "guardianPhone", "guardianEmail",
  ];
  for (const key of plainKeys) {
    const value = input[key];
    // An empty value is "not provided": it is not stored at all.
    if (typeof value === "string" && value !== "") values[key] = value;
  }
  values.emergencyContacts = input.emergencyContacts;
  values.consent = {
    version: HEALTH_CONSENT_VERSION,
    emergencyTreatment: true,
    activities: true,
    photocopy: true,
    agreedOn: now.toISOString().slice(0, 10),
  };
  values.signature = { typedName: input.signature, signedOn: now.toISOString().slice(0, 10) };
  return values;
}

/** The plain "has a health note" flag: true when anything clinical was entered. No text. */
export function hasHealthNoteFor(values: Record<string, unknown>) {
  return values.hasAllergies === "YES"
    || typeof values.medications === "string"
    || typeof values.medicalRestrictions === "string";
}

export type HealthRecordStatus = "NONE" | "CURRENT" | "NEEDS_UPDATE";

/**
 * "Needs update" until the record has been saved or confirmed in the current
 * club year (the club year rolls over on the roster's own date).
 */
export function healthRecordStatus(
  record: { confirmedClubYear: string | null } | null,
  now: Date,
): HealthRecordStatus {
  if (!record) return "NONE";
  return record.confirmedClubYear === clubYearFor(now) ? "CURRENT" : "NEEDS_UPDATE";
}

export function clampHealthLinkDays(days: number | undefined) {
  if (!Number.isFinite(days) || days === undefined) return HEALTH_RECORD_LINK_DEFAULT_DAYS;
  return Math.min(HEALTH_RECORD_LINK_MAX_DAYS, Math.max(1, Math.trunc(days)));
}

// ---------------------------------------------------------------------------
// Who may do what.

/**
 * - CLUB_LEADER: the club's director or deputy, signed in with their own
 *   attendee account past the roster's second step. Reads and edits their own
 *   club only, all year.
 * - AREA_COORDINATOR (director's decision, 2026-10-01): an Area Coordinator
 *   with a verified second sign-in step. View only, and only for a member
 *   registered for an event, inside that event's window.
 * - HEALTH_ROLE: staff holding VIEW_HEALTH_INFORMATION on an event membership
 *   (the same permission the coordinator health view uses, #658). View only,
 *   and only for a member registered for one of those events, inside its window.
 * - SYSTEM_ADMIN: view only, any member, all year.
 *
 * - CLUB_REGISTRAR (owner decision, 2026-10-14, #923): write-only. Types in a
 *   record for a member of their own club only when none exists (directors and
 *   deputies change an existing one), and is afterwards shown only that a
 *   record is on file and its status.
 *
 * There is deliberately no reporter or event-staff viewer: none of them can be
 * constructed, whatever other permissions they hold (Event Admins and
 * VIEW_SENSITIVE_DATA holders included).
 */
export type HealthViewer =
  | { kind: "CLUB_LEADER"; organizationId: string; accountId: string }
  /** Write-only (#923): enters a record only when none exists, never reads one back. Own club only. */
  | { kind: "CLUB_REGISTRAR"; organizationId: string; accountId: string }
  /** `kinds`: the ministries whose clubs this coordinator may open (#843). */
  | { kind: "AREA_COORDINATOR"; accountId: string; kinds: readonly ClubKindValue[] }
  | { kind: "HEALTH_ROLE"; userId: string; eventIds: readonly string[]; viaYouthAdministrator?: true }
  /** `actAsId` is set when the administrator is acting as a club director (#442), so the audit shows it. */
  /**
   * `viaClubsAdministrator` (#1225, Caleb 2026-10-26) marks a Clubs Administrator who sees what a system administrator
   * sees here, with the same reasons, break-glass and audit; it is only for the audit trail and to keep the import
   * system-administrator only.
   */
  | { kind: "SYSTEM_ADMIN"; userId: string; actAsId?: string; viaClubsAdministrator?: true };

/** EDIT is entering or changing a record from the paper form (a Registrar only when none exists); CONFIRM re-affirms one that was read. */
export type HealthAction = "VIEW" | "EDIT" | "CONFIRM" | "SEND_LINK";

export function viewerCan(viewer: HealthViewer, organizationId: string, action: HealthAction) {
  switch (viewer.kind) {
    case "CLUB_LEADER":
      return viewer.organizationId === organizationId;
    // A Registrar may enter a record for their own club (the repository refuses when one exists) and do nothing else: no view, no
    // confirmation (it would affirm what they cannot read), no parent links.
    case "CLUB_REGISTRAR":
      return viewer.organizationId === organizationId && action === "EDIT";
    // Everyone else only looks.
    default:
      return action === "VIEW";
  }
}

/** True for a viewer who may be shown a record's values. A Registrar never is. */
export function viewerCanReadValues(viewer: HealthViewer) {
  return viewer.kind !== "CLUB_REGISTRAR";
}

/** Coordinators and the health role see a member only through an event they can access. */
export function viewerNeedsEvent(viewer: HealthViewer) {
  return viewer.kind === "AREA_COORDINATOR" || viewer.kind === "HEALTH_ROLE";
}

export function viewerCanSeeEvent(viewer: HealthViewer, eventId: string) {
  return viewer.kind !== "HEALTH_ROLE" || viewer.eventIds.includes(eventId);
}

/** Audit attribution: who, never what they saw. */
export function healthAuditActor(viewer: HealthViewer): {
  actorUserId?: string;
  metadata: { viewerKind: HealthViewer["kind"]; actorAttendeeAccountId?: string; actAsId?: string; actorRole?: "CLUBS_ADMINISTRATOR" | "YOUTH_ADMINISTRATOR" };
} {
  switch (viewer.kind) {
    case "SYSTEM_ADMIN":
      return { actorUserId: viewer.userId, metadata: { viewerKind: viewer.kind, ...(viewer.actAsId ? { actAsId: viewer.actAsId } : {}), ...(viewer.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" as const } : {}) } };
    case "HEALTH_ROLE":
      return { actorUserId: viewer.userId, metadata: { viewerKind: viewer.kind, ...(viewer.viaYouthAdministrator ? { actorRole: "YOUTH_ADMINISTRATOR" as const } : {}) } };
    case "AREA_COORDINATOR":
    case "CLUB_LEADER":
    case "CLUB_REGISTRAR":
      return { metadata: { viewerKind: viewer.kind, actorAttendeeAccountId: viewer.accountId } };
  }
}

export function viewerActorId(viewer: HealthViewer) {
  return viewer.kind === "SYSTEM_ADMIN" || viewer.kind === "HEALTH_ROLE" ? viewer.userId : viewer.accountId;
}

// ---------------------------------------------------------------------------
// The event window: one definition shared with the coordinator health view.

export { HEALTH_WINDOW_DAYS, healthWindowEndsOn, healthWindowOpen } from "@/modules/events/health-window";
