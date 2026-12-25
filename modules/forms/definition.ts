import { z } from "zod";
import { isInformationTemplateAudience } from "@/modules/forms/information-audience";
import { bundledSeededFormTemplates } from "@/modules/forms/seeded-template-data";
import { hasAddressValue, isPlainAddressObject, validateAddressValue } from "@/modules/forms/address";
import { evaluateVisibilityRule, fieldVisibilityRule, hasVisibilityRule, visibilityRuleProblems } from "@/modules/forms/visibility-rule";
import { WHOLE_NUMBER_MESSAGE, isUnchangedFromStored, labelledFieldMessage, normalizePhoneAnswer, typedProblemMessage, validateDate, validateEmail, validateNumber, validatePhone } from "@/lib/field-validation";
import { isSensitiveFieldText } from "@/modules/forms/sensitive-fields";
import { adventurerInformationTemplates } from "@/modules/information-forms/adventurer-templates";
import { formatPersonName } from "@/lib/person-name";
import { fillBrandingDeep } from "@/modules/forms/branding-text";
import { DEFAULT_BRANDING, type Branding } from "@/modules/system-admin/branding-domain";

export const formFieldTypes = ["TEXT", "LONG_TEXT", "EMAIL", "PHONE", "SELECT", "RADIO", "MULTISELECT", "RANKED_CHOICE", "CHECKBOX", "ACKNOWLEDGMENT", "SIGNATURE", "DATE", "NUMBER", "CALCULATED", "ADDRESS"] as const;
/**
 * The types an information form may use: the shared ones plus MEMBER_LIST (#1222). `formFieldTypes` stays without it, so the
 * club form builder, the question library and the registration builder never offer or accept a member list; the registration
 * definition schema refuses it explicitly (see `registrationFormDefinitionSchema`).
 *
 * INFORMATION (#284) is the display-only Information block: a heading, text and an optional note shown on a registration
 * form where it is placed. It is never answered, so it lives with the types that are not offered by the club form builder
 * or the question library; information forms refuse it (`modules/information-forms/definition.ts`).
 */
export const informationFormFieldTypes = [...formFieldTypes, "MEMBER_LIST", "INFORMATION"] as const;
/** Every type a form definition can hold: the shared ones plus the registration-only FILE (#151), which information and club forms refuse. */
export const definitionFieldTypes = [...informationFormFieldTypes, "FILE"] as const;
export const formFieldScopes = ["REGISTRATION", "ATTENDEE"] as const;
export const choiceFieldTypes = ["SELECT", "RADIO", "MULTISELECT", "RANKED_CHOICE"] as const;
export const conditionOperators = ["EQUALS", "NOT_EQUALS", "INCLUDES", "NOT_EMPTY"] as const;
export const availabilityModes = ["NONE", "CAPACITY", "RANKED_INTEREST"] as const;
const attendeeNameKeys = ["full_name", "name", "attendee_name", "guest_name"] as const;

const priceCentsSchema = z.number().int().min(0).max(10000000);
/** A price for each attendee type, keyed by the type's code (#1509); see `resolveFieldPrices`. */
const attendeeTypePricesSchema = z.record(z.string(), priceCentsSchema).superRefine((prices, context) => {
  for (const code of Object.keys(prices)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(code)) context.addIssue({ code: "custom", path: [code], message: "Prices by attendee type need an attendee type from your event setup. Save the form after choosing the attendee types, then set the prices." });
  }
});
// A credit is entered as a negative price per unit on a REGISTRATION-scope
// NUMBER field (e.g. Camporee's per-person meal sponsorship, #409): each unit
// in the answer subtracts this amount, optionally capped at the
// registration's headcount so a club can never claim more meal credit than
// it has people to feed. `finalizeCalculation` floors the whole total at $0,
// so a credit can discount a registration to free but never below it.
const creditCentsPerUnitSchema = z.number().int().min(-10000000).max(0);
const calendarDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a calendar date in YYYY-MM-DD format.").refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}, "Enter a valid calendar date.");

export function isChoiceFieldType(type: string): type is typeof choiceFieldTypes[number] {
  return choiceFieldTypes.includes(type as typeof choiceFieldTypes[number]);
}

/**
 * Live directory option sources (#482): "Clubs directory" and "Churches
 * directory" read current `Organization` records instead of a hand-typed
 * list, alongside the existing `ATTENDEE_TYPES` mechanism.
 */
export const directoryOptionSources = ["CLUBS_DIRECTORY", "CHURCHES_DIRECTORY", "SCHOOLS_DIRECTORY"] as const;
export type DirectoryOptionSource = typeof directoryOptionSources[number];

export function isDirectoryOptionSource(source: string | undefined): source is DirectoryOptionSource {
  return source === "CLUBS_DIRECTORY" || source === "CHURCHES_DIRECTORY" || source === "SCHOOLS_DIRECTORY";
}

/** Plural noun for a directory source, for builder labels. */
export function directorySourceNoun(source: DirectoryOptionSource) {
  return source === "CLUBS_DIRECTORY" ? "clubs" : source === "SCHOOLS_DIRECTORY" ? "schools" : "churches";
}

/**
 * The sentinel choice for "my club/church isn't on this list" (#482): kept
 * alongside the live directory entries so it validates as an ordinary
 * configured choice. Paired, by the existing "show only when" convention, with
 * a free-text field the director fills in instead — the same pattern the
 * templates already use for a static "Other" choice.
 */
export const DIRECTORY_NOT_LISTED_VALUE = "Not listed";

type CompanionCandidate = {
  key: string;
  conditional?: { fieldKey: string; operator: string; value: string } | undefined;
  conditionalGroup?: { conditions: Array<{ fieldKey: string; operator: string; value: string }> } | undefined;
};

/**
 * The free-text companions of a directory question: fields shown when it is answered "Not listed" (#1072). A field
 * counts when ANY member of its show-when rule (a single `conditional` or a member of an All/Any group) is
 * `controllerKey` EQUALS "Not listed". `anyOperator` keeps directory review's older leniency, where only the controller
 * and the value were compared, so existing forms behave as before.
 */
export function notListedCompanions<T extends CompanionCandidate>(fields: readonly T[], controllerKey: string, options: { anyOperator?: boolean } = {}): T[] {
  return fields.filter((candidate) => {
    const conditions = candidate.conditionalGroup?.conditions ?? (candidate.conditional ? [candidate.conditional] : []);
    return conditions.some((condition) => condition.fieldKey === controllerKey
      && condition.value === DIRECTORY_NOT_LISTED_VALUE
      && (options.anyOperator || condition.operator === "EQUALS"));
  });
}

/** The first "Not listed" companion's key, or null. See `notListedCompanions`. */
export function notListedCompanionKey(fields: readonly CompanionCandidate[], controllerKey: string, options: { anyOperator?: boolean } = {}): string | null {
  return notListedCompanions(fields, controllerKey, options)[0]?.key ?? null;
}

/** The NUMBER field keys that hold an attendee's age (#483). */
export const AGE_FIELD_KEYS = ["attendee_age", "age"] as const;

export function isAgeFieldKey(key: string) {
  return (AGE_FIELD_KEYS as readonly string[]).includes(key);
}

/** Age can't be entered outside a plausible human range when a field carries
 * no more specific `ageBounds` (#483). */
export const DEFAULT_AGE_BOUNDS = { minimumAge: 0, maximumAge: 120 } as const;

/** The general cap on a NUMBER field that has no age-specific bound. */
export const GENERAL_NUMBER_MAXIMUM = 100000;

/** The allowed numeric range for a NUMBER field: its own `ageBounds` when
 * configured, else the default age range for a recognized age field key, else
 * null (no age-specific bound — the general 0–100,000 numeric check applies). */
export function numberFieldBounds(
  field: Pick<RegistrationFormField, "key" | "ageBounds">,
): { minimumAge: number; maximumAge: number } | null {
  if (field.ageBounds) {
    return {
      minimumAge: field.ageBounds.minimumAge ?? DEFAULT_AGE_BOUNDS.minimumAge,
      // An unset maximum on a non-age number falls back to the general numeric cap.
      maximumAge: field.ageBounds.maximumAge ?? (isAgeFieldKey(field.key) ? DEFAULT_AGE_BOUNDS.maximumAge : GENERAL_NUMBER_MAXIMUM),
    };
  }
  return isAgeFieldKey(field.key) ? { ...DEFAULT_AGE_BOUNDS } : null;
}

export function getAvailabilityMode(field: Pick<RegistrationFormField, "type" | "choiceLimits" | "availabilityMode">) {
  if (field.availabilityMode) return field.availabilityMode;
  if (field.choiceLimits !== undefined) return field.type === "RANKED_CHOICE" ? "RANKED_INTEREST" : "CAPACITY";
  return "NONE";
}

/**
 * The stored answer for "Not attending" on a seminar field (#893). It is saved as the one-element list `[SEMINAR_NOT_ATTENDING]`,
 * is never one of the field's options, and never takes a seminar seat or interest row.
 */
export const SEMINAR_NOT_ATTENDING = "__not_attending__";
export const SEMINAR_NOT_ATTENDING_LABEL = "Not attending";

/** A seminar field: a ranked-interest choice asked of each attendee (the definition #100 builds on). */
export function isSeminarPreferenceField(field: Pick<RegistrationFormField, "type" | "scope" | "choiceLimits" | "availabilityMode">) {
  return field.scope === "ATTENDEE"
    && field.type === "RANKED_CHOICE"
    && getAvailabilityMode(field) === "RANKED_INTEREST";
}

/** True when a stored or submitted answer is the "Not attending" pick, alone. */
export function isNotAttendingAnswer(value: unknown) {
  return Array.isArray(value) && value.length === 1 && value[0] === SEMINAR_NOT_ATTENDING;
}

/** The answer's choices as option values, leaving out "Not attending" so it can never become a selection or seat. */
export function realChoiceValues(value: unknown): string[] {
  const list = Array.isArray(value) ? value.map(String) : typeof value === "string" && value ? [value] : [];
  return list.filter((entry) => entry !== SEMINAR_NOT_ATTENDING);
}

/** The readable text for one stored choice value: "Not attending" for the stored marker, else the value itself. */
export function choiceDisplayLabel(value: string) {
  return value === SEMINAR_NOT_ATTENDING ? SEMINAR_NOT_ATTENDING_LABEL : value;
}

/** The longest acknowledgment statement a form can carry as plain text (#150); longer wording belongs in a policy version. */
export const ACKNOWLEDGMENT_TEXT_MAX = 4000;

export const ACKNOWLEDGMENT_PLACEHOLDER_TEXT = "Replace this with the statement people acknowledge.";

/** Labels of acknowledgment fields whose wording is still the placeholder (#1065): such a form version must not be published. */
export function placeholderAcknowledgmentLabels(definition: { sections: Array<{ fields: Array<{ label: string; type: string; acknowledgment?: { source: string; text?: string } | undefined }> }> }) {
  return definition.sections.flatMap((section) => section.fields)
    .filter((field) => field.type === "ACKNOWLEDGMENT" && field.acknowledgment?.source === "TEXT" && field.acknowledgment.text?.trim() === ACKNOWLEDGMENT_PLACEHOLDER_TEXT)
    .map((field) => field.label);
}

/**
 * What an ACKNOWLEDGMENT field records (#150): the exact text shown, or a reference to a published #129 policy version
 * of the acknowledgment kind. The reference is by version id, never "latest": the form version that carries it is
 * immutable once published and a policy version is never edited, so what a person saw can always be reproduced.
 */
export const acknowledgmentConfigSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("TEXT"), text: z.string().trim().min(5, "Enter the acknowledgment wording.").max(ACKNOWLEDGMENT_TEXT_MAX) }),
  z.object({ source: z.literal("POLICY_VERSION"), policyVersionId: z.string().trim().min(1).max(100) }),
]);
export type AcknowledgmentConfig = z.infer<typeof acknowledgmentConfigSchema>;

/** The longest statement a typed-name signature field can carry (#1265). */
export const SIGNATURE_TEXT_MAX = 4000;
/** The longest typed signer name (#1265). */
export const SIGNATURE_NAME_MAX = 200;

export const SIGNATURE_PLACEHOLDER_TEXT = "Replace this with the statement people sign.";

/** Labels of signature fields whose statement is still the placeholder (#1265): such a form version must not be published. */
export function placeholderSignatureLabels(definition: { sections: Array<{ fields: Array<{ label: string; type: string; signature?: { text?: string } | undefined }> }> }) {
  return definition.sections.flatMap((section) => section.fields)
    .filter((field) => field.type === "SIGNATURE" && field.signature?.text?.trim() === SIGNATURE_PLACEHOLDER_TEXT)
    .map((field) => field.label);
}

/** What a SIGNATURE field shows above the name box (#1265): the exact statement the typed name signs. */
export const signatureConfigSchema = z.object({
  text: z.string().trim().min(5, "Enter the statement to be signed.").max(SIGNATURE_TEXT_MAX),
});
export type SignatureConfig = z.infer<typeof signatureConfigSchema>;

/** The longest text an Information block carries (#284): safe Markdown, never HTML, images or video. */
export const INFORMATION_TEXT_MAX = 3000;
/** The longest highlighted note an Information block carries (#284). */
export const INFORMATION_NOTE_MAX = 500;

/**
 * What an INFORMATION field shows (#284). The field's `label` is the block's heading. `text` and `note` are written in the
 * constrained Markdown of `modules/events/content-markdown.ts` and rendered by React, so there is no raw HTML anywhere.
 */
export const informationConfigSchema = z.object({
  text: z.string().trim().min(1, "Enter the text this block shows.").max(INFORMATION_TEXT_MAX),
  note: z.string().trim().min(1).max(INFORMATION_NOTE_MAX).optional(),
}).strict();
export type InformationConfig = z.infer<typeof informationConfigSchema>;

/** The text a new Information block starts with, so it is a valid field the moment it is added. */
export const INFORMATION_PLACEHOLDER_TEXT = "Write the text people should read here.";

/**
 * True for a field that never has an answer: the Information block (#284) and the FILE field (#151), whose files are kept
 * apart from the answers, so nothing under its key is saved, validated, priced, counted or exported.
 */
export function isUnansweredField(field: { type: string }) {
  return field.type === "INFORMATION" || field.type === "FILE";
}

/** True for the display-only Information block: it is shown, never answered, priced, counted or exported (#284). */
export function isInformationField(field: { type: string }) {
  return field.type === "INFORMATION";
}

export const memberColumnTypes = ["TEXT", "NUMBER", "SELECT"] as const;
export const memberColumnSchema = z.object({
  key: z.string().trim().min(2).max(40).regex(/^[a-z][a-z0-9_]*$/, "Member list column keys use lowercase letters, numbers, and underscores."),
  label: z.string().trim().min(2).max(80),
  type: z.enum(memberColumnTypes),
  required: z.boolean(),
}).strict();
export type MemberListColumn = z.infer<typeof memberColumnSchema>;

/** The most rows a member list answer can carry. */
export const MEMBER_LIST_MAX_ROWS = 60;
const MEMBER_TEXT_MAX = 120;
const MEMBER_AGE_MAX = 120;

/**
 * What is wrong with a member list answer (#1222), or an empty list. The answer is an array of rows; a row has only the
 * field's declared columns, each checked by its type. A row with every column empty is refused so a blank line never counts.
 */
export function memberListProblems(field: Pick<RegistrationFormField, "label" | "memberColumns" | "options">, value: unknown): string[] {
  const label = field.label;
  const columns = field.memberColumns ?? [];
  if (!Array.isArray(value)) return [`${label} must be a list of rows.`];
  if (value.length > MEMBER_LIST_MAX_ROWS) return [`${label} allows up to ${MEMBER_LIST_MAX_ROWS} rows.`];
  const problems: string[] = [];
  value.forEach((row, index) => {
    const where = `${label}, row ${index + 1}`;
    if (!row || typeof row !== "object" || Array.isArray(row)) { problems.push(`${where} is not valid.`); return; }
    const record = row as Record<string, unknown>;
    const known = new Set(columns.map((column) => column.key));
    if (Object.keys(record).some((key) => !known.has(key))) { problems.push(`${where} has a column this form does not ask for.`); return; }
    const filled = columns.some((column) => record[column.key] !== undefined && record[column.key] !== null && String(record[column.key]).trim() !== "");
    if (!filled) { problems.push(`${where} is empty. Fill it in or remove it.`); return; }
    for (const column of columns) {
      const raw = record[column.key];
      const empty = raw === undefined || raw === null || String(raw).trim() === "";
      if (empty) { if (column.required) problems.push(`${where}: ${column.label} is required.`); continue; }
      if (column.type === "TEXT") {
        if (typeof raw !== "string" || raw.trim().length > MEMBER_TEXT_MAX) problems.push(`${where}: ${column.label} must be text of ${MEMBER_TEXT_MAX} characters or fewer.`);
      } else if (column.type === "NUMBER") {
        const number = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,3}$/.test(raw.trim()) ? Number(raw) : Number.NaN;
        if (!Number.isInteger(number) || number < 0 || number > MEMBER_AGE_MAX) problems.push(`${where}: ${column.label} must be a whole number from 0 to ${MEMBER_AGE_MAX}.`);
      } else if (typeof raw !== "string" || !field.options.includes(raw)) {
        problems.push(`${where}: ${column.label} must use one of its configured choices.`);
      }
    }
  });
  return problems;
}

export const priceWindowSchema = z.object({
  startsOn: calendarDateSchema,
  label: z.string().trim().min(2).max(80).default("Late registration pricing"),
  priceCents: priceCentsSchema.optional(),
  choicePricesCents: z.record(z.string(), priceCentsSchema).optional(),
  /** Per-attendee-type prices from this window's date (#1509). Cumulative across started windows like `choicePricesCents`. */
  attendeeTypePricesCents: attendeeTypePricesSchema.optional(),
});

/** Whether the field, or any of its price windows, has "Prices by attendee type" turned on (#1509). */
export function hasAttendeeTypePrices(field: { attendeeTypePricesCents?: unknown; latePricing?: { attendeeTypePricesCents?: unknown } | undefined; pricingWindows?: ReadonlyArray<{ attendeeTypePricesCents?: unknown }> | undefined }): boolean {
  // Present, even empty: the builder keeps `{}` while "Prices by attendee type" is on and no price is entered yet.
  const filled = (map: unknown) => typeof map === "object" && map !== null;
  return filled(field.attendeeTypePricesCents) || filled(field.latePricing?.attendeeTypePricesCents) || (field.pricingWindows ?? []).some((window) => filled(window.attendeeTypePricesCents));
}

export { WHOLE_NUMBER_MESSAGE };

/** A NUMBER field that is a quantity: charged a price each or credited per unit (#2187). It takes whole numbers only. */
export function isWholeQuantityField(field: { type: string; priceCents?: number | undefined; creditCentsPerUnit?: number | undefined; attendeeTypePricesCents?: unknown; latePricing?: { priceCents?: number | undefined; attendeeTypePricesCents?: unknown } | undefined; pricingWindows?: ReadonlyArray<{ priceCents?: number | undefined; attendeeTypePricesCents?: unknown }> | undefined }): boolean {
  if (field.type !== "NUMBER") return false;
  return field.priceCents !== undefined || field.creditCentsPerUnit !== undefined || field.latePricing?.priceCents !== undefined || (field.pricingWindows ?? []).some((window) => window.priceCents !== undefined) || hasAttendeeTypePrices(field);
}

/** Why a field cannot take per-attendee-type prices, or undefined when it can (only the field itself; the form must also have a selector). */
export function attendeeTypePricesRefusal(field: { type: string; scope: string; optionSource?: string | undefined; creditCentsPerUnit?: number | undefined }): string | undefined {
  if (field.optionSource === "ATTENDEE_TYPES") return "The attendee-type question itself cannot be priced by attendee type.";
  if (isChoiceFieldType(field.type)) return "Prices by attendee type are not available on a choice question; price each choice instead.";
  if (field.type === "INFORMATION" || field.type === "FILE" || field.type === "SIGNATURE" || field.type === "ACKNOWLEDGMENT" || field.type === "ADDRESS") return "This kind of question carries no price, so it cannot have prices by attendee type.";
  if (field.creditCentsPerUnit !== undefined) return "A credit cannot have prices by attendee type.";
  if (field.scope !== "ATTENDEE") return "Prices by attendee type only apply to a question asked of each person.";
  return undefined;
}

export const formFieldSchema = z.object({
  id: z.string().trim().min(3).max(80),
  key: z.string().trim().min(2).max(60).regex(/^[a-z][a-z0-9_]*$/, "Field keys use lowercase letters, numbers, and underscores."),
  label: z.string().trim().min(2, "Every field needs a label.").max(120),
  helpText: z.string().trim().max(500).default(""),
  placeholder: z.string().trim().max(120).optional(),
  type: z.enum(definitionFieldTypes),
  scope: z.enum(formFieldScopes),
  required: z.boolean(),
  options: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
  optionSource: z.enum(["ATTENDEE_TYPES", "CLUBS_DIRECTORY", "CHURCHES_DIRECTORY", "SCHOOLS_DIRECTORY"]).optional(),
  optionLabels: z.record(z.string(), z.string().trim().min(1).max(120)).optional(),
  optionDescriptions: z.record(
    z.string(),
    z.string().trim().max(2000),
  ).optional(),
  minSelections: z.number().int().min(1).max(10).optional(),
  maxSelections: z.number().int().min(1).max(10).optional(),
  availabilityMode: z.enum(availabilityModes).optional(),
  choiceLimits: z.record(z.string(), z.number().int().min(1).max(10000)).optional(),
  priceCents: priceCentsSchema.optional(),
  choicePricesCents: z.record(z.string(), priceCentsSchema).optional(),
  /**
   * "Prices by attendee type" (#1509): the price for a person of each type (keyed by type code), replacing `priceCents`
   * for that person. A type with no entry pays `priceCents`. Only on a per-person, non-choice priced field of a form with
   * an attendee-type selector. Read through `resolveFieldPrices`.
   */
  attendeeTypePricesCents: attendeeTypePricesSchema.optional(),
  creditCentsPerUnit: creditCentsPerUnitSchema.optional(),
  capUnitsAtAttendeeCount: z.boolean().optional(),
  latePricing: priceWindowSchema.optional(),
  /**
   * Two or three dated price windows (early / regular / late, #1509). One
   * window is always stored as `latePricing`, so every form saved before this
   * existed reads and saves unchanged. Never set together with `latePricing`.
   * Read both through `fieldPriceWindows` (see below), never directly.
   */
  pricingWindows: z.array(priceWindowSchema).min(2).max(3).optional(),
  /** The label shown before the first window starts (e.g. "Early registration pricing"). Only with `latePricing` or `pricingWindows`. */
  basePricingLabel: z.string().trim().min(2).max(80).optional(),
  conditional: z.object({ fieldKey: z.string().trim().min(2).max(60), operator: z.enum(conditionOperators), value: z.string().max(120).default("") }).optional(),
  /**
   * "Show this question when" with several conditions joined by All or Any
   * (#1072), flat, never nested. Written only when a question has two or more
   * conditions; one condition stays in `conditional`, which also keeps every
   * form saved before this existed reading exactly as it did (see
   * `modules/forms/visibility-rule.ts`). Never set together with `conditional`.
   */
  conditionalGroup: z.object({
    match: z.enum(["ALL", "ANY"]),
    conditions: z.array(z.object({ fieldKey: z.string().trim().min(2).max(60), operator: z.enum(conditionOperators), value: z.string().max(120).default("") })).min(1, "A show-when rule needs at least one condition.").max(10),
  }).optional(),
  /**
   * A required field that becomes optional when this matches, e.g. seminar
   * rankings for Teens (WR26): shown with a note, answerable, never forced.
   */
  optionalWhen: z.object({ fieldKey: z.string().trim().min(2).max(60), operator: z.enum(conditionOperators), value: z.string().max(120).default("") }).optional(),
  /**
   * A numeric field's allowed range (#483), e.g. the configured age bands
   * (#133) narrowed to one attendee type. Only meaningful on a NUMBER field;
   * a bare age field (`attendee_age`/`age`) without this falls back to
   * `DEFAULT_AGE_BOUNDS` rather than accepting any number.
   */
  ageBounds: z.object({
    minimumAge: z.number().int().min(0).max(GENERAL_NUMBER_MAXIMUM).nullable(),
    maximumAge: z.number().int().min(0).max(GENERAL_NUMBER_MAXIMUM).nullable(),
  }).optional(),
  /**
   * A DATE field that fills in today's date (Chicago) on its own (#719): a
   * signing or application date. Club forms only; a private link shows it
   * read-only and the server sets it on submit, a director's form
   * pre-fills it but lets them change it.
   */
  autoDate: z.literal("TODAY").optional(),
  /**
   * A checkbox that starts checked (#1685): the family can uncheck it. Club forms only use it for the youth director
   * contact line. An answer already saved is never changed by it; it only sets the box on a new, untouched form.
   */
  defaultChecked: z.boolean().optional(),
  /**
   * "Show as a filter" (#743): the field is offered in the People &
   * registrations answer filter. Absent means the read-time default in
   * `modules/forms/field-flags.ts`. Only a choice field with options is ever
   * offered, whatever this says.
   */
  filterable: z.boolean().optional(),
  /**
   * A small heading shared by consecutive fields (#856), e.g. "1. Pastor" over
   * a reference's name, address and phone. The fill-in form lays each run of
   * fields with the same group out as its own row under that heading, so the
   * labels inside can be short ("Name"); read-only views, CSV headings and the
   * builder prefix the group ("1. Pastor — Name") so a label is never
   * ambiguous. Display only: the field key and stored answer are unchanged.
   */
  group: z.string().trim().min(2).max(80).optional(),
  /**
   * "Sensitive" (#743): only staff with VIEW_SENSITIVE_DATA see the answer or
   * filter on it. Absent means the read-time default (health-type fields are
   * sensitive) in `modules/forms/field-flags.ts`.
   */
  sensitive: z.boolean().optional(),
  /**
   * The columns of a MEMBER_LIST field (#1222): repeating rows, one per person, each answering these columns. Only a
   * MEMBER_LIST carries them. Information forms accept a member list only with the exact columns in
   * `modules/information-forms/definition.ts`; the Select column takes its choices from `options`.
   */
  memberColumns: z.array(memberColumnSchema).min(1).max(6).optional(),
  /**
   * What an ACKNOWLEDGMENT field records (#150). Required on that type and refused on every other. Evidence of each
   * acknowledgment lives in its own append-only table; the stored answer is only `true`.
   */
  acknowledgment: acknowledgmentConfigSchema.optional(),
  /**
   * What a SIGNATURE field records (#1265). Required on that type and refused on every other. The stored answer is the
   * typed name; the signed text, timestamp and IP live in the append-only signature evidence table.
   */
  signature: signatureConfigSchema.optional(),
  /**
   * What an INFORMATION field shows (#284). Required on that type and refused on every other. The block is display only:
   * it has no answer, so nothing under its key is ever saved, validated, priced, counted or exported.
   */
  information: informationConfigSchema.optional(),
}).superRefine((field, context) => {
  if (field.type === "INFORMATION") {
    if (!field.information) {
      context.addIssue({ code: "custom", path: ["information"], message: "An information block needs its text." });
    }
    if (field.required || field.scope !== "REGISTRATION" || field.options.length > 0 || field.optionSource || field.priceCents !== undefined || field.choicePricesCents || field.attendeeTypePricesCents || field.latePricing || field.pricingWindows || field.basePricingLabel || field.creditCentsPerUnit !== undefined || field.capUnitsAtAttendeeCount || field.ageBounds || field.autoDate || field.optionalWhen || field.availabilityMode || field.choiceLimits || field.memberColumns || field.acknowledgment || field.signature) {
      context.addIssue({ code: "custom", path: ["type"], message: "An information block is shown once for the whole registration and carries no answer, choices, price, credit or requirement." });
    }
  } else if (field.information) {
    context.addIssue({ code: "custom", path: ["information"], message: "Only an information block carries information text." });
  }
  if (field.type === "FILE") {
    if (field.required || field.conditional || field.conditionalGroup || field.optionalWhen || field.options.length > 0 || field.optionSource || field.priceCents !== undefined || field.choicePricesCents || field.attendeeTypePricesCents || field.latePricing || field.pricingWindows || field.basePricingLabel || field.creditCentsPerUnit !== undefined || field.capUnitsAtAttendeeCount || field.ageBounds || field.autoDate || field.availabilityMode || field.choiceLimits || field.memberColumns) {
      context.addIssue({ code: "custom", path: ["type"], message: "A file upload is always optional and carries no choices, price or show-when rule." });
    }
  }
  if (field.type === "SIGNATURE") {
    if (!field.signature) {
      context.addIssue({ code: "custom", path: ["signature"], message: "A signature needs the statement to be signed." });
    }
    if (field.options.length > 0 || field.optionSource || field.priceCents !== undefined || field.choicePricesCents || field.attendeeTypePricesCents || field.latePricing || field.pricingWindows || field.basePricingLabel || field.creditCentsPerUnit !== undefined || field.ageBounds || field.autoDate) {
      context.addIssue({ code: "custom", path: ["type"], message: "A signature carries no choices, price, credit, age range or automatic date." });
    }
  } else if (field.signature) {
    context.addIssue({ code: "custom", path: ["signature"], message: "Only a signature field carries a statement to be signed." });
  }
  if (field.type === "ACKNOWLEDGMENT") {
    if (!field.acknowledgment) {
      context.addIssue({ code: "custom", path: ["acknowledgment"], message: "An acknowledgment needs its wording or a policy version." });
    }
    if (field.options.length > 0 || field.optionSource || field.priceCents !== undefined || field.choicePricesCents || field.attendeeTypePricesCents || field.latePricing || field.pricingWindows || field.basePricingLabel || field.creditCentsPerUnit !== undefined || field.ageBounds || field.autoDate) {
      context.addIssue({ code: "custom", path: ["type"], message: "An acknowledgment carries no choices, price, credit, age range or automatic date." });
    }
  } else if (field.acknowledgment) {
    context.addIssue({ code: "custom", path: ["acknowledgment"], message: "Only an acknowledgment field carries acknowledgment wording." });
  }
  if (field.type === "MEMBER_LIST") {
    const columns = field.memberColumns ?? [];
    if (columns.length === 0) context.addIssue({ code: "custom", path: ["memberColumns"], message: "A member list needs its columns." });
    if (new Set(columns.map((column) => column.key)).size !== columns.length) context.addIssue({ code: "custom", path: ["memberColumns"], message: "Member list columns must have different keys." });
    // Defense in depth (#1222): a column that reads as a sensitive answer is refused wherever a member list parses, not only by the information form check.
    for (const column of columns) {
      if (isSensitiveFieldText(column.label.replaceAll("_", " ")) || isSensitiveFieldText(column.key.replaceAll("_", " "))) {
        context.addIssue({ code: "custom", path: ["memberColumns"], message: `The member list column "${column.label}" is not allowed: a member list cannot collect health, medical, birth-date or other sensitive answers.` });
      }
    }
    if (columns.some((column) => column.type === "SELECT") && field.options.length < 2) context.addIssue({ code: "custom", path: ["options"], message: "A member list level column needs at least two choices." });
  } else if (field.memberColumns) {
    context.addIssue({ code: "custom", path: ["memberColumns"], message: "Only a member list carries columns." });
  }
  if (field.autoDate && field.type !== "DATE") {
    context.addIssue({ code: "custom", path: ["autoDate"], message: "Only a date question can fill in today's date." });
  }
  if (field.defaultChecked !== undefined && field.type !== "CHECKBOX") {
    context.addIssue({ code: "custom", path: ["defaultChecked"], message: "Only a checkbox can start checked." });
  }
  if (field.ageBounds) {
    const { minimumAge, maximumAge } = field.ageBounds;
    const isAge = isAgeFieldKey(field.key);
    // Age fields keep their 130 cap; other numbers may go to the general cap.
    for (const edge of ["minimumAge", "maximumAge"] as const) {
      const bound = field.ageBounds[edge];
      if (isAge && bound !== null && bound > 130) {
        context.addIssue({ code: "custom", path: ["ageBounds", edge], message: "Age bounds cannot exceed 130." });
      }
    }
    if (minimumAge !== null && maximumAge !== null && minimumAge > maximumAge) {
      context.addIssue({ code: "custom", path: ["ageBounds"], message: isAge ? "Minimum age cannot exceed maximum age." : "Minimum value cannot exceed maximum value." });
    }
  }
  if (isChoiceFieldType(field.type) && field.options.length < 2 && !field.optionSource) {
    context.addIssue({ code: "custom", path: ["options"], message: "Choice fields need at least two choices." });
  }
  if ((field.type === "MULTISELECT" || field.type === "RANKED_CHOICE") && field.maxSelections && field.maxSelections > field.options.length) {
    context.addIssue({ code: "custom", path: ["maxSelections"], message: "Maximum selections cannot exceed the number of choices." });
  }
  if ((field.type === "MULTISELECT" || field.type === "RANKED_CHOICE") && field.minSelections && field.maxSelections && field.minSelections > field.maxSelections) {
    context.addIssue({ code: "custom", path: ["minSelections"], message: "Minimum selections cannot exceed the maximum." });
  }
  for (const choice of Object.keys(field.choiceLimits ?? {})) {
    if (!field.options.includes(choice)) context.addIssue({ code: "custom", path: ["choiceLimits", choice], message: "Choice limits must reference a configured choice." });
  }
  for (const choice of Object.keys(field.optionDescriptions ?? {})) {
    if (!field.options.includes(choice)) context.addIssue({ code: "custom", path: ["optionDescriptions", choice], message: "Choice descriptions must reference a configured choice." });
  }
  for (const choice of Object.keys(field.optionLabels ?? {})) {
    if (!field.options.includes(choice)) context.addIssue({ code: "custom", path: ["optionLabels", choice], message: "Choice labels must reference a configured choice." });
  }
  if (field.optionSource === "ATTENDEE_TYPES" && (!isChoiceFieldType(field.type) || field.scope !== "ATTENDEE" || field.type === "MULTISELECT" || field.type === "RANKED_CHOICE")) {
    context.addIssue({ code: "custom", path: ["optionSource"], message: "The attendee-type selector must be a single-choice attendee field." });
  }
  if (field.optionSource === "ATTENDEE_TYPES" && !field.required) {
    context.addIssue({ code: "custom", path: ["required"], message: "The attendee-type selector must be required." });
  }
  if (
    isDirectoryOptionSource(field.optionSource)
    && ((field.type !== "SELECT" && field.type !== "RADIO") || field.scope !== "REGISTRATION")
  ) {
    context.addIssue({ code: "custom", path: ["optionSource"], message: "A directory-sourced field must be a single-choice select or radio field that applies to the whole registration." });
  }
  for (const choice of Object.keys(field.choicePricesCents ?? {})) {
    if (!field.options.includes(choice)) context.addIssue({ code: "custom", path: ["choicePricesCents", choice], message: "Choice prices must reference a configured choice." });
  }
  const typePriceWindows = field.pricingWindows ?? (field.latePricing ? [field.latePricing] : []);
  if (hasAttendeeTypePrices(field)) {
    const reason = attendeeTypePricesRefusal(field);
    if (reason) {
      const path: Array<string | number> = field.attendeeTypePricesCents ? ["attendeeTypePricesCents"] : field.pricingWindows ? ["pricingWindows", typePriceWindows.findIndex((window) => window.attendeeTypePricesCents)] : ["latePricing", "attendeeTypePricesCents"];
      context.addIssue({ code: "custom", path, message: reason });
    }
  }
  if (field.latePricing && field.pricingWindows) {
    context.addIssue({ code: "custom", path: ["pricingWindows"], message: "Use either one late-pricing window or a list of price windows, not both." });
  }
  const priceWindows = field.pricingWindows ?? (field.latePricing ? [field.latePricing] : []);
  const windowsPath = field.pricingWindows ? "pricingWindows" : "latePricing";
  priceWindows.forEach((window, windowIndex) => {
    const path: Array<string | number> = field.pricingWindows ? ["pricingWindows", windowIndex] : ["latePricing"];
    for (const choice of Object.keys(window.choicePricesCents ?? {})) {
      if (!field.options.includes(choice)) context.addIssue({ code: "custom", path: [...path, "choicePricesCents", choice], message: "Late choice prices must reference a configured choice." });
    }
    if (windowIndex > 0 && window.startsOn <= priceWindows[windowIndex - 1]!.startsOn) {
      context.addIssue({ code: "custom", path: [...path, "startsOn"], message: "Each price window must start after the one before it." });
    }
  });
  // A stored `{}` base map still satisfies this rule so forms saved by the old builder keep parsing (#680);
  // a window's map counts too, since the engine charges its entries from that window's date.
  if (priceWindows.length > 0 && field.priceCents === undefined && !field.choicePricesCents && !hasAttendeeTypePrices(field) && !priceWindows.some((window) => Object.keys(window.choicePricesCents ?? {}).length > 0)) {
    context.addIssue({ code: "custom", path: [windowsPath], message: "Late pricing requires a regular field or choice price." });
  }
  if (field.basePricingLabel && priceWindows.length === 0) {
    context.addIssue({ code: "custom", path: ["basePricingLabel"], message: "A starting price label needs a late-pricing window or price windows." });
  }
  if (field.creditCentsPerUnit !== undefined) {
    if (field.type !== "NUMBER" || field.scope !== "REGISTRATION") {
      context.addIssue({ code: "custom", path: ["creditCentsPerUnit"], message: "A per-unit credit can only be set on a registration-level number field." });
    }
    if (field.priceCents !== undefined || field.choicePricesCents || field.attendeeTypePricesCents || field.latePricing || field.pricingWindows || field.basePricingLabel) {
      context.addIssue({ code: "custom", path: ["creditCentsPerUnit"], message: "A field can charge a price or apply a credit, not both." });
    }
  }
  if (field.capUnitsAtAttendeeCount && field.creditCentsPerUnit === undefined) {
    context.addIssue({ code: "custom", path: ["capUnitsAtAttendeeCount"], message: "Capping at the headcount requires a per-unit credit." });
  }
});

/** A field's label with its group heading in front ("1. Pastor — Name"), for views where the heading is not shown beside it. */
export function fieldDisplayLabel(field: { label: string; group?: string }) {
  return field.group ? `${field.group} \u2014 ${field.label}` : field.label;
}

/** Splits a section's fields into runs of consecutive fields with the same group (or none), keeping their order. */
export function fieldRuns<T extends { group?: string }>(fields: readonly T[]) {
  const runs: { group: string | undefined; fields: T[] }[] = [];
  for (const field of fields) {
    const last = runs[runs.length - 1];
    if (last && last.group === field.group) last.fields.push(field);
    else runs.push({ group: field.group, fields: [field] });
  }
  return runs;
}

export const formSectionSchema = z.object({
  id: z.string().trim().min(3).max(80),
  title: z.string().trim().min(2, "Every section needs a title.").max(120),
  // 3,000: the Adventurer release text and purpose statement (#1222) are a section's own text, word for word.
  description: z.string().trim().max(3000).default(""),
  stepLabel: z.string().trim().min(2).max(40).optional(),
  isReviewStep: z.boolean().optional(),
  fields: z.array(formFieldSchema).min(1, "Every section needs at least one field.").max(20),
});

export const RESERVED_CHOICE_VALUE_MESSAGE = "Choice values can't start with two underscores.";

/**
 * Save-time check only (the form builder's PATCH). It is deliberately not part
 * of `registrationFormDefinitionSchema`, which also READS stored definitions:
 * a form already saved with such an option must keep loading. The answer
 * filter reserves the "__" prefix for its no-answer / other buckets, and drops
 * any such option as a backstop. Throws a ZodError so callers use the existing
 * INVALID_FORM response.
 */
export function assertNoReservedChoiceValues(definition: z.infer<typeof registrationFormDefinitionSchema>) {
  const issues: z.core.$ZodIssue[] = [];
  definition.sections.forEach((section, sectionIndex) => section.fields.forEach((field, fieldIndex) => field.options.forEach((option, optionIndex) => {
    if (option.startsWith("__")) {
      issues.push({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "options", optionIndex], message: RESERVED_CHOICE_VALUE_MESSAGE, input: option });
    }
  })));
  if (issues.length > 0) throw new z.ZodError(issues);
}

/**
 * The structure of a form definition, member list included. Used by form templates and by information forms; every registration
 * and club form path uses `registrationFormDefinitionSchema` below, which refuses a member list.
 */
export const formTemplateDefinitionSchema = z.object({
  title: z.string().trim().min(3, "Form title must be at least 3 characters.").max(120),
  description: z.string().trim().max(500).default(""),
  confirmationMessage: z.string().trim().min(3).max(500),
  /** The language the form is written in, when not English: the pages that show it mark it with `lang`. */
  language: z.enum(["es"]).optional(),
  /**
   * On an event billed after it ends, short plain text that replaces the built-in "The school/church will be billed"
   * sentences and invoice timing everywhere the registrant sees them. Unset, the built-in wording is used.
   */
  billingNote: z.string().trim().min(3).max(300).optional(),
  sections: z.array(formSectionSchema).min(1, "Add at least one section.").max(12),
  attendeeRoster: z.object({
    enabled: z.boolean(),
    minAttendees: z.number().int().min(1).max(50).default(1),
    maxAttendees: z.number().int().min(1).max(50).default(8),
    attendeeLabel: z.string().trim().min(2).max(40).default("Attendee"),
    addButtonLabel: z.string().trim().min(2).max(80).default("Add another attendee"),
    /** Offer a spreadsheet-like table (with paste) for typing the roster on wider screens; phones keep the cards. */
    tableEntry: z.boolean().optional(),
  }).optional(),
  /**
   * At least one of these fields must be answered with something (#606): a positive number for a NUMBER
   * field, any answer otherwise. For an order form whose every quantity may be left at 0 individually.
   */
  requireAtLeastOne: z.object({
    fieldKeys: z.array(z.string().trim().min(2).max(60)).min(2).max(10),
    message: z.string().trim().min(3).max(120),
  }).optional(),
  payment: z.object({
    enabled: z.boolean(),
    currency: z.literal("USD").default("USD"),
    paymentMethodFieldKey: z.string().trim().min(2).max(60),
    cardOptionValue: z.string().trim().min(1).max(120),
    percentageBasisPoints: z.number().int().min(0).max(2000).default(290),
    fixedFeeCents: z.number().int().min(0).max(1000).default(30),
    passFeeToRegistrant: z.boolean().default(true),
    /**
     * A fixed reservation deposit per registration, not per person (#415). The registrant may pay it now by card
     * (the card fee applies to the deposit only) or staff record a mailed check for it; the rest stays the balance.
     * `optionValue` is the payment-method answer that means "I will pay the deposit now".
     */
    deposit: z.object({
      enabled: z.boolean(),
      amountCents: z.number().int().min(100).max(10_000_000),
      // Required only while the deposit is on (checked in `superRefine`), so a deposit turned off can be saved.
      optionValue: z.string().trim().max(120),
    }).optional(),
  }).optional(),
}).superRefine((definition, context) => {
  const sectionIds = new Set<string>();
  const fieldIds = new Set<string>();
  const fieldKeys = new Set<string>();
  const reviewSectionIndexes: number[] = [];
  definition.sections.forEach((section, sectionIndex) => {
    if (sectionIds.has(section.id)) context.addIssue({ code: "custom", path: ["sections", sectionIndex, "id"], message: "Section IDs must be unique." });
    sectionIds.add(section.id);
    if (section.isReviewStep) reviewSectionIndexes.push(sectionIndex);
    section.fields.forEach((field, fieldIndex) => {
      if (fieldIds.has(field.id)) context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "id"], message: "Field IDs must be unique." });
      if (fieldKeys.has(field.key)) context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "key"], message: `Field key ${field.key} is already in use.` });
      fieldIds.add(field.id);
      fieldKeys.add(field.key);
      if (
        field.key === "promo_code"
        && (
          field.type !== "TEXT"
          || field.required
          // Per-person codes (#397) need an attendee roster to price each share.
          || (field.scope === "ATTENDEE" && !definition.attendeeRoster?.enabled)
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["sections", sectionIndex, "fields", fieldIndex],
          message: "The Promo code module must be an optional short text field, asked once per registration or once per attendee on a roster form.",
        });
      }
    });
  });
  if (reviewSectionIndexes.length > 1) {
    for (const sectionIndex of reviewSectionIndexes.slice(1)) {
      context.addIssue({ code: "custom", path: ["sections", sectionIndex, "isReviewStep"], message: "Only one section can be the final review step." });
    }
  }
  if (
    reviewSectionIndexes.length === 1
    && reviewSectionIndexes[0] !== definition.sections.length - 1
  ) {
    context.addIssue({ code: "custom", path: ["sections", reviewSectionIndexes[0], "isReviewStep"], message: "The review section must be the final section." });
  }
  definition.sections.forEach((section, sectionIndex) => section.fields.forEach((field, fieldIndex) => {
    if (field.conditional && field.conditionalGroup) {
      context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "conditionalGroup"], message: "A question has one show-when rule: a single condition or a group, not both." });
    }
    // Every member of the rule is checked, not just the first. A single condition saved before groups existed
    // keeps its original checks (not strict); a group is also checked for order, cycles and unfinished rows.
    for (const problem of visibilityRuleProblems(field, definition.sections.flatMap((candidate) => candidate.fields), { strict: Boolean(field.conditionalGroup) })) {
      // A group's issue names the question, so a form-level error list says which rule to fix (#1072).
      context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, field.conditionalGroup ? "conditionalGroup" : "conditional"], message: field.conditionalGroup ? `${fieldDisplayLabel(field)}: ${problem.message}` : problem.message });
    }
    if (field.capUnitsAtAttendeeCount && !definition.attendeeRoster?.enabled) {
      context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "capUnitsAtAttendeeCount"], message: "Capping at the headcount requires a repeatable attendee roster." });
    }
    if (field.optionalWhen) {
      const optionalController = definition.sections.flatMap((candidate) => candidate.fields).find((candidate) => candidate.key === field.optionalWhen?.fieldKey);
      if (!optionalController || optionalController.key === field.key) {
        context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "optionalWhen"], message: "\"Optional when\" must reference another configured field." });
      } else if (field.scope === "REGISTRATION" && optionalController.scope === "ATTENDEE") {
        context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "optionalWhen"], message: "A registration-level field cannot depend on an attendee answer." });
      }
    }
  }));
  const allFields = definition.sections.flatMap((section) => section.fields);
  if (allFields.filter((field) => field.optionSource === "ATTENDEE_TYPES").length > 1) {
    context.addIssue({ code: "custom", path: ["sections"], message: "A form can designate only one attendee-type selector." });
  }
  if (!allFields.some((field) => field.optionSource === "ATTENDEE_TYPES")) {
    definition.sections.forEach((section, sectionIndex) => section.fields.forEach((field, fieldIndex) => {
      if (hasAttendeeTypePrices(field)) context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "attendeeTypePricesCents"], message: "Prices by attendee type need an attendee-type question on the form." });
    }));
  }
  const requiredKeys = definition.requireAtLeastOne?.fieldKeys ?? [];
  for (const key of requiredKeys) {
    if (!fieldKeys.has(key)) context.addIssue({ code: "custom", path: ["requireAtLeastOne", "fieldKeys"], message: `Field ${key} is not configured.` });
  }
  // One scope only: a registration-level and an attendee-level answer are checked in different places.
  const requiredScopes = new Set(requiredKeys.flatMap((key) => {
    const found = definition.sections.flatMap((section) => section.fields).find((field) => field.key === key);
    return found ? [found.scope] : [];
  }));
  if (requiredScopes.size > 1) {
    context.addIssue({ code: "custom", path: ["requireAtLeastOne", "fieldKeys"], message: "The fields in an \"at least one\" rule must all apply to the registration, or all to each attendee." });
  }
  const paymentField = definition.payment ? allFields.find((field) => field.key === definition.payment?.paymentMethodFieldKey) : null;
  if (definition.payment && !paymentField) context.addIssue({ code: "custom", path: ["payment", "paymentMethodFieldKey"], message: "Payment settings must reference a configured payment-method field." });
  if (definition.payment && paymentField?.scope === "ATTENDEE") context.addIssue({ code: "custom", path: ["payment", "paymentMethodFieldKey"], message: "The payment method must apply to the registration, not each attendee." });
  const deposit = definition.payment?.deposit;
  if (definition.payment && deposit?.enabled) {
    if (deposit.optionValue.length === 0) context.addIssue({ code: "custom", path: ["payment", "deposit", "optionValue"], message: "Choose the payment option that means \"Pay a deposit now\"." });
    else if (deposit.optionValue === definition.payment.cardOptionValue) context.addIssue({ code: "custom", path: ["payment", "deposit", "optionValue"], message: "The deposit choice must differ from the pay-in-full card choice." });
    if (deposit.optionValue.length > 0 && paymentField && paymentField.options.length > 0 && !paymentField.options.includes(deposit.optionValue)) context.addIssue({ code: "custom", path: ["payment", "deposit", "optionValue"], message: "The deposit choice must be one of the payment method's options." });
  }
  if (definition.attendeeRoster?.enabled) {
    if (definition.attendeeRoster.minAttendees > definition.attendeeRoster.maxAttendees) {
      context.addIssue({ code: "custom", path: ["attendeeRoster", "minAttendees"], message: "Minimum attendees cannot exceed the maximum." });
    }
    const attendeeFields = allFields.filter((field) => field.scope === "ATTENDEE");
    if (attendeeFields.length === 0) {
      context.addIssue({ code: "custom", path: ["attendeeRoster"], message: "Repeatable rosters require at least one attendee-level field." });
    }
    const hasSplitName = attendeeFields.some((field) => field.key === "first_name")
      && attendeeFields.some((field) => field.key === "last_name");
    const hasFullName = attendeeFields.some((field) => attendeeNameKeys.includes(field.key as typeof attendeeNameKeys[number]));
    if (!hasSplitName && !hasFullName) {
      context.addIssue({ code: "custom", path: ["attendeeRoster"], message: "Repeatable rosters require attendee first/last name fields or a supported full-name field." });
    }
    const hasRequiredSplitName = attendeeFields.some((field) => field.key === "first_name" && field.required && !hasVisibilityRule(field))
      && attendeeFields.some((field) => field.key === "last_name" && field.required && !hasVisibilityRule(field));
    const hasRequiredFullName = attendeeFields.some((field) => (
      attendeeNameKeys.includes(field.key as typeof attendeeNameKeys[number])
      && field.required
      && !hasVisibilityRule(field)
    ));
    if ((hasSplitName || hasFullName) && !hasRequiredSplitName && !hasRequiredFullName) {
      context.addIssue({
        code: "custom",
        path: ["attendeeRoster"],
        message: "Each roster entry needs an always-visible required attendee name. Require both first and last name, or one supported full-name field.",
      });
    }
  }
});

/** The registration form definition: the same structure, but a member list is refused (#1222). It belongs to information forms only. */
export const registrationFormDefinitionSchema = formTemplateDefinitionSchema.superRefine((definition, context) => {
  definition.sections.forEach((section, sectionIndex) => section.fields.forEach((field, fieldIndex) => {
    if (field.type === "MEMBER_LIST") {
      context.addIssue({ code: "custom", path: ["sections", sectionIndex, "fields", fieldIndex, "type"], message: "A member list can only be used in an information form." });
    }
  }));
});

/**
 * Best-effort read of the club/church running a deferred-organization
 * registration, from whatever registration-level answer already names it.
 * There is no relational link from a registration to an organization record,
 * so this reads the same well-known response keys the Spring Camporee
 * template already collects rather than requiring a new one.
 */
export function resolveResponsibleOrganization(responses: Record<string, unknown>): string | null {
  const explicit = typeof responses.responsible_organization === "string"
    ? responses.responsible_organization.trim()
    : "";
  if (explicit && explicit !== DIRECTORY_NOT_LISTED_VALUE) return explicit;
  // A "Not listed" school names the one typed beside it, never the choice itself.
  const explicitOther = typeof responses.responsible_organization_other === "string" ? responses.responsible_organization_other.trim() : "";
  if (explicitOther) return explicitOther;
  const clubName = typeof responses.club_name === "string" ? responses.club_name.trim() : "";
  if (clubName && clubName !== "Other" && clubName !== DIRECTORY_NOT_LISTED_VALUE) return clubName;
  const clubNameOther = typeof responses.club_name_other === "string" ? responses.club_name_other.trim() : "";
  if (clubNameOther) return clubNameOther;
  const churchName = typeof responses.church_name === "string" ? responses.church_name.trim() : "";
  if (churchName && churchName !== "Other" && churchName !== DIRECTORY_NOT_LISTED_VALUE) return churchName;
  // A "Not listed" church (#482) falls back to the name the director typed,
  // as the club side does.
  const churchNameOther = typeof responses.church_name_other === "string" ? responses.church_name_other.trim() : "";
  if (churchNameOther) return churchNameOther;
  return null;
}

/**
 * Best-effort read of the deferred-organization billing contact, separate
 * from the registration submitter's own contact identity. Same rationale as
 * `resolveResponsibleOrganization`: no relational billing-contact record
 * exists, so this reads the well-known response key the Spring Camporee
 * template already collects. The club director is never named: the cost goes
 * to the church's account at the conference, not to the director.
 */
export function resolveBillingContactName(responses: Record<string, unknown>): string | null {
  const explicit = typeof responses.billing_contact_name === "string"
    ? responses.billing_contact_name.trim()
    : "";
  return explicit || null;
}

export type RegistrationFormDefinition = z.infer<typeof registrationFormDefinitionSchema>;
export type RegistrationFormField = z.infer<typeof formFieldSchema>;
export type ChoiceUsage = Record<string, Record<string, { total: number; first: number; second: number }>>;
export type FormCalculation = { subtotalCents: number; processingFeeCents: number; totalCents: number; lineItems: Array<{ key: string; label: string; amountCents: number; pricingLabel?: string; earlierRate?: true; attendeeIndex?: number; attendeeLabel?: string }> };
export type AttendeeRosterConfig = {
  enabled: boolean;
  minAttendees: number;
  maxAttendees: number;
  attendeeLabel: string;
  addButtonLabel: string;
  tableEntry?: boolean;
};

export type FormTemplate = {
  key: string;
  name: string;
  description: string;
  audience: string;
  definition: RegistrationFormDefinition;
};

function templateField(id: string, key: string, label: string, type: RegistrationFormField["type"], required = false, options: string[] = [], extra: Partial<RegistrationFormField> = {}): RegistrationFormField {
  return { id, key, label, helpText: "", type, scope: "REGISTRATION", required, options, ...extra };
}

export const imsdaChurchOptions = [
  "Albany SDA Church",
  "Albia SDA Church",
  "Ames SDA Church",
  "Ankeny SDA Church",
  "Atlantic SDA Church",
  "Ava SDA Church",
  "Bedford SDA Church",
  "Belton 3 Angels SDA Company",
  "Bolivar SDA Church",
  "Boone SDA Church",
  "Boonville SDA Church",
  "Bourbon SDA Church",
  "Branson East SDA Church",
  "Burlington SDA Church",
  "Butler Living Word SDA Company",
  "Campbell SDA Church",
  "Cape Girardeau SDA Church",
  "Carthage SDA Church",
  "Carthage Hispanic SDA Company",
  "Cedar Rapids SDA Church",
  "Centerville SDA Church",
  "Charles City SDA Church",
  "Clinton (IA) SDA Church",
  "Clinton (MO) SDA Church",
  "Columbia Hope SDA",
  "Columbia SDA Church",
  "Council Bluffs SDA Church",
  "Davenport SDA Church",
  "Des Moines Karen SDA Company",
  "Des Moines Mizo SDA Company",
  "Des Moines SDA Church",
  "Des Moines Spanish SDA Church",
  "Doniphan SDA Church",
  "Dubuque SDA Church",
  "Exira SDA Church",
  "Fairfield SDA Church",
  "Farmington SDA Church",
  "Fort Dodge SDA Church",
  "Fort Madison SDA Church",
  "Fredericktown SDA Church",
  "Fulton SDA Church",
  "Gallatin SDA Church",
  "Gladstone SDA Church",
  "Guthrie Center SDA Church",
  "Hampton SDA Church",
  "Hannibal SDA Church",
  "Harlan SDA Church",
  "Hawkeye SDA Church",
  "Houston SDA Fellowship",
  "Independence SDA Church",
  "Independence Ebenezer Spanish SDA Church",
  "Independence Samoan-English SDA Church",
  "Iowa City Hispanic Group",
  "Iowa City SDA Church",
  "Jefferson City SDA Church",
  "Joplin SDA Church",
  "Kahoka SDA Church",
  "Kansas City Central SDA Church",
  "Kansas City Latin-American SDA Church",
  "Kansas City Ububyutse SDA Group",
  "Kimberling City SDA Church",
  "Kingsville Adventist Church",
  "Kirksville SDA Church",
  "Knoxville SDA Church",
  "Lake of the Ozarks SDA Church",
  "Lamar SDA Church",
  "Lebanon SDA Church",
  "Lee's Summit SDA Church",
  "Lewistown SDA Company",
  "Lineville Group",
  "Macon SDA Church",
  "Marceline SDA Church",
  "Marshall SDA Church",
  "Marshalltown SDA Church",
  "Mason City SDA Church",
  "Mexico SDA Church",
  "Moberly SDA Church",
  "Monett Bilingual SDA Company",
  "Mountain Grove SDA Church",
  "Multicultural Church for the Community",
  "Muscatine SDA Church",
  "Neosho Granby SDA Church",
  "Nevada IA SDA Church",
  "Nevada MO SDA Church",
  "Newton SDA Church",
  "Nixa SDA Church",
  "Nixa Slavic Seventh-day Adventist Church of Hope",
  "NC4Y",
  "Oak Grove SDA Church",
  "Oak Grove Heights SDA Church",
  "Osceola SDA Church",
  "Ottumwa SDA Church",
  "Poplar Bluff SDA Church",
  "Prescott SDA School",
  "Republic New Horizons SDA Church",
  "Richville SDA Church",
  "Riverside Hispanic SDA Church",
  "Rolla SDA Church",
  "Salem SDA Church",
  "Sedalia SDA Church",
  "Sedalia SDA School",
  "Sikeston Peace Point Chapel",
  "Sioux City SDA Church",
  "South West City Spanish Company",
  "Spencer SDA Church",
  "Springfield SDA Church",
  "Springfield Seventh-day Adventist Jr Aca",
  "St James Hope SDA Group",
  "St Joseph Hispanic SDA Company",
  "St Joseph Three Angels SDA Church",
  "St Louis Central SDA Church",
  "St Louis Immanuel SDA Group",
  "St Louis Korean SDA Church",
  "St Louis Mid-Rivers SDA Church",
  "St Louis Southside French SDA Group",
  "St Louis Southside SDA Church",
  "St Louis Spanish SDA Church",
  "St Louis Urumuri (Light House) SDA",
  "St Louis West County SDA Church",
  "Sullivan SDA Church",
  "Summersville (MO) SDA Group",
  "Summit View Adventist School",
  "Sunnydale Adventist Academy",
  "Sunnydale SDA Church",
  "Sunnydale SDA Elementary School",
  "Trenton-Chillicothe SDA Church",
  "Warrensburg Crossroads SDA Church",
  "Waterloo SDA Church",
  "Waukon SDA Church",
  "Waynesville SDA Church",
  "West Des Moines (Jordan Crossing) SDA Co",
  "West Plains SDA Church",
  "Willow Springs SDA Church",
  "Winterset SDA Church",
  "Woodland Hills SDA",
  "Other",
];

const manCampRegistrationPackages = [
  "Shared cabin — connected restroom",
  "Shared cabin — detached restroom",
  "RV hookup",
  "Tent camping",
  "Sabbath attendance only",
  "Volunteer — no registration fee",
];

/**
 * Women's Retreat, Camp Meeting, Spring Camporee and Music Festival are seeded data (#153), not
 * source: their definitions live in `prisma/seed-data/form-templates/` and are
 * synced into the `SeededFormTemplate` table by `npm run form-templates:sync`.
 * This file keeps the types, validation and generic behavior only. The bundled
 * seed stays the in-process copy that sync checks, the Fall Camporee derivation
 * and the unit tests read; the app creates new forms from the synced row.
 */
function seededFormTemplate(key: string): FormTemplate {
  // Reads the bundled seed directly. Form creation and the picker follow the
  // synced row (loadSeededFormTemplate); this follows the code. They differ only
  // when a stored version is ahead of the code (for example after a rollback).
  const seed = bundledSeededFormTemplates.find((entry) => entry.key === key);
  if (!seed) throw new Error(`The seeded form template ${key} is missing from prisma/seed-data/form-templates.`);
  return { key: seed.key, name: seed.name, description: seed.description, audience: seed.audience, definition: seed.definition };
}

export const BLANK_FORM_KEY = "blank_form";
export const BLANK_CLUB_FORM_KEY = "blank_club_form";

/** The blank form for an event audience (#592): the club variant for CLUB events, the general one otherwise. */
export function blankFormTemplateKey(audience: string | null | undefined) {
  return audience === "CLUB" ? BLANK_CLUB_FORM_KEY : BLANK_FORM_KEY;
}

export function isBlankFormTemplateKey(key: string) {
  return key === BLANK_FORM_KEY || key === BLANK_CLUB_FORM_KEY;
}

/**
 * The template picker's list for one event (#592): the blank form that fits
 * the event's audience first (shown as "Blank form"), the other audience's
 * blank form left out, then the remaining templates in their given order.
 * On a church-billed event (#606) a template that collects card payment is
 * left out too: a deferred-billing event refuses a form with payment enabled.
 */
export function templatesForPicker<T extends { key: string; name: string; collectsPayment?: boolean; audience?: string }>(
  templates: T[],
  eventAudience: string | null | undefined,
  billingMode?: string | null,
): T[] {
  const blankKey = blankFormTemplateKey(eventAudience);
  const blank = templates.find((template) => template.key === blankKey);
  const churchBilled = billingMode === "DEFERRED_ORGANIZATION_INVOICE";
  // Information form templates (#1149) are for the information form builder, never a registration form.
  const rest = templates.filter((template) => !isBlankFormTemplateKey(template.key) && !(churchBilled && template.collectsPayment) && !isInformationTemplateAudience(template.audience));
  return blank ? [{ ...blank, name: "Blank form" }, ...rest] : rest;
}

/**
 * The Pathfinder Bible Experience photo, video and liability release (#1044): a notice shown on the director
 * confirmation step, not a question. It has no answer, so nothing records or prints a blank release answer.
 */
export const PBE_RELEASE_NOTICE = "Participants agree to be photographed and/or videotaped by or on behalf of the {abbreviation} Conference Youth Department during Youth Department events, and grants the {abbreviation} Conference Youth Department permission to use any such photographs and/or videotapes in any future promotional and/or advertising publications, and further releases Camp Heritage and/or the Conference from any and all liability in connection with such use.";

export const formTemplates: FormTemplate[] = [
  {
    key: "simple_rsvp",
    name: "Simple RSVP",
    description: "A short individual response form for meals, meetings, and simple events.",
    audience: "Individual",
    definition: {
      title: "Event RSVP",
      description: "Reserve your place and provide the best way to reach you.",
      confirmationMessage: "Thank you. Your RSVP has been received.",
      sections: [{ id: "section_contact", title: "Your information", description: "Tell us who is attending.", fields: [
        { id: "field_first_name", key: "first_name", label: "First name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
        { id: "field_last_name", key: "last_name", label: "Last name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
        { id: "field_email", key: "email", label: "Email address", helpText: "We will send event updates here.", type: "EMAIL", scope: "REGISTRATION", required: true, options: [] },
      ] }],
    },
  },
  {
    key: "retreat_registration",
    name: "Retreat registration",
    description: "Contact, attendance, and lodging questions for a weekend retreat.",
    audience: "Individual or household",
    definition: {
      title: "Women’s Retreat registration",
      description: "Complete this form for each person attending.",
      confirmationMessage: "Your registration has been received.",
      attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 8, attendeeLabel: "Attendee", addButtonLabel: "Add another attendee" },
      sections: [
        { id: "section_attendee", title: "Attendee details", description: "Information specific to the person attending.", fields: [
          { id: "field_first_name", key: "first_name", label: "First name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
          { id: "field_last_name", key: "last_name", label: "Last name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
          { id: "field_attendee_type", key: "attendee_type", label: "Registration type", helpText: "Choose the closest match.", type: "SELECT", scope: "ATTENDEE", required: true, options: ["Attendee", "Worker"] },
        ] },
        { id: "section_contact", title: "Contact & stay", description: "Used for this event registration.", fields: [
          { id: "field_email", key: "email", label: "Email address", helpText: "Registration confirmation and event updates use this address.", type: "EMAIL", scope: "REGISTRATION", required: true, options: [] },
          { id: "field_phone", key: "phone", label: "Mobile phone", helpText: "", type: "PHONE", scope: "REGISTRATION", required: false, options: [] },
          { id: "field_lodging", key: "lodging", label: "Lodging preference", helpText: "Choose what best fits this attendee’s plans.", type: "SELECT", scope: "ATTENDEE", required: true, options: ["Conference hotel", "Commuting", "Not sure yet"] },
        ] },
      ],
    },
  },
  {
    key: "household_interest",
    name: "Household interest",
    description: "A lightweight household-oriented form without pricing or payment collection.",
    audience: "Household",
    definition: {
      title: "Household event interest",
      description: "Share a household contact and an estimated party size.",
      confirmationMessage: "Thank you. Your household response has been received.",
      sections: [{ id: "section_household", title: "Household contact", description: "One response per household.", fields: [
        { id: "field_household_name", key: "household_name", label: "Household name", helpText: "For example, Miller household.", type: "TEXT", scope: "REGISTRATION", required: true, options: [] },
        { id: "field_email", key: "email", label: "Primary email", helpText: "", type: "EMAIL", scope: "REGISTRATION", required: true, options: [] },
        { id: "field_party_size", key: "party_size", label: "Estimated party size", helpText: "", type: "NUMBER", scope: "REGISTRATION", required: true, options: [] },
      ] }],
    },
  },
  seededFormTemplate("womens_retreat_export"),
  {
    key: "man_camp_export",
    name: "Man Camp 2026",
    description: "Contact and address, party roster, lodging packages, minors and guardians, apparel, dietary needs, and payment.",
    audience: "Camp",
    definition: {
      title: "Man Camp 2026 registration",
      description: "Register everyone in your party, choose each person’s lodging package, and review the total before payment.",
      confirmationMessage: "Your Man Camp registration has been received. A confirmation and payment summary will be sent by email.",
      attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 20, attendeeLabel: "Attendee", addButtonLabel: "Add another attendee" },
      payment: { enabled: true, currency: "USD", paymentMethodFieldKey: "payment_method", cardOptionValue: "Credit / debit card", percentageBasisPoints: 290, fixedFeeCents: 30, passFeeToRegistrant: true },
      sections: [
        { id: "mc_contact", title: "Primary contact & address", description: "The person who will receive the party confirmation and payment summary.", fields: [
          templateField("mc_primary_first", "primary_first_name", "First name", "TEXT", true),
          templateField("mc_primary_last", "primary_last_name", "Last name", "TEXT", true),
          templateField("mc_email", "email", "Email", "EMAIL", true),
          templateField("mc_phone", "phone", "Mobile phone", "PHONE", true),
          templateField("mc_address_1", "address_line_1", "Address line 1", "TEXT", true),
          templateField("mc_address_2", "address_line_2", "Address line 2", "TEXT"),
          templateField("mc_city", "city", "City", "TEXT", true),
          templateField("mc_state", "state", "State / province", "TEXT", true),
          templateField("mc_zip", "zip", "ZIP / postal code", "TEXT", true),
          templateField("mc_country", "country", "Country", "SELECT", true, ["United States", "Canada", "Other"]),
          templateField("mc_church", "church", "Church", "SELECT", true, [], { optionSource: "CHURCHES_DIRECTORY" }),
          templateField("mc_church_other", "church_other", "Church — not listed", "TEXT", true, [], { conditional: { fieldKey: "church", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
          templateField("mc_primary_age", "primary_age", "Primary contact age", "NUMBER", true),
          templateField("mc_primary_accommodations", "primary_accommodations", "Accessibility or accommodation needs", "LONG_TEXT"),
        ] },
        { id: "mc_attendees", title: "Attendee roster", description: "Add every person, including yourself and volunteers. Young Men’s Program is for ages 10–14.", fields: [
          templateField("mc_first", "first_name", "First name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("mc_last", "last_name", "Last name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("mc_age", "attendee_age", "Age", "NUMBER", true, [], { scope: "ATTENDEE" }),
          templateField("mc_age_group", "age_group", "Age group", "RADIO", true, [], { scope: "ATTENDEE", optionSource: "ATTENDEE_TYPES" }),
          templateField("mc_program", "program_selection", "Program", "SELECT", true, ["Adult program", "Young Men’s Program (ages 10–14)", "Child / family attendee", "Volunteer / event worker"], { scope: "ATTENDEE" }),
          templateField("mc_package", "registration_package", "Registration / lodging category", "RADIO", true, manCampRegistrationPackages, {
            scope: "ATTENDEE",
            helpText: "Choose the party’s lodging rate for paid attendees. Volunteers are not charged.",
            availabilityMode: "CAPACITY",
            choiceLimits: {},
            choicePricesCents: {
              "Shared cabin — connected restroom": 12000,
              "Shared cabin — detached restroom": 10000,
              "RV hookup": 9000,
              "Tent camping": 8000,
              "Sabbath attendance only": 7000,
              "Volunteer — no registration fee": 0,
            },
          }),
          templateField("mc_shirt", "shirt_size", "Shirt size", "SELECT", false, ["Youth S", "Youth M", "Youth L", "Adult S", "Adult M", "Adult L", "Adult XL", "Adult 2XL", "Adult 3XL"], { scope: "ATTENDEE", helpText: "Shirts are available for attendees registered by the event’s shirt deadline." }),
          templateField("mc_minor", "is_minor", "Is this attendee under 18?", "RADIO", true, ["No", "Yes"], { scope: "ATTENDEE" }),
          templateField("mc_guardian", "guardian_name", "Guardian attending at camp", "TEXT", true, [], { scope: "ATTENDEE", conditional: { fieldKey: "is_minor", operator: "EQUALS", value: "Yes" } }),
          templateField("mc_rv_amp", "rv_amp_service", "RV amp service", "RADIO", true, ["30 amp", "50 amp", "Either / not sure"], { scope: "ATTENDEE", conditional: { fieldKey: "registration_package", operator: "EQUALS", value: "RV hookup" } }),
          templateField("mc_rv_length", "rv_length", "RV length and type", "TEXT", true, [], { scope: "ATTENDEE", conditional: { fieldKey: "registration_package", operator: "EQUALS", value: "RV hookup" } }),
          templateField("mc_dietary", "dietary_needs", "Vegan, gluten-free, or food-allergy needs", "LONG_TEXT", false, [], { scope: "ATTENDEE", helpText: "All meals are vegetarian. Note vegan, gluten-free, and allergy needs." }),
          templateField("mc_accommodations", "accommodations", "Other accommodations", "LONG_TEXT", false, [], { scope: "ATTENDEE" }),
        ] },
        { id: "mc_payment", title: "Review & payment", description: "Card payments include the configured processing fee; cash or check does not.", stepLabel: "Payment", isReviewStep: true, fields: [
          templateField("mc_pay", "payment_method", "Payment option", "RADIO", true, ["Cash or check", "Credit / debit card"]),
          templateField("mc_notes", "registration_notes", "Party notes", "LONG_TEXT"),
        ] },
      ],
    },
  },
  seededFormTemplate("spring_camporee_export"),
  seededFormTemplate("camp_meeting_export"),
  {
    key: "honors_weekend",
    name: "Honors Weekend",
    description: "Club contact and a complete roster for church-billed honor class registration. Add each site under Event settings → Locations; clubs pick a site when they register, and each site has its own sessions and classes.",
    audience: "Club / group",
    definition: {
      title: "Honors Weekend registration",
      description: "Register the club once and add every attendee who is going. Honor class choices are made after the roster is saved.",
      confirmationMessage: "Your Honors Weekend registration has been received. The calculated registration amount will be invoiced to your church.",
      attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 50, attendeeLabel: "Club member", addButtonLabel: "Add another club member" },
      sections: [
        { id: "hw_club", title: "Club & contact", description: "Select the Pathfinder club and enter the director’s contact information.", fields: [
          templateField("hw_club_name", "club_name", "Pathfinder club", "SELECT", true, [], { optionSource: "CLUBS_DIRECTORY" }),
          templateField("hw_club_other", "club_name_other", "Club name — not listed", "TEXT", true, [], { conditional: { fieldKey: "club_name", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
          templateField("hw_director", "director_name", "Club director", "TEXT", true),
          templateField("hw_church", "church_name", "Church", "SELECT", false, [], { optionSource: "CHURCHES_DIRECTORY" }),
          templateField("hw_church_other", "church_name_other", "Church — not listed", "TEXT", true, [], { conditional: { fieldKey: "church_name", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
          templateField("hw_email", "email", "Email", "EMAIL", true),
          templateField("hw_phone", "phone", "Mobile phone", "PHONE", true),
        ] },
        { id: "hw_roster", title: "Club roster", description: "Add Pathfinders, TLTs, staff, other adults, and children attending this site, using full first and last names. Honor classes are selected after the roster is saved.", fields: [
          templateField("hw_member_first", "first_name", "First name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("hw_member_last", "last_name", "Last name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("hw_member_age", "attendee_age", "Age", "NUMBER", true, [], { scope: "ATTENDEE" }),
          templateField("hw_member_gender", "gender", "Gender", "SELECT", false, ["Female", "Male", "Prefer not to answer"], { scope: "ATTENDEE" }),
          templateField("hw_member_role", "attendee_type", "Roster role", "RADIO", true, ["Pathfinder", "TLT", "Staff", "Child"], { scope: "ATTENDEE", helpText: "Class seats follow each person’s type on the club roster, not this answer." }),
          templateField("hw_member_dietary", "dietary_needs", "Dietary restrictions", "LONG_TEXT", false, [], { scope: "ATTENDEE" }),
          templateField("hw_member_medical_flag", "medical_or_accessibility_need", "Has a medical or accessibility need the club director knows about", "RADIO", false, ["No", "Yes"], { scope: "ATTENDEE", helpText: "No details here — talk with your club director about any support the attendee needs." }),
          templateField("hw_member_fee", "registration_fee", "Registration fee", "CALCULATED", false, [], { scope: "ATTENDEE" }),
        ] },
      ],
    },
  },
  {
    key: "pbe_registration",
    name: "Pathfinder Bible Experience",
    description: "One team's registration: the team coordinator (the team's one adult contact), a partner club for a joint team, the team members (with one alternate), the director's confirmation and the photo release notice. Use with the Pathfinder Bible Experience starter, which sets teams per club, team size, the alternate and the age rule. Free: no fee fields.",
    audience: "Club / group",
    definition: {
      title: "Pathfinder Bible Experience team registration",
      description: "Register one team. A club can enter more than one team, each with its own name. Team members are inducted Pathfinders. The team coordinator is the team's one adult contact.",
      confirmationMessage: "Your Pathfinder Bible Experience team registration has been received. There is no fee.",
      attendeeRoster: { enabled: true, minAttendees: 2, maxAttendees: 7, attendeeLabel: "Team member", addButtonLabel: "Add another team member" },
      sections: [
        { id: "pbe_club", title: "Club & contact", description: "Select the Pathfinder club and enter the director’s contact information.", fields: [
          templateField("pbe_club_name", "club_name", "Pathfinder club", "SELECT", true, [], { optionSource: "CLUBS_DIRECTORY" }),
          templateField("pbe_club_other", "club_name_other", "Club name — not listed", "TEXT", true, [], { conditional: { fieldKey: "club_name", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
          templateField("pbe_church", "church_name", "Church", "SELECT", false, [], { optionSource: "CHURCHES_DIRECTORY" }),
          templateField("pbe_church_other", "church_name_other", "Church — not listed", "TEXT", true, [], { conditional: { fieldKey: "church_name", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
          templateField("pbe_director", "director_name", "Club director", "TEXT", true),
          templateField("pbe_email", "email", "Director or club email", "EMAIL", true),
          templateField("pbe_phone", "phone", "Director contact number", "PHONE", true),
        ] },
        { id: "pbe_coordinator", title: "Team coordinator", description: "The team coordinator is the team’s one adult contact, and we send updates and information to them. This starts as the club director; change it if someone else leads the team.", fields: [
          templateField("pbe_coord_name", "coordinator_name", "Contact person / team coordinator", "TEXT", true),
          templateField("pbe_coord_address", "coordinator_address", "Address", "TEXT", true),
          templateField("pbe_coord_city", "coordinator_city", "City", "TEXT", true),
          templateField("pbe_coord_state", "coordinator_state", "State", "TEXT", true),
          templateField("pbe_coord_zip", "coordinator_zip", "Zip", "TEXT", true),
          templateField("pbe_coord_phone", "coordinator_phone", "Phone", "PHONE", true),
          templateField("pbe_coord_email", "coordinator_email", "Email", "EMAIL", true),
          templateField("pbe_partner", "partner_club", "Partner club (joint team)", "SELECT", false, [], { optionSource: "CLUBS_DIRECTORY", helpText: "A club with 4 or fewer interested Pathfinders may join with one other club. Pick the other club here (not your own), and add its Pathfinders under Who’s going as people not on your roster." }),
          templateField("pbe_partner_other", "partner_club_other", "Partner club — not listed", "TEXT", true, [], { conditional: { fieldKey: "partner_club", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
        ] },
        { id: "pbe_roster", title: "Team members", description: "A team has 2 to 7 team members. The 7th is the alternate. Add the team coordinator above, not here.", fields: [
          templateField("pbe_member_first", "first_name", "First name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("pbe_member_last", "last_name", "Last name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("pbe_member_age", "attendee_age", "Age", "NUMBER", true, [], { scope: "ATTENDEE", helpText: "Counted on the date set for this event, not the event day." }),
          templateField("pbe_member_alternate", "alternate", "Alternate team member", "CHECKBOX", false, [], { scope: "ATTENDEE", placeholder: "This team member is the alternate.", helpText: "At most one team member is the alternate. If a team member is absent, they can still go on to the next level if the team qualifies." }),
        ] },
        { id: "pbe_confirmation", title: "Director confirmation & release", description: "A checked box replaces the signature. Every team member is an inducted Pathfinder in good standing, has not graduated from high school, and is within the event's age limit on the age date shown in the team rules.", fields: [
          // The release is a notice, not a question: it is the checkbox's own help text, so a screen reader reads it with the checkbox.
          templateField("pbe_confirm", "director_confirmation", "Director confirmation", "CHECKBOX", true, [], { placeholder: "I confirm this about every team member.", helpText: `Photo and video release (a notice, no answer needed): ${PBE_RELEASE_NOTICE}` }),
        ] },
      ],
    },
  },
  {
    key: BLANK_FORM_KEY,
    name: "Blank form",
    description: "Just a Contact section (first name, last name, email, phone). Add your own questions. No fees.",
    audience: "Blank form",
    definition: {
      title: "Event registration",
      description: "",
      confirmationMessage: "Thank you. Your registration has been received.",
      sections: [{ id: "section_contact", title: "Contact", description: "", fields: [
        { id: "field_first_name", key: "first_name", label: "First name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
        { id: "field_last_name", key: "last_name", label: "Last name", helpText: "", type: "TEXT", scope: "ATTENDEE", required: true, options: [] },
        { id: "field_email", key: "email", label: "Email address", helpText: "", type: "EMAIL", scope: "REGISTRATION", required: true, options: [] },
        { id: "field_phone", key: "phone", label: "Phone", helpText: "", type: "PHONE", scope: "REGISTRATION", required: false, options: [] },
      ] }],
    },
  },
  {
    key: BLANK_CLUB_FORM_KEY,
    name: "Blank form (club event)",
    description: "Club and contact section plus an empty club roster with name and role fields. Add your own questions. No fees.",
    audience: "Blank form",
    definition: {
      title: "Club event registration",
      description: "Register the club once and add every attendee who is going.",
      confirmationMessage: "Thank you. Your club registration has been received.",
      attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 50, attendeeLabel: "Club member", addButtonLabel: "Add another club member" },
      sections: [
        { id: "blank_club", title: "Club & contact", description: "Select the Pathfinder club and enter the director’s contact information.", fields: [
          templateField("blank_club_name", "club_name", "Pathfinder club", "SELECT", true, [], { optionSource: "CLUBS_DIRECTORY" }),
          templateField("blank_club_other", "club_name_other", "Club name — not listed", "TEXT", true, [], { conditional: { fieldKey: "club_name", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
          templateField("blank_director", "director_name", "Club director", "TEXT", true),
          templateField("blank_church", "church_name", "Church", "SELECT", false, [], { optionSource: "CHURCHES_DIRECTORY" }),
          templateField("blank_church_other", "church_name_other", "Church — not listed", "TEXT", true, [], { conditional: { fieldKey: "church_name", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
          templateField("blank_email", "email", "Email", "EMAIL", true),
          templateField("blank_phone", "phone", "Mobile phone", "PHONE", true),
        ] },
        { id: "blank_roster", title: "Club roster", description: "Add each attendee using their full first and last name.", fields: [
          templateField("blank_member_first", "first_name", "First name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("blank_member_last", "last_name", "Last name", "TEXT", true, [], { scope: "ATTENDEE" }),
          templateField("blank_member_age", "attendee_age", "Age", "NUMBER", false, [], { scope: "ATTENDEE" }),
          templateField("blank_member_role", "attendee_type", "Roster role", "RADIO", true, ["Pathfinder", "TLT", "Staff", "Child"], { scope: "ATTENDEE" }),
        ] },
      ],
    },
  },
];

/**
 * Fall Camporee (#593), derived from the Spring Camporee export so the club
 * contact fields and the roster fields stay in step: only the club section,
 * the tents and kitchen canopy, and the roster carry over. Spring's duties,
 * special activities, meal sponsorship and milestones are left out. The fee
 * field deliberately has no amount: pricing is a human decision, and
 * readiness flags it ("Set the Fall Camporee fee").
 */
function buildFallCamporeeTemplate(spring: FormTemplate): FormTemplate {
  const rekey = (id: string) => id.replace(/^sc_/, "fc_");
  const section = (id: string) => {
    const found = spring.definition.sections.find((entry) => entry.id === id);
    if (!found) throw new Error(`Spring Camporee section ${id} is missing.`);
    return found;
  };
  const cloneFields = (fields: RegistrationFormField[]) => fields.map((field) => ({ ...field, id: rekey(field.id) }));
  const camping = section("sc_camping");
  const roster = section("sc_roster");
  return {
    key: "fall_camporee",
    name: "Fall Camporee",
    description: "Club contact, campsite needs, complete roster, photo and video release, and the adult Sterling Volunteers requirement. No prices are set.",
    audience: "Club / group",
    definition: {
      title: "Fall Camporee registration",
      description: "Register the club once, choose the Camporee location, and add every attendee.",
      confirmationMessage: "Your Fall Camporee registration has been received. The calculated registration amount will be invoiced.",
      attendeeRoster: { ...spring.definition.attendeeRoster!, enabled: true },
      sections: [
        { ...section("sc_club"), id: "fc_club", fields: cloneFields(section("sc_club").fields) },
        {
          id: "fc_camping",
          title: "Camping",
          description: "Describe the campsite the club needs.",
          fields: cloneFields(camping.fields.filter((field) => field.key === "tents" || field.key === "kitchen_canopy")),
        },
        {
          ...roster,
          id: "fc_roster",
          fields: cloneFields(roster.fields).map((field) => field.key === "registration_fee"
            ? templateField(field.id, "registration_fee", "Fall Camporee fee", "CALCULATED", false, [], { scope: "ATTENDEE" })
            : field),
        },
        { id: "fc_acknowledgments", title: "Release & Sterling Volunteers", description: "The director confirms both before submitting.", fields: [
          templateField("fc_photo_release", "photo_video_release", "Photo and video release", "CHECKBOX", true, [], { placeholder: "I give permission for photos and video of our club's members to be taken and used by the Camporee organizers." }),
          templateField("fc_background_ack", "background_check_acknowledgment", "Adult Sterling Volunteers", "CHECKBOX", true, [], { placeholder: "I understand every adult attending with our club must be in compliance with Sterling Volunteers." }),
        ] },
      ],
    },
  };
}

{
  // Fall Camporee derives from the bundled Spring Camporee seed, not the synced
  // row, so it follows the code. It differs from the row only when a stored
  // version is ahead of the code.
  const springIndex = formTemplates.findIndex((template) => template.key === "spring_camporee_export");
  if (springIndex >= 0) formTemplates.splice(springIndex + 1, 0, buildFallCamporeeTemplate(formTemplates[springIndex]!));
}

/**
 * The 2026 Fluent Forms turned into templates (#606). Four are the forms of
 * event starters (Leadership Weekend, TLT Retreat, Outdoor School, Hispanic
 * Institute of Evangelism); three are add-on forms picked from the builder's
 * template list (TLT Opportunities and the two "of the Year" nominations).
 *
 * Conventions: club and church answers come from the directories (with the
 * "Not listed" fallback and a text field), names are first/last name or the
 * `contact_name` full-name key, email and phone use the ordinary `email` and
 * `phone` keys. Nothing asks about driving, and nothing collects medical
 * details. Prices are the 2026 amounts, only where the pricing features express
 * them; a fee with no known amount is left unset so readiness flags it.
 */
const directoryClub = (prefix: string, key: string, label: string, extra: Partial<RegistrationFormField> = {}) => [
  templateField(`${prefix}_club`, key, label, "SELECT", true, [], { optionSource: "CLUBS_DIRECTORY", ...extra }),
  templateField(`${prefix}_club_other`, `${key}_other`, `${label} — not listed`, "TEXT", true, [], { conditional: { fieldKey: key, operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
];

const directoryChurch = (prefix: string) => [
  templateField(`${prefix}_church`, "church_name", "Home church", "SELECT", true, [], { optionSource: "CHURCHES_DIRECTORY" }),
  templateField(`${prefix}_church_other`, "church_name_other", "Home church — not listed", "TEXT", true, [], { conditional: { fieldKey: "church_name", operator: "EQUALS", value: DIRECTORY_NOT_LISTED_VALUE } }),
];

const attendeeName = (prefix: string) => [
  templateField(`${prefix}_first`, "first_name", "First name", "TEXT", true, [], { scope: "ATTENDEE" }),
  templateField(`${prefix}_last`, "last_name", "Last name", "TEXT", true, [], { scope: "ATTENDEE" }),
];

/** The diet choices both retreat-style forms offer (#1665). */
export const dietChoices = ["Vegetarian", "Vegan", "Dairy-free", "Gluten-free"];

/**
 * The two kitchen questions (#1665): food allergies (required; "None" or the allergies written in) and diet (optional,
 * pick any). Both are sensitive and not filterable, like the dietary answer they replace. Allergies are `food_allergies`,
 * the diet stays `dietary_needs`, so older form versions and reports that read `dietary_needs` keep working.
 */
function foodAllergyAndDietFields(prefix: string, scope: RegistrationFormField["scope"]): RegistrationFormField[] {
  return [
    templateField(`${prefix}_allergies`, "food_allergies", "Food allergies", "TEXT", true, [], {
      scope,
      placeholder: "None, or list each food allergy",
      helpText: "Write None if there are no food allergies. The kitchen sees only how many people have each allergy, not names.",
      sensitive: true,
      filterable: false,
    }),
    templateField(`${prefix}_diet`, "dietary_needs", "Diet", "MULTISELECT", false, dietChoices, {
      scope,
      helpText: "Choose any that apply. Leave blank for no special diet.",
      sensitive: true,
      filterable: false,
    }),
  ];
}

const leadershipTracks = ["Basic Staff Training Certification", "Spanish Basic Staff Training", "Master Guide", "New Directors", "Pathfinder Directors", "Pathfinder Counselor Jumpstart", "TLT Class for Directors", "N/A"];

const leadershipWeekendTemplate: FormTemplate = {
  key: "leadership_weekend",
  name: "Pathfinder Leadership Weekend",
  description: "Leader information, training track, lodging and meals with early-bird pricing, and the church-billing agreement. Individuals register; their church is billed after the event.",
  audience: "Individual",
  definition: {
    title: "Pathfinder Leadership Weekend registration",
    description: "Location: Camp Heritage. Due September 1; early bird discount until August 24.",
    confirmationMessage: "Your Leadership Weekend registration has been received. Your church will be billed for lodging and meals after the event.",
    sections: [
      { id: "lw_info", title: "Your information", description: "Tell us who is attending and which club and church you serve with.", fields: [
        ...attendeeName("lw"),
        templateField("lw_gender", "gender", "Gender", "RADIO", true, ["Male", "Female"], { scope: "ATTENDEE" }),
        templateField("lw_email", "email", "Email", "EMAIL", true),
        templateField("lw_position", "club_position", "Club position", "TEXT", true),
        templateField("lw_phone", "phone", "Mobile phone", "PHONE", true),
        templateField("lw_years", "years_as_leader", "Years as a leader", "NUMBER", true, [], { ageBounds: { minimumAge: 0, maximumAge: 100 } }),
        ...directoryClub("lw", "pathfinder_club", "Pathfinder club"),
        ...directoryChurch("lw"),
        templateField("lw_address", "mailing_address", "Mailing address", "ADDRESS", false),
      ] },
      { id: "lw_training", title: "Training track", description: "Choose the class track you will attend.", fields: [
        templateField("lw_track", "training_track", "Track", "RADIO", true, leadershipTracks, { scope: "ATTENDEE", helpText: "Duplicate leadership classes in two different tracks attended within a 3-year period only have to be attended one time. You must show proof of attendance to an Area Coordinator." }),
        templateField("lw_inducted", "induction", "Would you like to be inducted?", "RADIO", true, ["Yes", "No"], { scope: "ATTENDEE" }),
        templateField("lw_teaching", "teaching_class", "Will you be teaching a class?", "RADIO", true, ["Yes", "No"], { scope: "ATTENDEE" }),
      ] },
      { id: "lw_lodging", title: "Lodging & meals", description: "Classes start Friday 7:00 p.m.; Vespers 8:15 p.m. Camping has bathhouse facilities and RV hookups. Youth cabins have A/C and heat. Bring your own bedding and towels. No pets are allowed at Camp Heritage. Please bring your manuals for updates.", fields: [
        templateField("lw_lodging_choice", "lodging", "Lodging", "RADIO", true, ["Tent or Camper", "Youth Cabin", "Child under 10"], {
          scope: "ATTENDEE",
          helpText: "Early-bird prices apply until August 24; regular prices start August 24.",
          choicePricesCents: { "Tent or Camper": 2500, "Youth Cabin": 3500, "Child under 10": 2500 },
          latePricing: { startsOn: "2026-08-24", label: "Regular pricing", choicePricesCents: { "Tent or Camper": 3500, "Youth Cabin": 4500 } },
        }),
        templateField("lw_room_with", "room_with", "I would like to room with", "TEXT", false, [], { scope: "ATTENDEE" }),
        templateField("lw_meals", "meals", "Meals", "MULTISELECT", false, ["Friday Supper", "Sabbath Breakfast", "Sabbath Lunch", "Sabbath Supper", "Sunday Breakfast"], { scope: "ATTENDEE", helpText: "All meals are vegetarian." }),
        ...foodAllergyAndDietFields("lw", "ATTENDEE"),
      ] },
      { id: "lw_agreement", title: "Agreement", description: "Confirm before submitting.", fields: [
        templateField("lw_billing_ack", "church_billing_acknowledgment", "Church billing", "CHECKBOX", true, [], { placeholder: "I understand my church will be billed for lodging and meals after the event." }),
      ] },
    ],
  },
};

const areaCoordinatorExcused = { fieldKey: "tlt_year", operator: "EQUALS", value: "Area Coordinator/Teacher" } as const;

const tltRetreatTemplate: FormTemplate = {
  key: "tlt_retreat",
  name: "TLT Retreat",
  description: "Participant, TLT year, club and director, food allergies and diet, and the retreat acknowledgments. No fees. One form for both the spring and fall retreats.",
  audience: "Individual",
  definition: {
    title: "TLT Retreat registration",
    description: "Register once for the TLT Retreat. There is no registration fee.",
    confirmationMessage: "Your TLT Retreat registration has been received. Check your email for details.",
    sections: [
      { id: "tr_participant", title: "Participant", description: "", fields: [
        ...attendeeName("tr"),
        templateField("tr_email", "email", "Participant email", "EMAIL", true),
        templateField("tr_year", "tlt_year", "TLT year", "RADIO", true, ["Year 1", "Year 2", "Year 3", "Year 4", "Staff/Chaperone", "Area Coordinator/Teacher"]),
      ] },
      { id: "tr_club", title: "Club & director", description: "Area Coordinators and teachers may leave the club and director questions blank.", fields: [
        ...directoryClub("tr", "club_name", "Pathfinder club", { optionalWhen: areaCoordinatorExcused }),
        templateField("tr_director", "club_director_name", "Club director name", "TEXT", true, [], { optionalWhen: areaCoordinatorExcused }),
        templateField("tr_director_email", "club_director_email", "Club director email", "EMAIL", true, [], { optionalWhen: areaCoordinatorExcused }),
      ] },
      { id: "tr_dietary", title: "Food allergies & diet", description: "", fields: foodAllergyAndDietFields("tr", "ATTENDEE") },
      { id: "tr_acknowledgments", title: "Acknowledgments", description: "Each participant confirms these before submitting.", fields: [
        templateField("tr_recommendations", "recommendation_forms", "I have registered and submitted three recommendation forms.", "RADIO", false, ["Yes", "N/A"], { helpText: "Spring retreat only. Leave blank at the fall retreat." }),
        templateField("tr_application_ack", "application_approved_acknowledgment", "Application approved", "CHECKBOX", true, [], { placeholder: "I understand that to attend the retreat I need to have completed my application and been approved." }),
        templateField("tr_health_ack", "health_record_acknowledgment", "Health record on file", "CHECKBOX", true, [], { placeholder: "I have a health record on file with my club and will bring a copy with me." }),
        templateField("tr_chaperone_ack", "chaperone_acknowledgment", "Attending with a chaperone", "CHECKBOX", true, [], { placeholder: "I will be attending with a staff member or chaperone from my club." }),
      ] },
    ],
  },
};

const outdoorSchoolTemplate: FormTemplate = {
  key: "outdoor_school",
  name: "Outdoor School",
  description: "School and contact, sponsors, a student roster, food and logistics, and the What to Bring reminder. The school is billed after the event; the fee has no amount set.",
  audience: "School group",
  definition: {
    title: "Outdoor School registration",
    description: "Location: Camp Heritage. The school will be billed for fees after the event. Please submit this registration by the deadline.",
    confirmationMessage: "Your Outdoor School registration has been received. The school will be billed for fees after the event.",
    attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 50, attendeeLabel: "Student", addButtonLabel: "Add another student" },
    sections: [
      { id: "os_school", title: "School & contact", description: "The school named here is the one billed after the event.", fields: [
        templateField("os_school_name", "responsible_organization", "School name", "TEXT", true),
        templateField("os_contact", "contact_name", "Registering teacher or contact name", "TEXT", true, [], { helpText: "First and last name." }),
        templateField("os_email", "email", "Contact email", "EMAIL", true),
        templateField("os_phone", "phone", "Contact phone", "PHONE", true),
      ] },
      { id: "os_sponsors", title: "Sponsors", description: "Your school must provide both a male and a female sponsor if you have both boys and girls. If that isn't possible, you may ask another school whether their sponsor will be responsible for your students in the boys' or girls' cabins.", fields: [
        templateField("os_male_1", "male_sponsor_1", "Male Sponsor 1", "TEXT"),
        templateField("os_male_2", "male_sponsor_2", "Male Sponsor 2", "TEXT"),
        templateField("os_female_1", "female_sponsor_1", "Female Sponsor 1", "TEXT"),
        templateField("os_female_2", "female_sponsor_2", "Female Sponsor 2", "TEXT"),
      ] },
      { id: "os_students", title: "Students", description: "Add each student once, using full first and last names.", fields: [
        ...attendeeName("os"),
        templateField("os_age", "attendee_age", "Age", "NUMBER", true, [], { scope: "ATTENDEE" }),
        templateField("os_gender", "gender", "Gender", "RADIO", true, ["Male", "Female"], { scope: "ATTENDEE" }),
        templateField("os_fee", "registration_fee", "Outdoor School fee", "CALCULATED", false, [], { scope: "ATTENDEE" }),
      ] },
      { id: "os_food", title: "Food & logistics", description: "", fields: [
        templateField("os_dietary", "dietary_needs", "Dietary needs", "LONG_TEXT", false, [], { helpText: "Vegetarian meals will be provided." }),
        templateField("os_sack_lunches", "sack_lunches_thursday", "Number of sack lunches needed for Thursday", "NUMBER", false),
      ] },
      { id: "os_before", title: "Before you come", description: "Please review the What to Bring list.", fields: [
        templateField("os_bring_ack", "what_to_bring_reviewed", "What to Bring list", "CHECKBOX", false, [], { placeholder: "I have reviewed the What to Bring list." }),
      ] },
    ],
  },
};

const hispanicInstituteTemplate: FormTemplate = {
  key: "hispanic_institute",
  name: "Hispanic Institute of Evangelism",
  description: "Attendee and church, the $50 semester registration (2026 price), and card payment with the platform's card fee. Use on an attendee-pay event.",
  audience: "Individual",
  definition: {
    title: "Hispanic Institute of Evangelism registration",
    description: "Register for the semester, January to June.",
    confirmationMessage: "Your Hispanic Institute of Evangelism registration has been received. Check your email for payment details.",
    payment: { enabled: true, currency: "USD", paymentMethodFieldKey: "payment_method", cardOptionValue: "Credit / debit card", percentageBasisPoints: 290, fixedFeeCents: 30, passFeeToRegistrant: true },
    sections: [
      { id: "hi_attendee", title: "Attendee", description: "", fields: [
        ...attendeeName("hi"),
        ...directoryChurch("hi"),
        templateField("hi_position", "church_position", "Position in church", "TEXT", true),
        templateField("hi_phone", "phone", "Phone", "PHONE", true),
        templateField("hi_email", "email", "Email", "EMAIL", true),
      ] },
      { id: "hi_semester", title: "Semester registration", description: "", fields: [
        templateField("hi_fee", "registration_fee", "Semester registration, January to June", "CALCULATED", false, [], { scope: "ATTENDEE", priceCents: 5000 }),
      ] },
      { id: "hi_payment", title: "Payment & comments", description: "Card payments include the configured processing fee.", stepLabel: "Payment", isReviewStep: true, fields: [
        templateField("hi_pay", "payment_method", "Payment option", "RADIO", true, ["Pay later", "Credit / debit card"]),
        templateField("hi_comments", "comments", "Comments", "LONG_TEXT", false),
      ] },
    ],
  },
};

const tltSetupOpportunity = "Come early to set up campsites, fire rings, decorations, chairs/pavilion and trash barrels";
const tltOfficeOpportunity = "Help in the office for 1 hour with registration (Thu 3–6 PM)";
const tltPraiseTeamOpportunity = "Be on the praise team";
const tltLeadershipOpportunities = [
  tltSetupOpportunity,
  "Take pictures during camporee (bring your own camera)",
  tltOfficeOpportunity,
  "Call Pathfinders to attention and give and receive the flag for flag raising/lowering",
  "Lead the Pathfinder Song (English or Spanish)",
  "Play drums and lead the clubs to the flag at flag raising/lowering",
  "Play taps or reveille at flag raising/lowering",
  "Give out prizes after the flag ceremony",
  "Direct clubs where to stand for flag raising/lowering",
  "Ring the bell 10 minutes before each activity",
  "Read a cool fact about the flag at Saturday flag lowering",
  "Be MC at vespers, Sabbath School, Sabbath afternoon skits and worship",
  tltPraiseTeamOpportunity,
  "Score events in the office (Friday 4 PM)",
  "Be on the campsite inspection team (Friday 5 PM)",
  "Friday night trash removal before sunset",
  "Be on the uniform inspection team Saturday morning",
  "Pass out awards and trophies Saturday night",
  "Help with games Saturday night",
  "Town Crier",
  "Clean up Sunday morning",
];
const tltFridayMorningEvents = ["Lest We Forget matching game", "Marching out west blindfolded", "Canoe or duct tape boat races", "Build a fire without matches", "Which way is West", "Two-man saw", "Surprise"];
const tltOregonTrailStations = [
  "Bank and General Store",
  "Newspaper Office (need someone with a camera)",
  "Robber",
  "Archery",
  "Worship (say memory verses)",
  "Log in the road",
  "Injured family member (patch up a broken arm)",
  "Trade with the Native Americans",
  "Old-fashioned hoop game",
  "Fishing at the gaga ball pit",
  "Panning for gold",
  "Meet at the flag pole to add up scores",
];
const tltShirtTypes = ["Polo", "T-Shirt"];
const tltShirtSizes = ["Adult S", "Adult M", "Adult L", "Adult XL", "Adult 2XL"];
const tltMeetingNote = "There will be a meeting Thursday night in the Lodge right after activities to go over the schedule.";

const tltOpportunitiesTemplate: FormTemplate = {
  key: "tlt_opportunities",
  name: "TLT Opportunities",
  description: "Add-on form for Spring Camporee: TLT sign-up for leadership opportunities, Friday events and the Oregon Trail, and TLT shirts. No fees.",
  audience: "Individual",
  definition: {
    title: "TLT Opportunities",
    description: "Dear TLT, we need your help to make this the best camporee ever. Please sign up for any areas that interest you, and get approval from your director before submitting.",
    confirmationMessage: `Thank you for signing up. ${tltMeetingNote}`,
    sections: [
      { id: "to_details", title: "TLT details", description: "", fields: [
        ...attendeeName("to"),
        ...directoryClub("to", "club_name", "Pathfinder club"),
        templateField("to_email", "email", "Email", "EMAIL", true),
        templateField("to_phone", "phone", "Phone", "PHONE", true),
      ] },
      { id: "to_leadership", title: "Leadership opportunities", description: "Choose every area you would like to help with.", fields: [
        templateField("to_opportunities", "leadership_opportunities", "Leadership opportunities", "MULTISELECT", false, tltLeadershipOpportunities, {
          optionDescriptions: { [tltSetupOpportunity]: "Thursday breakfast and lunch are provided; you can sleep in the cabins Wednesday night." },
        }),
        templateField("to_office_arrival", "office_arrival_time", "If helping in the office, arrival time?", "TEXT", true, [], { conditional: { fieldKey: "leadership_opportunities", operator: "INCLUDES", value: tltOfficeOpportunity } }),
        templateField("to_praise_role", "praise_team_role", "Praise team role", "TEXT", true, [], { conditional: { fieldKey: "leadership_opportunities", operator: "INCLUDES", value: tltPraiseTeamOpportunity } }),
      ] },
      { id: "to_friday", title: "Friday events", description: "Optional. Choose the events you would like to help with.", fields: [
        templateField("to_friday_morning", "friday_morning_events", "Friday morning events (9–12)", "MULTISELECT", false, tltFridayMorningEvents),
        templateField("to_oregon_trail", "oregon_trail_stations", "Friday afternoon Oregon Trail (2–4)", "MULTISELECT", false, tltOregonTrailStations),
      ] },
      { id: "to_shirt", title: "Shirt & meeting", description: tltMeetingNote, fields: [
        templateField("to_need_shirt", "need_tlt_shirt", "Need a TLT shirt?", "RADIO", true, ["Yes", "No"], { scope: "ATTENDEE" }),
        templateField("to_shirt_type", "shirt_type", "Shirt type", "RADIO", true, tltShirtTypes, { scope: "ATTENDEE", conditional: { fieldKey: "need_tlt_shirt", operator: "EQUALS", value: "Yes" } }),
        templateField("to_shirt_size", "shirt_size", "Shirt size", "SELECT", true, tltShirtSizes, { scope: "ATTENDEE", conditional: { fieldKey: "need_tlt_shirt", operator: "EQUALS", value: "Yes" } }),
        templateField("to_trade_in", "trading_in_old_shirt", "Trading in an old shirt?", "RADIO", true, ["Yes", "No"], { scope: "ATTENDEE" }),
        templateField("to_trade_type", "trade_in_shirt_type", "Old shirt type", "RADIO", true, tltShirtTypes, { scope: "ATTENDEE", conditional: { fieldKey: "trading_in_old_shirt", operator: "EQUALS", value: "Yes" } }),
        templateField("to_trade_size", "trade_in_shirt_size", "Old shirt size", "SELECT", true, tltShirtSizes, { scope: "ATTENDEE", conditional: { fieldKey: "trading_in_old_shirt", operator: "EQUALS", value: "Yes" } }),
      ] },
    ],
  },
};

/** The Pathfinder of the Year and TLT of the Year nominations share one shape (#606). */
export function buildYearNominationTemplate(kind: "Pathfinder" | "TLT"): FormTemplate {
  const prefix = kind === "Pathfinder" ? "poy" : "toy";
  const classes = ["Friend", "Friend Adv", "Companion", "Companion Adv", "Explorer", "Explorer Adv", ...(kind === "Pathfinder" ? ["Ranger", "Ranger Adv"] : [])];
  const essay = (id: string, key: string, label: string) => templateField(`${prefix}_${id}`, key, label, "LONG_TEXT", true);
  return {
    key: kind === "Pathfinder" ? "pathfinder_of_the_year" : "tlt_of_the_year",
    name: `${kind} of the Year nomination`,
    description: `Nominee, attendance, classes, Good Conduct Award, and five essay questions for the ${kind} of the Year award. No fees.`,
    audience: "Individual",
    definition: {
      title: `${kind} of the Year nomination`,
      description: `Nominate a ${kind} for ${kind} of the Year.`,
      confirmationMessage: `Your ${kind} of the Year nomination has been received. Thank you.`,
      sections: [
        { id: `${prefix}_nominee`, title: "Nominee", description: "", fields: [
          templateField(`${prefix}_nominee_name`, "nominee_name", `Name of the ${kind} nominated`, "TEXT", true),
          ...directoryClub(prefix, "club_name", "Pathfinder club"),
          templateField(`${prefix}_nominated_by`, "contact_name", "Nominated by", "TEXT", true, [], { helpText: "First and last name." }),
          templateField(`${prefix}_email`, "email", "Your email", "EMAIL", true, [], { helpText: "A confirmation is sent here." }),
          templateField(`${prefix}_age`, "nominee_age", "Age as of May 1 of the current year", "NUMBER", true, [], { ageBounds: { minimumAge: 0, maximumAge: 120 } }),
        ] },
        { id: `${prefix}_record`, title: "Attendance, classes & conduct", description: "", fields: [
          templateField(`${prefix}_attendance`, "meeting_attendance", "Attendance at Pathfinder meetings", "SELECT", true, ["80%", "85%", "90%", "95%", "100%"]),
          templateField(`${prefix}_classes`, "classes_completed", "Classes completed", "MULTISELECT", false, classes),
          templateField(`${prefix}_conduct`, "good_conduct_award", "Good Conduct Award", "RADIO", true, ["Yes", "No"]),
          templateField(`${prefix}_conduct_years`, "good_conduct_years", "How many years?", "NUMBER", true, [], { conditional: { fieldKey: "good_conduct_award", operator: "EQUALS", value: "Yes" } }),
        ] },
        { id: `${prefix}_essays`, title: "Essay questions", description: "Answer each question in your own words.", fields: [
          essay("essay_a", "essay_honor", "A. Honor completed and how the knowledge was applied"),
          essay("essay_b", "essay_service", "B. Community service projects and responsibilities"),
          essay("essay_c", "essay_talents", `C. How is this ${kind} using God-given talents?`),
          essay("essay_d", "essay_serving", `D. How is this ${kind} serving their club or church?`),
          essay("essay_e", "essay_why", `E. Why should this ${kind} be ${kind} of the Year?`),
        ] },
      ],
    },
  };
}

export const tltApplicationTemplate: FormTemplate = {
  key: "tlt_application",
  name: "TLT Application",
  description: "Add-on form: the Conference TLT application with personal and club information, three application questions, and two required acknowledgments. No fees.",
  audience: "Individual",
  definition: {
    title: "TLT Application",
    description: "{shortName} Pathfinders. Apply for the Conference TLT Program.",
    confirmationMessage: "Your TLT application has been received. Thank you.",
    sections: [
      { id: "ta_personal", title: "Personal information", description: "", fields: [
        templateField("ta_full_name", "full_name", "Full name", "TEXT", true, [], { helpText: "First and last name." }),
        templateField("ta_email", "email", "Email", "EMAIL", true),
        templateField("ta_grade", "grade_coming_school_year", "Grade in the coming school year", "TEXT", true),
        templateField("ta_address", "mailing_address", "Address", "ADDRESS", true),
        templateField("ta_gender", "gender", "Gender", "RADIO", true, ["Male", "Female"]),
      ] },
      { id: "ta_club", title: "Club information", description: "", fields: [
        ...directoryClub("ta", "club_name", "Pathfinder club"),
        templateField("ta_years_in_club", "years_in_club", "Number of years in the club", "NUMBER", true, [], { ageBounds: { minimumAge: 0, maximumAge: 100 } }),
        templateField("ta_director", "club_director_name", "Director's name", "TEXT", true),
        templateField("ta_director_email", "club_director_email", "Director's email", "EMAIL", true),
        templateField("ta_meal", "meal_preference", "Meal preferences", "SELECT", true, ["Vegan", "Gluten Free", "Both", "Neither"]),
        templateField("ta_previous_years", "previous_conference_tlt_years", "How many years previous have you been a Conference TLT?", "NUMBER", true, [], { ageBounds: { minimumAge: 0, maximumAge: 100 } }),
      ] },
      { id: "ta_questions", title: "Application questions", description: "Please answer each question thoughtfully and in your own words.", fields: [
        templateField("ta_why", "why_conference_tlt", "Why do you wish to be a part of the Conference TLT Program?", "LONG_TEXT", true),
        templateField("ta_purpose_pathfinders", "purpose_of_pathfinders", "In your opinion, what is the purpose of Pathfinders?", "LONG_TEXT", true),
        templateField("ta_purpose_tlt", "purpose_of_tlt_program", "In your opinion, what is the purpose of the TLT Program?", "LONG_TEXT", true),
      ] },
      { id: "ta_acknowledgments", title: "Acknowledgments", description: "Both are required before submitting.", fields: [
        templateField("ta_accuracy_ack", "accuracy_acknowledgment", "Accuracy and commitment", "CHECKBOX", true, [], { placeholder: "I affirm that the information above is accurate and I am committed to participating in the TLT Program." }),
        templateField("ta_approval_ack", "application_approved_acknowledgment", "Application approval", "CHECKBOX", true, [], { placeholder: "I understand that to attend the retreat, I need to have completed my application and have been approved." }),
      ] },
    ],
  },
};

// Quantity times unit price is expressible: a NUMBER field with `priceCents` charges quantity x price, and the
// registration total is the sum of the lines, so the three prices below are set (2026 sheet) and no total field is needed.
const quantityBounds = { minimumAge: 0, maximumAge: 1000 };
const conferencePatchesTemplate: FormTemplate = {
  key: "conference_patches_pins",
  name: "Conference shoulder patches and pins order",
  description: "Add-on form: an order for Pathfinder and Adventurer shoulder patches and the Conference pin at the 2026 unit prices, with card payment. Postage not included. Use on an attendee-pay event.",
  audience: "Individual",
  definition: {
    title: "Conference shoulder patches and pins order",
    description: "Postage not included.",
    confirmationMessage: "Your order has been received. Postage is not included. Check your email for payment details.",
    payment: { enabled: true, currency: "USD", paymentMethodFieldKey: "payment_method", cardOptionValue: "Credit / debit card", percentageBasisPoints: 290, fixedFeeCents: 30, passFeeToRegistrant: true },
    requireAtLeastOne: { fieldKeys: ["pathfinder_shoulder_patch_quantity", "pathfinder_conference_pin_quantity", "adventurer_shoulder_patch_quantity"], message: "Order at least one item." },
    sections: [
      { id: "cp_orderer", title: "Orderer", description: "", fields: [
        templateField("cp_name", "contact_name", "Name", "TEXT", true, [], { helpText: "First and last name." }),
        templateField("cp_email", "email", "Email", "EMAIL", true),
        ...directoryClub("cp", "club_name", "Club name"),
        templateField("cp_address", "mailing_address", "Mailing address", "ADDRESS", true),
      ] },
      { id: "cp_order", title: "Order", description: "Enter how many of each you want. The total is worked out for you. Postage not included.", fields: [
        templateField("cp_exchange", "patches_to_exchange", "Pathfinder shoulder patch to exchange", "NUMBER", false, [], { ageBounds: quantityBounds }),
        templateField("cp_pf_patch", "pathfinder_shoulder_patch_quantity", "Pathfinder Shoulder Patch", "NUMBER", false, [], { ageBounds: quantityBounds, priceCents: 125, helpText: "$1.25 each. 2 3/8 in H × 3 1/2 in W" }),
        templateField("cp_pin", "pathfinder_conference_pin_quantity", "Pathfinder Conference Pin", "NUMBER", false, [], { ageBounds: quantityBounds, priceCents: 275, helpText: "$2.75 each. Colorful 1½ inch epoxy pin on gold metal" }),
        templateField("cp_adv_patch", "adventurer_shoulder_patch_quantity", "Adventurer Shoulder Patch", "NUMBER", false, [], { ageBounds: quantityBounds, priceCents: 225, helpText: "$2.25 each. 2 in H × 3.13 in W" }),
      ] },
      { id: "cp_payment", title: "Payment", description: "Card payments include the configured processing fee. Postage not included.", stepLabel: "Payment", isReviewStep: true, fields: [
        templateField("cp_pay", "payment_method", "Payment option", "RADIO", true, ["Pay later", "Credit / debit card"]),
      ] },
    ],
  },
};

formTemplates.splice(
  formTemplates.findIndex((template) => template.key === "honors_weekend") + 1,
  0,
  leadershipWeekendTemplate,
  tltRetreatTemplate,
  outdoorSchoolTemplate,
  seededFormTemplate("music_festival"),
  hispanicInstituteTemplate,
  tltOpportunitiesTemplate,
  buildYearNominationTemplate("Pathfinder"),
  buildYearNominationTemplate("TLT"),
  tltApplicationTemplate,
  conferencePatchesTemplate,
);

// The Adventurer club forms (#1222) are information form templates: the information form builder offers them, a registration form picker never does.
formTemplates.push(...adventurerInformationTemplates);

/**
 * Drops keys from the "at least one" rule (#606) that no longer name a field, and the rule itself once fewer
 * than two remain, so removing or renaming a referenced field never leaves a definition that cannot be saved.
 */
export function pruneRequireAtLeastOne<T extends { requireAtLeastOne?: { fieldKeys: string[]; message: string }; sections: ReadonlyArray<{ fields: ReadonlyArray<{ key: string }> }> }>(definition: T): T {
  const rule = definition.requireAtLeastOne;
  if (!rule) return definition;
  const existing = new Set(definition.sections.flatMap((section) => section.fields.map((field) => field.key)));
  const fieldKeys = rule.fieldKeys.filter((key) => existing.has(key));
  if (fieldKeys.length === rule.fieldKeys.length) return definition;
  if (fieldKeys.length >= 2) return { ...definition, requireAtLeastOne: { ...rule, fieldKeys } };
  const rest = { ...definition };
  delete rest.requireAtLeastOne;
  return rest;
}

/**
 * Reads the in-process list, so a seeded template here is the bundled seed.
 * Form creation and the picker use the synced row; the two differ only when a
 * stored version is ahead of the code.
 *
 * A few templates hold the conference's name as a placeholder (`branding-text.ts`, #2026). The template comes back filled
 * from the branding given, or from the neutral one when none is (so a placeholder never reaches a page).
 */
export function getFormTemplate(key: string, branding: Branding = DEFAULT_BRANDING) {
  const template = formTemplates.find((candidate) => candidate.key === key);
  return template ? fillBrandingDeep(template, branding) : null;
}

function hasValue(value: unknown) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainAddressObject(value)) return hasAddressValue(value);
  return typeof value === "string" && value.trim().length > 0;
}

/** Whether an answer counts as given for a required field (the server's rule, so a form can check the same thing before sending). */
export function answerIsGiven(value: unknown) {
  return hasValue(value);
}

type FieldCondition = NonNullable<RegistrationFormField["conditional"]>;

/** One field condition (field / operator / value) against a set of answers; shared with form notification routing (#1081). */
export function conditionMatches(condition: FieldCondition, responses: Record<string, unknown>) {
  const actual = responses[condition.fieldKey];
  const expected = condition.value;
  if (condition.operator === "NOT_EMPTY") return hasValue(actual);
  if (condition.operator === "INCLUDES") return Array.isArray(actual) ? actual.map(String).includes(expected) : String(actual ?? "").includes(expected);
  if (condition.operator === "NOT_EQUALS") return String(actual ?? "") !== expected;
  return String(actual ?? "") === expected;
}

/**
 * Whether the answers show the question. A single `conditional` is an All
 * group of one, so a form saved before groups existed evaluates exactly as it
 * did; Any needs one matching condition. Every caller (pricing, capacity,
 * validation, preview, reports) goes through this, so a hidden question is
 * hidden everywhere.
 */
export function isFieldVisible(field: RegistrationFormField, responses: Record<string, unknown>) {
  const rule = fieldVisibilityRule(field);
  if (!rule) return true;
  return evaluateVisibilityRule(rule, (condition) => conditionMatches(condition, responses));
}

/** Whether a required field has been made optional for this person by "optional when". */
export function isFieldOptionalByCondition(field: RegistrationFormField, responses: Record<string, unknown>) {
  return Boolean(field.required && field.optionalWhen && conditionMatches(field.optionalWhen, responses));
}

/** Required for this person: required, and not excused by "optional when". */
export function isFieldRequired(field: RegistrationFormField, responses: Record<string, unknown>) {
  return field.required && !isFieldOptionalByCondition(field, responses);
}

export function getAttendeeRosterConfig(definition: RegistrationFormDefinition): AttendeeRosterConfig {
  return definition.attendeeRoster ?? {
    enabled: false,
    minAttendees: 1,
    maxAttendees: 1,
    attendeeLabel: "Attendee",
    addButtonLabel: "Add another attendee",
  };
}

export function localCalendarDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export type FieldPriceWindow = z.infer<typeof priceWindowSchema>;

/**
 * A field's price windows in date order, from either storage shape: one window
 * is `latePricing` (the shape every form saved before #1509 uses), two or
 * three are `pricingWindows`. Every reader of a field's dated prices goes
 * through here so none can disagree with what is charged.
 */
export function fieldPriceWindows(field: Pick<RegistrationFormField, "latePricing" | "pricingWindows">): FieldPriceWindow[] {
  if (field.pricingWindows && field.pricingWindows.length > 0) return field.pricingWindows;
  return field.latePricing ? [field.latePricing] : [];
}

/** The windows that have started on `pricingDate`, oldest first. */
export function activePriceWindows(field: Pick<RegistrationFormField, "latePricing" | "pricingWindows">, pricingDate = localCalendarDate()): FieldPriceWindow[] {
  return fieldPriceWindows(field).filter((window) => pricingDate >= window.startsOn);
}

/** The latest window that has started on `pricingDate`, if any. */
export function activePriceWindow(field: Pick<RegistrationFormField, "latePricing" | "pricingWindows">, pricingDate = localCalendarDate()): FieldPriceWindow | undefined {
  return activePriceWindows(field, pricingDate).at(-1);
}

/**
 * True when the label in force belongs to a rate before the field's last window: the starting-price label or a
 * middle window. Only the last window (and every one-window `latePricing`) is the late rate. Mirrors the club
 * packet rule in `modules/reporting/club-event-reports.ts`; `lateRate` in attendance reconciliation reads it.
 */
export function isEarlierRateLabel(field: Pick<RegistrationFormField, "latePricing" | "pricingWindows" | "basePricingLabel">, pricingDate = localCalendarDate()): boolean {
  const windows = fieldPriceWindows(field);
  const started = activePriceWindows(field, pricingDate).length;
  if (windows.length === 0 || fieldPricingLabel(field, pricingDate) === undefined) return false;
  return started < windows.length;
}

/** Whether a stored line item is at the late rate: it has a pricing label that is not an earlier rate. Old stored lines have no flag, so any label reads as late, as before. */
export function isLateRateLine(line: { pricingLabel?: unknown; earlierRate?: unknown }): boolean {
  return typeof line.pricingLabel === "string" && line.earlierRate !== true;
}

/** The label of the pricing in force on `pricingDate`: the latest started window, else the starting-price label, else none. */
export function fieldPricingLabel(field: Pick<RegistrationFormField, "latePricing" | "pricingWindows" | "basePricingLabel">, pricingDate = localCalendarDate()): string | undefined {
  const window = activePriceWindow(field, pricingDate);
  if (window) return window.label;
  return fieldPriceWindows(field).length > 0 ? field.basePricingLabel : undefined;
}

function attendeeDisplayName(responses: Record<string, unknown>, index: number, attendeeLabel: string) {
  const firstName = typeof responses.first_name === "string" ? responses.first_name.trim() : "";
  const lastName = typeof responses.last_name === "string" ? responses.last_name.trim() : "";
  const splitName = formatPersonName({ firstName, lastName });
  if (splitName) return splitName;
  for (const key of attendeeNameKeys) {
    const value = responses[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return `${attendeeLabel} ${index + 1}`;
}

/**
 * The prices a field charges on `pricingDate`, exactly as `pricedLineItem`
 * resolves them. Starting from the base prices, each window that has started
 * is applied in date order: its `priceCents` replaces the price and its choice
 * map overrides per choice; a choice a window omits keeps the latest earlier
 * price. With one window this is the old late-pricing merge. A field is
 * choice-priced only when the merged map has at least one entry; an empty map
 * (the builder used to write `{}` for the Quick choices preset and the
 * late-pricing toggle) falls back to `priceCents`. An entry of 0 is an
 * explicit free choice and still counts. Shared so a display of prices can
 * never disagree with what is charged.
 *
 * Prices by attendee type (#1509) merge the same way, per type code: the base
 * map, then each started window's map in date order. The merged map, when it
 * has an entry, replaces the flat price for a person of that type (see
 * `priceForAttendeeType`); a field without the key resolves exactly as before.
 */
export function resolveFieldPrices(field: Pick<RegistrationFormField, "priceCents" | "choicePricesCents" | "latePricing" | "pricingWindows"> & { attendeeTypePricesCents?: Record<string, number> | undefined }, pricingDate = localCalendarDate()) {
  let priceCents = field.priceCents;
  const merged: Record<string, number> = { ...(field.choicePricesCents ?? {}) };
  const typeMerged: Record<string, number> = { ...(field.attendeeTypePricesCents ?? {}) };
  for (const window of activePriceWindows(field, pricingDate)) {
    priceCents = window.priceCents ?? priceCents;
    Object.assign(merged, window.choicePricesCents ?? {});
    Object.assign(typeMerged, window.attendeeTypePricesCents ?? {});
  }
  const choicePricesCents = Object.keys(merged).length > 0 ? merged : undefined;
  return {
    priceCents,
    choicePricesCents,
    ...(Object.keys(typeMerged).length > 0 ? { attendeeTypePricesCents: typeMerged } : {}),
  };
}

export class AttendeeTypeAnswerError extends TypeError {
  constructor() {
    super("The attendee-type answer must be text.");
    this.name = "AttendeeTypeAnswerError";
  }
}

/** Whether a one-choice field's answer can change what is charged, directly or by showing or hiding another question. */
export function choiceAffectsPrice(definition: RegistrationFormDefinition, field: RegistrationFormField) {
  if (
    field.optionSource === "ATTENDEE_TYPES"
    || field.priceCents !== undefined
    || field.choicePricesCents !== undefined
    || field.latePricing !== undefined
    || field.pricingWindows !== undefined
    || definition.payment?.paymentMethodFieldKey === field.key
  ) return true;
  return definition.sections.some((section) => section.fields.some((other) => (
    other.conditional?.fieldKey === field.key
    || other.conditionalGroup?.conditions.some((condition) => condition.fieldKey === field.key)
  )));
}

/**
 * The flat price, or the price for the attendee's type when the field has one for it. A type with no entry (or a
 * deactivated one) pays the flat price, as does a person who has not answered yet. A given answer that is not text is an
 * error where the field is priced by type.
 */
export function priceForAttendeeType(resolved: { priceCents: number | undefined; attendeeTypePricesCents?: Record<string, number> | undefined }, attendeeTypeCode: unknown): number | undefined {
  if (resolved.attendeeTypePricesCents && typeof attendeeTypeCode !== "string" && hasValue(attendeeTypeCode)) {
    throw new AttendeeTypeAnswerError();
  }
  if (typeof attendeeTypeCode === "string" && resolved.attendeeTypePricesCents && Object.hasOwn(resolved.attendeeTypePricesCents, attendeeTypeCode)) {
    return resolved.attendeeTypePricesCents[attendeeTypeCode];
  }
  return resolved.priceCents;
}

/** The key of the form's attendee-type selector, if it has one. */
function attendeeTypeSelectorKey(definition: RegistrationFormDefinition): string | undefined {
  return definition.sections.flatMap((section) => section.fields).find((field) => field.optionSource === "ATTENDEE_TYPES")?.key;
}

function pricedLineItem(
  field: RegistrationFormField,
  responses: Record<string, unknown>,
  pricingDate: string,
  attendee?: { index: number; label: string },
  registrationContext?: { attendeeCount: number },
  attendeeTypeKey?: string,
): FormCalculation["lineItems"][number] | null {
  // An Information block (#284) is never priced.
  if (isUnansweredField(field)) return null;
  if (!isFieldVisible(field, responses)) return null;
  const value = responses[field.key];
  if (field.creditCentsPerUnit !== undefined) {
    // A credit (#409, e.g. Camporee's per-person meal sponsorship): units
    // entered subtract from the total, capped at the registration's own
    // headcount when configured so a club can never claim more credit than
    // it has people to feed. `finalizeCalculation` floors the total at $0.
    const rawUnits = Math.max(0, Math.trunc(Number(value) || 0));
    const units = field.capUnitsAtAttendeeCount && registrationContext
      ? Math.min(rawUnits, registrationContext.attendeeCount)
      : rawUnits;
    const creditCents = units * field.creditCentsPerUnit;
    if (creditCents === 0) return null;
    return { key: field.key, label: field.label, amountCents: Math.round(creditCents) };
  }
  const resolved = resolveFieldPrices(field, pricingDate);
  const { choicePricesCents } = resolved;
  const priceCents = attendeeTypeKey && field.scope === "ATTENDEE" ? priceForAttendeeType(resolved, responses[attendeeTypeKey]) : resolved.priceCents;
  const pricingLabel = fieldPricingLabel(field, pricingDate);
  let amountCents = 0;
  if (choicePricesCents) {
    const selections = Array.isArray(value) ? value.map(String) : hasValue(value) ? [String(value)] : [];
    amountCents = selections.reduce((total, selection) => total + (choicePricesCents[selection] ?? 0), 0);
  } else if (priceCents !== undefined && field.type === "CALCULATED") amountCents = priceCents;
  else if (priceCents && field.type === "NUMBER") amountCents = Math.max(0, Number(value) || 0) * priceCents;
  else if (priceCents && hasValue(value)) amountCents = priceCents;
  if (amountCents <= 0) return null;
  return {
    key: attendee ? `attendees.${attendee.index}.${field.key}` : field.key,
    label: attendee ? `${field.label} — ${attendee.label}` : field.label,
    amountCents: Math.round(amountCents),
    ...(pricingLabel !== undefined ? { pricingLabel } : {}),
    ...(pricingLabel !== undefined && isEarlierRateLabel(field, pricingDate) ? { earlierRate: true as const } : {}),
    ...(attendee ? { attendeeIndex: attendee.index, attendeeLabel: attendee.label } : {}),
  };
}

function finalizeCalculation(
  definition: RegistrationFormDefinition,
  registrationResponses: Record<string, unknown>,
  rawLineItems: FormCalculation["lineItems"],
) {
  // A credit line item (a per-person meal sponsorship credit, #409) could
  // carry the sum negative. Clamp each credit, generically rather than in any
  // one form, to what the charges leave, so no registration is ever billed
  // less than $0 and the stored line items always add up to the subtotal.
  let remainingCents = rawLineItems.reduce(
    (total, item) => total + Math.max(item.amountCents, 0),
    0,
  );
  const lineItems: FormCalculation["lineItems"] = [];
  for (const item of rawLineItems) {
    if (item.amountCents >= 0) {
      lineItems.push(item);
      continue;
    }
    const appliedCents = Math.max(item.amountCents, -remainingCents);
    remainingCents += appliedCents;
    if (appliedCents !== 0) lineItems.push({ ...item, amountCents: appliedCents });
  }
  const subtotalCents = lineItems.reduce((total, item) => total + item.amountCents, 0);
  const payment = definition.payment;
  const cardSelected = Boolean(payment?.enabled && registrationResponses[payment.paymentMethodFieldKey] === payment.cardOptionValue);
  const processingFeeCents = processingFeeForSubtotal(
    payment,
    subtotalCents,
    cardSelected,
  );
  return { subtotalCents, processingFeeCents, totalCents: subtotalCents + processingFeeCents, lineItems };
}

/**
 * The same calculation with a registration-level line added, replaced (same key) or, with `null`, removed: a line the
 * form's own fields do not price, such as lodging (#199). The processing fee follows the new subtotal exactly as it
 * does for the form's own lines. Add the line **before** any promo code is applied (#803): a registration-level code
 * discounts the whole subtotal, lodging included.
 */
export function calculationWithLine(
  definition: RegistrationFormDefinition,
  registrationResponses: Record<string, unknown>,
  calculation: FormCalculation,
  key: string,
  line: FormCalculation["lineItems"][number] | null,
): FormCalculation {
  const others = calculation.lineItems.filter((item) => item.key !== key);
  return finalizeCalculation(definition, registrationResponses, line ? [...others, line] : others);
}

/**
 * Adds a registration-level line that no promo code touches to a calculation that may already carry a discount: the
 * discount was worked out on the other lines, so the line is added after it (subtotal, pre-discount subtotal and lines) and
 * the processing fee follows the new subtotal. Only an amendment of a registration submitted before promo codes covered
 * lodging (#803) uses it; every new calculation adds the line first (`calculationWithLine`).
 */
export function addUndiscountedLine<T extends FormCalculation & { preDiscountSubtotalCents?: number }>(
  definition: RegistrationFormDefinition,
  registrationResponses: Record<string, unknown>,
  calculation: T,
  line: FormCalculation["lineItems"][number],
): T {
  const payment = definition.payment;
  const cardSelected = Boolean(payment?.enabled && registrationResponses[payment.paymentMethodFieldKey] === payment.cardOptionValue);
  const before = calculation.lineItems.find((item) => item.key === line.key)?.amountCents ?? 0;
  const lineItems = [...calculation.lineItems.filter((item) => item.key !== line.key), line];
  const subtotalCents = calculation.subtotalCents - before + line.amountCents;
  const processingFeeCents = processingFeeForSubtotal(payment, subtotalCents, cardSelected);
  return {
    ...calculation,
    lineItems,
    subtotalCents,
    processingFeeCents,
    totalCents: subtotalCents + processingFeeCents,
    ...(calculation.preDiscountSubtotalCents !== undefined ? { preDiscountSubtotalCents: calculation.preDiscountSubtotalCents - before + line.amountCents } : {}),
  };
}

export function processingFeeForSubtotal(
  payment: RegistrationFormDefinition["payment"],
  subtotalCents: number,
  cardSelected = true,
) {
  if (
    !payment?.enabled
    || !payment.passFeeToRegistrant
    || !cardSelected
    || !Number.isSafeInteger(subtotalCents)
    || subtotalCents <= 0
  ) {
    return 0;
  }
  const rate = payment.percentageBasisPoints / 10_000;
  const grossTotal = Math.ceil(
    (subtotalCents + payment.fixedFeeCents) / (1 - rate),
  );
  return Math.max(0, grossTotal - subtotalCents);
}

/** The priced lines of a form with no roster, without any sum (church-billed events never total in the browser, #621). */
export function calculateFormLineItems(definition: RegistrationFormDefinition, responses: Record<string, unknown>, pricingDate = localCalendarDate()): FormCalculation["lineItems"] {
  // No repeatable roster: the registrant is the one person on it.
  const registrationContext = { attendeeCount: 1 };
  const typeKey = attendeeTypeSelectorKey(definition);
  return definition.sections
    .flatMap((section) => section.fields)
    .map((field) => pricedLineItem(field, responses, pricingDate, undefined, registrationContext, typeKey))
    .filter((item): item is NonNullable<typeof item> => item !== null);
}

export function calculateFormTotal(definition: RegistrationFormDefinition, responses: Record<string, unknown>, pricingDate = localCalendarDate()): FormCalculation {
  return finalizeCalculation(definition, responses, calculateFormLineItems(definition, responses, pricingDate));
}

/** The priced lines of a roster form, without any sum (church-billed events never total in the browser, #621). */
export function calculateRosterLineItems(
  definition: RegistrationFormDefinition,
  registrationResponses: Record<string, unknown>,
  attendeeResponses: Array<Record<string, unknown>>,
  pricingDate = localCalendarDate(),
  /**
   * Attendees (by index) who are on the roster but not priced here (#2080): a coach counted and charged with another team
   * of the same club. They add no attendee line and are left out of the attendee count; indexes of the others are kept.
   */
  unpricedAttendeeIndexes?: ReadonlySet<number>,
): FormCalculation["lineItems"] {
  const fields = definition.sections.flatMap((section) => section.fields);
  const unpricedCount = unpricedAttendeeIndexes ? attendeeResponses.filter((_, index) => unpricedAttendeeIndexes.has(index)).length : 0;
  const registrationContext = { attendeeCount: attendeeResponses.length - unpricedCount };
  const typeKey = attendeeTypeSelectorKey(definition);
  const lineItems: FormCalculation["lineItems"] = fields
    .filter((field) => field.scope === "REGISTRATION")
    .map((field) => pricedLineItem(field, registrationResponses, pricingDate, undefined, registrationContext))
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const roster = getAttendeeRosterConfig(definition);
  attendeeResponses.forEach((responses, index) => {
    if (unpricedAttendeeIndexes?.has(index)) return;
    const mergedResponses = { ...registrationResponses, ...responses };
    const label = attendeeDisplayName(responses, index, roster.attendeeLabel);
    for (const field of fields) {
      if (field.scope !== "ATTENDEE") continue;
      const item = pricedLineItem(field, mergedResponses, pricingDate, { index, label }, undefined, typeKey);
      if (item) lineItems.push(item);
    }
  });
  return lineItems;
}

export function calculateRosterTotal(
  definition: RegistrationFormDefinition,
  registrationResponses: Record<string, unknown>,
  attendeeResponses: Array<Record<string, unknown>>,
  pricingDate = localCalendarDate(),
  unpricedAttendeeIndexes?: ReadonlySet<number>,
): FormCalculation {
  return finalizeCalculation(
    definition,
    registrationResponses,
    calculateRosterLineItems(definition, registrationResponses, attendeeResponses, pricingDate, unpricedAttendeeIndexes),
  );
}

export function summarizeChoiceUsage(definition: RegistrationFormDefinition, responseSets: Array<Record<string, unknown>>): ChoiceUsage {
  const usage: ChoiceUsage = {};
  for (const section of definition.sections) {
    for (const field of section.fields) {
      if (!isChoiceFieldType(field.type) || getAvailabilityMode(field) === "NONE") continue;
      usage[field.key] = Object.fromEntries(field.options.map((option) => [option, { total: 0, first: 0, second: 0 }]));
    }
  }
  for (const responses of responseSets) {
    for (const [fieldKey, choices] of Object.entries(usage)) {
      const value = responses[fieldKey];
      const selected = Array.isArray(value) ? value.map(String) : hasValue(value) ? [String(value)] : [];
      selected.forEach((option, index) => {
        const stats = choices[option];
        if (!stats) return;
        stats.total += 1;
        if (index === 0) stats.first += 1;
        if (index === 1) stats.second += 1;
      });
    }
  }
  return usage;
}

/** FB-5 (#569): no date answer may fall before this year. */
export const EARLIEST_DATE_YEAR = 1900;
export const EARLIEST_DATE_VALUE = `${EARLIEST_DATE_YEAR}-01-01`;

/** Keys that explicitly hold a birth date. Labels are never guessed at, so a
 * "Expected birth date" field (a due date) is not treated as one. */
export const BIRTH_DATE_FIELD_KEYS = ["birth_date", "date_of_birth", "dob", "birthdate"] as const;

/** True for a DATE field whose key explicitly marks it as a birth date. */
export function isBirthDateField(field: Pick<RegistrationFormField, "type" | "key">) {
  return field.type === "DATE" && (BIRTH_DATE_FIELD_KEYS as readonly string[]).includes(field.key);
}

/** Today's calendar date in the event's zone (Chicago), YYYY-MM-DD: the latest a
 * birth date may be. Not UTC, so it doesn't flip at UTC midnight. */
export function todayDateValue(now: Date = new Date()) {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
}

/** The `min`/`max` attributes a DATE input should carry. */
export function dateFieldBounds(field: Pick<RegistrationFormField, "type" | "key" | "label">, now?: Date) {
  return { min: EARLIEST_DATE_VALUE, max: isBirthDateField(field) ? todayDateValue(now) : undefined };
}

/** Null when the (already well-formed) date is acceptable, else the reason. */
export function dateFieldProblem(
  field: Pick<RegistrationFormField, "type" | "key" | "label">,
  date: string,
  now: Date = new Date(),
) {
  if (date < EARLIEST_DATE_VALUE) return `${fieldDisplayLabel(field)} can't be before ${EARLIEST_DATE_YEAR}.`;
  if (isBirthDateField(field) && date > todayDateValue(now)) return `${fieldDisplayLabel(field)} can't be in the future.`;
  return null;
}

/**
 * The message for a phone, email, number or date answer that fails its type's
 * check (#855), or null. Runs the shared validators on the server and, for the
 * inline message, in the browser. An answer equal to `stored` is an old one the
 * person left alone, so it passes. The message never echoes the value.
 */
export function typedAnswerProblem(field: RegistrationFormField, value: unknown, stored?: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (field.type === "EMAIL" || field.type === "PHONE" || field.type === "DATE") {
    if (typeof value !== "string") return `${fieldDisplayLabel(field)} must be text.`;
    if (isUnchangedFromStored(value, stored)) return null;
    const check = field.type === "EMAIL" ? validateEmail(value) : field.type === "PHONE" ? validatePhone(value) : validateDate(value);
    if (!check.ok) return typedProblemMessage(field.type === "EMAIL" ? "email" : field.type === "PHONE" ? "phone" : "date", fieldDisplayLabel(field), check.problem);
    return field.type === "DATE" ? dateFieldProblem(field, check.value) : null;
  }
  if (field.type === "NUMBER") {
    if (typeof value !== "number" && typeof value !== "string") return `${fieldDisplayLabel(field)} must be a number.`;
    if (isUnchangedFromStored(value, stored)) return null;
    // A priced or credited quantity is a whole number (#2187); a saved decimal is flagged by `typedFieldNote`, not broken.
    if (isWholeQuantityField(field) && validateNumber(value).ok && !Number.isInteger(Number(value))) return WHOLE_NUMBER_MESSAGE;
    const bounds = numberFieldBounds(field);
    if (bounds) {
      const check = validateNumber(value, { min: bounds.minimumAge, max: bounds.maximumAge, integer: true });
      return check.ok ? null : `${fieldDisplayLabel(field)} must be a whole number from ${bounds.minimumAge} to ${bounds.maximumAge}.`;
    }
    return validateNumber(value, { min: 0, max: 100000 }).ok ? null : `${fieldDisplayLabel(field)} must be a number from 0 to 100,000.`;
  }
  return null;
}

/**
 * The inline note under a phone, email, number or date answer (#855, #1193), shared by the public registration form and any
 * other editor that shows one. `flagged` is an old saved answer left alone that fails today's rules: it always reads
 * "This saved answer needs correcting." and never blocks. A changed answer that fails is `invalid` and its message shows
 * once `shown` (after the person leaves the field). The message never carries the value.
 */
export function typedFieldNote(field: RegistrationFormField, value: unknown, stored: unknown, shown: boolean): { message: string; flagged: boolean; invalid: boolean } {
  const raw = typedAnswerProblem(field, value);
  if (raw === null) return { message: "", flagged: false, invalid: false };
  if (typedAnswerProblem(field, value, stored) === null) return { message: `${raw} This saved answer needs correcting.`, flagged: true, invalid: false };
  return { message: shown ? raw : "", flagged: false, invalid: shown };
}

/**
 * Stores phone answers in one form, "(515) 555-0134" (#855). A phone that does
 * not pass is left as it was, for the validator to report or, for an old
 * answer, to keep. Returns a copy.
 */
export function normalizeTypedAnswers(definition: RegistrationFormDefinition, responses: Record<string, unknown>): Record<string, unknown> {
  const next = { ...responses };
  for (const section of definition.sections) {
    for (const field of section.fields) {
      const value = next[field.key];
      if (field.type !== "PHONE" || typeof value !== "string") continue;
      next[field.key] = normalizePhoneAnswer(value);
    }
  }
  return next;
}

export function validateTestResponses(
  definition: RegistrationFormDefinition,
  responses: Record<string, unknown>,
  usage: ChoiceUsage = {},
  scope?: RegistrationFormField["scope"],
  options: {
    ignoreAvailability?: boolean;
    ignoredFieldKeys?: readonly string[];
    /** Required fields that may be left empty (checked normally when answered). */
    optionalFieldKeys?: readonly string[];
    /**
     * The answers already stored (#855). A phone, email, number or date the
     * person did not change is not re-checked, so an old answer that fails
     * today's rules never blocks saving the rest of the record. A one-choice
     * answer that is not text is kept the same way only when it cannot change a price.
     */
    previousResponses?: Record<string, unknown>;
  } = {},
) {
  const ignoredFieldKeys = new Set(options.ignoredFieldKeys ?? []);
  const optionalFieldKeys = new Set(options.optionalFieldKeys ?? []);
  const issues: Array<{ fieldId: string; key: string; message: string }> = [];
  for (const section of definition.sections) {
    for (const field of section.fields) {
      if (scope && field.scope !== scope) continue;
      if (ignoredFieldKeys.has(field.key)) continue;
      // An Information block (#284) is shown, never answered: nothing under its key is validated or required.
      if (isUnansweredField(field)) continue;
      if (!isFieldVisible(field, responses)) continue;
      const value = responses[field.key];
      const requiredHere = isFieldRequired(field, responses);
      if (requiredHere && !optionalFieldKeys.has(field.key) && !hasValue(value)) {
        issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} is required.` });
        continue;
      }
      if (!hasValue(value)) continue;
      // An old stored one-choice answer that is not text and cannot change a price may stay while it is unchanged.
      if (
        (field.type === "SELECT" || field.type === "RADIO")
        && typeof value !== "string"
        && options.previousResponses !== undefined
        && JSON.stringify(value) === JSON.stringify(options.previousResponses[field.key])
        && !choiceAffectsPrice(definition, field)
      ) continue;
      if ((field.type === "TEXT" || field.type === "LONG_TEXT" || field.type === "EMAIL" || field.type === "PHONE" || field.type === "DATE" || field.type === "SELECT" || field.type === "RADIO") && typeof value !== "string") {
        issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must be text.` });
        continue;
      }
      if (field.type === "SIGNATURE") {
        if (typeof value !== "string") {
          issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must be text.` });
          continue;
        }
        if (value.trim().length > SIGNATURE_NAME_MAX) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must be ${SIGNATURE_NAME_MAX} characters or fewer.` });
      }
      if (field.type === "TEXT" && String(value).length > 500) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must be 500 characters or fewer.` });
      if (field.type === "LONG_TEXT" && String(value).length > 5000) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must be 5,000 characters or fewer.` });
      const typedProblem = typedAnswerProblem(field, value, options.previousResponses?.[field.key]);
      if (typedProblem) issues.push({ fieldId: field.id, key: field.key, message: labelledFieldMessage(fieldDisplayLabel(field), typedProblem) });
      if (field.type === "CHECKBOX" && typeof value !== "boolean") issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must be checked or unchecked.` });
      // An acknowledgment is only ever given (`true`); `hasValue` already treats an unticked box as no answer (#150).
      if (field.type === "ACKNOWLEDGMENT" && value !== true) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must be acknowledged.` });
      if (field.type === "MEMBER_LIST") {
        for (const message of memberListProblems(field, value)) issues.push({ fieldId: field.id, key: field.key, message });
        continue;
      }
      if (field.type === "ADDRESS") {
        for (const message of validateAddressValue(fieldDisplayLabel(field), value)) {
          issues.push({ fieldId: field.id, key: field.key, message });
        }
      }
      if ((field.type === "SELECT" || field.type === "RADIO") && !field.options.includes(value as string)) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} must use one of its configured choices.` });
      if (field.type === "MULTISELECT" || field.type === "RANKED_CHOICE") {
        const selections = Array.isArray(value) ? value.map(String) : [];
        const maximum = field.maxSelections ?? (field.type === "RANKED_CHOICE" ? 2 : field.options.length);
        // Someone excused by "optional when" may give just one choice.
        const minimum = !requiredHere && field.required
          ? 1
          : field.minSelections ?? (field.required ? (field.type === "RANKED_CHOICE" ? Math.min(2, maximum) : 1) : 0);
        const notAttending = selections.includes(SEMINAR_NOT_ATTENDING);
        if (notAttending && isSeminarPreferenceField(field)) {
          // "Not attending" stands alone: it satisfies the required count and cannot be mixed with seminar picks (#893).
          if (!isNotAttendingAnswer(value)) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)}: choose "${SEMINAR_NOT_ATTENDING_LABEL}" or pick seminars, not both.` });
          continue;
        }
        if (!Array.isArray(value) || selections.some((selection) => !field.options.includes(selection))) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} contains an invalid choice.` });
        else if (new Set(selections).size !== selections.length) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} cannot contain duplicate choices.` });
        else if (selections.length < minimum) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} requires ${minimum} choices.` });
        else if (selections.length > maximum) issues.push({ fieldId: field.id, key: field.key, message: `${fieldDisplayLabel(field)} allows up to ${maximum} choices.` });
      }
      if (
        !options.ignoreAvailability
        && isChoiceFieldType(field.type)
        && getAvailabilityMode(field) === "CAPACITY"
      ) {
        const selections = Array.isArray(value) ? value.map(String) : [String(value)];
        for (const selection of selections) {
          const limit = field.choiceLimits?.[selection];
          const current = usage[field.key]?.[selection]?.total ?? 0;
          if (limit && current >= limit) issues.push({ fieldId: field.id, key: field.key, message: `${selection} has reached its limit of ${limit}.` });
        }
      }
    }
  }
  const atLeastOne = definition.requireAtLeastOne;
  if (atLeastOne) {
    const referenced = definition.sections.flatMap((section) => section.fields).filter((field) => atLeastOne.fieldKeys.includes(field.key));
    const inScope = referenced.filter((field) => (!scope || field.scope === scope) && !ignoredFieldKeys.has(field.key));
    const answered = inScope.some((field) => (field.type === "NUMBER" ? Number(responses[field.key]) > 0 : hasValue(responses[field.key])));
    if (inScope.length > 0 && inScope.length === referenced.length && !answered) {
      issues.push({ fieldId: inScope[0]!.id, key: inScope[0]!.key, message: atLeastOne.message });
    }
  }
  return { isValid: issues.length === 0, issues };
}

export const createFormSchema = z.object({
  templateKey: z.string().trim().min(1).max(80),
  /** The immutable template version staff chose (#1065); the request is refused when the template has moved on. Omitted by older callers. */
  templateVersionId: z.string().trim().min(1).max(100).optional(),
});
export const updateFormSlugSchema = z.object({
  slug: z.string()
    .trim()
    .toLowerCase()
    .min(1, "Enter a short web address.")
    .max(60)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers, and single hyphens only."),
});
export const updateFormSchema = z.object({
  definition: registrationFormDefinitionSchema,
  expectedUpdatedAt: z.iso.datetime(),
});
export const testSubmissionSchema = z.object({
  versionId: z.string().trim().min(1),
  responses: z.record(z.string(), z.unknown()),
  attendees: z.array(z.object({
    clientId: z.string().trim().min(1).max(80),
    responses: z.record(z.string(), z.unknown()),
  }).strict()).max(50).optional(),
});
