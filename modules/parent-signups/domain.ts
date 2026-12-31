import { z } from "zod";
import { EMAIL_FIELD_MESSAGE, problemMessage, validatePhone } from "@/lib/field-validation";
import { attendeeNameKeys, attendeeAgeKey, birthDateFields, looksLikeMedicalFreeText } from "@/modules/club-registrations/domain";
import { ALTERNATE_FIELD_KEY, ROLE_FIELD_KEY } from "@/modules/club-teams/rules";
import { visibilityConditions } from "@/modules/forms/visibility-rule";
import type { RegistrationFormDefinition, RegistrationFormField } from "@/modules/forms/definition";
import { honeypotFieldSchema } from "@/modules/security/honeypot";

/**
 * Parent sign-up for a club on an event (#485): the rules shared by the public pages, the director's queue and the
 * conference override. Pure, so the browser and the server agree.
 */

/** Unambiguous letters and digits: no 0/O, 1/I/L. */
export const KEY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const KEY_LENGTH = 8;

/** How long a director's or the conference's decision holds a sign-up while it is applied. */
export const DECISION_CLAIM_MILLISECONDS = 5 * 60_000;

export function normalizeRegistrationKey(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatRegistrationKey(value: string) {
  return `${value.slice(0, 4)}-${value.slice(4)}`;
}

/** Answers that only identify or place the person: the roster, or the director, owns them. */
const OWNED_KEYS = ["first_name", "last_name", "full_name", "name", "attendee_name", "guest_name", "attendee_type", "gender", ROLE_FIELD_KEY, ALTERNATE_FIELD_KEY];
const NOT_ANSWERABLE_TYPES = new Set(["ACKNOWLEDGMENT", "SIGNATURE", "CALCULATED", "MEMBER_LIST", "INFORMATION", "FILE"]);

/**
 * The event form's per-attendee questions a parent may answer: not identity, age, birth date, role or gender (the
 * roster owns those), not acknowledgments or signatures, not medical free text. A rule that depends on a question the
 * parent is not asked is dropped and the question made optional, so a required one can never block the parent.
 */
export function parentFormDefinition(definition: RegistrationFormDefinition): RegistrationFormDefinition {
  const names = attendeeNameKeys(definition);
  const owned = new Set<string>([
    ...OWNED_KEYS,
    ...(names?.kind === "split" ? [names.first, names.last] : names ? [names.key] : []),
    ...(attendeeAgeKey(definition) ? [attendeeAgeKey(definition)!] : []),
    ...birthDateFields(definition).map((field) => field.key),
  ]);
  const answerable = (field: RegistrationFormField) => (
    field.scope === "ATTENDEE"
    && !owned.has(field.key)
    && !NOT_ANSWERABLE_TYPES.has(field.type)
    && !looksLikeMedicalFreeText(field)
    && !(field.optionSource && field.options.length === 0)
  );
  const kept = new Set(definition.sections.flatMap((section) => section.fields).filter(answerable).map((field) => field.key));
  const sections = definition.sections
    .map((section) => ({
      ...section,
      fields: section.fields.filter(answerable).map((field) => {
        if (visibilityConditions(field).every((condition) => kept.has(condition.fieldKey))) {
          return field.optionalWhen && !kept.has(field.optionalWhen.fieldKey) ? { ...field, optionalWhen: undefined } : field;
        }
        return { ...field, conditional: undefined, conditionalGroup: undefined, optionalWhen: undefined, required: false };
      }),
    }))
    .filter((section) => section.fields.length > 0);
  return { ...definition, sections };
}

export function parentFields(definition: RegistrationFormDefinition) {
  return parentFormDefinition(definition).sections.flatMap((section) => section.fields);
}

/** What a class asks of a child, in words, or "" when it asks nothing. */
export function classRuleText(rule: { minimumAge: number | null; levelLabel: string | null; prerequisites: readonly string[] }) {
  return [
    rule.minimumAge === null ? "" : `ages ${rule.minimumAge} and up`,
    rule.levelLabel ? `class level ${rule.levelLabel} or higher` : "",
    rule.prerequisites.length > 0 ? `${rule.prerequisites.join(", ")} completed first` : "",
  ].filter(Boolean).join("; ");
}

/**
 * Contact answers (phone, email, address) that cost nothing. A change to one applies without the director approving it
 * again; a change to anything else goes back to the director.
 */
export function isContactField(field: Pick<RegistrationFormField, "type" | "priceCents" | "choicePricesCents" | "attendeeTypePricesCents">) {
  return ["PHONE", "EMAIL", "ADDRESS"].includes(field.type)
    && !field.priceCents && !field.choicePricesCents && !field.attendeeTypePricesCents;
}

/** An answer compared as a form stores it: nothing, an empty answer and an unticked box are the same. */
export function comparableAnswer(value: unknown) {
  if (value === undefined || value === null || value === "" || value === false) return "";
  if (Array.isArray(value)) return value.length === 0 ? "" : JSON.stringify(value);
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function sameChoices(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
}

/** A blank answer never replaces what is on file (#485): empty, unticked and missing answers are left out. */
export function withoutBlanks(answers: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(answers).filter(([, value]) => comparableAnswer(value) !== ""));
}

/** The session a class takes up: an all-sessions class takes up every one. */
export function classSessionKey(offering: { id: string; span: string; sessionId: string | null }) {
  return offering.span === "ALL_SESSIONS" ? "ALL" : offering.sessionId ?? offering.id;
}

/**
 * The classes a person should have after a parent's choices: a session the parent left blank keeps what is there, unless
 * that class came from this same sign-up (`applied`), so the parent can take back their own choice.
 */
export function mergeClassChoices(chosen: readonly string[], current: readonly string[], applied: readonly string[], sessionKeyOf: (id: string) => string) {
  const taken = new Set(chosen.map(sessionKeyOf));
  const kept = current.filter((id) => !chosen.includes(id) && !applied.includes(id)
    && !taken.has("ALL") && !taken.has(sessionKeyOf(id)) && !(sessionKeyOf(id) === "ALL" && taken.size > 0));
  return [...chosen, ...kept];
}

/** The shared status words (rule B12), with the shared chip's colour. */
export const signupStatusLabels = { PENDING: "Pending approval", APPROVED: "Confirmed", DECLINED: "Cancelled" } as const;
export const signupStatusTones = { PENDING: "gold", APPROVED: "green", DECLINED: "neutral" } as const;

export type SubmissionKind = "NEW" | "UPDATE" | "VERIFICATION";
export type SubmissionDifference = { label: string; current: string; proposed: string };

export const submissionKindLabels: Record<SubmissionKind, string> = {
  NEW: "New person",
  UPDATE: "Update",
  VERIFICATION: "Verification only",
};

export type DiffInput = {
  /** The roster person this is about, or null when nobody on the roster matches. */
  member: { firstName: string; lastName: string; birthDate: string | null; gender: string | null } | null;
  proposed: { firstName: string; lastName: string; birthDate: string; gender: string; answers: Record<string, unknown>; classOfferingIds: string[] };
  /** What the club's registration (or draft) already holds for this person, or null when they aren't on it. */
  registered: { answers: Record<string, unknown>; classOfferingIds: string[] } | null;
  fields: ReadonlyArray<Pick<RegistrationFormField, "key" | "label">>;
  classNames: ReadonlyMap<string, string>;
};

const shown = (value: unknown) => {
  const text = comparableAnswer(value);
  if (!text) return "Not answered";
  if (value === true) return "Yes";
  if (Array.isArray(value)) return value.map(String).join(", ");
  return typeof value === "object" ? Object.values(value as Record<string, unknown>).filter(Boolean).join(", ") : String(value);
};

const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

export function classifySubmission(input: DiffInput): { kind: SubmissionKind; differences: SubmissionDifference[] } {
  const { member, proposed, registered } = input;
  if (!member) return { kind: "NEW", differences: [] };
  const differences: SubmissionDifference[] = [];
  const compare = (label: string, current: string, next: string) => {
    differences.push({ label, current: current || "Not on file", proposed: next });
  };
  if (!sameName(member.firstName, proposed.firstName)) compare("First name", member.firstName, proposed.firstName);
  if (!sameName(member.lastName, proposed.lastName)) compare("Last name", member.lastName, proposed.lastName);
  if (member.birthDate !== proposed.birthDate) compare("Birth date", member.birthDate ?? "", proposed.birthDate);
  if ((member.gender ?? "") !== proposed.gender) compare("Gender", member.gender ?? "", proposed.gender);
  if (registered) {
    for (const field of input.fields) {
      if (comparableAnswer(proposed.answers[field.key]) === "") continue;
      if (comparableAnswer(registered.answers[field.key]) === comparableAnswer(proposed.answers[field.key])) continue;
      differences.push({ label: field.label, current: shown(registered.answers[field.key]), proposed: shown(proposed.answers[field.key]) });
    }
    if (!sameChoices(proposed.classOfferingIds, registered.classOfferingIds)) {
      const names = (ids: string[]) => ids.map((id) => input.classNames.get(id) ?? "A class").join(", ") || "None";
      differences.push({ label: "Classes", current: names(registered.classOfferingIds), proposed: names(proposed.classOfferingIds) });
    }
  }
  return { kind: differences.length > 0 ? "UPDATE" : "VERIFICATION", differences };
}

const nameSchema = (label: string) => z.string().trim().min(1, `Enter the child's ${label}.`).max(80);

export const parentContactSchema = z.object({
  parentName: z.string().trim().min(1, "Enter your name.").max(160),
  parentEmail: z.string().trim().toLowerCase().email(EMAIL_FIELD_MESSAGE).max(254),
  parentPhone: z.string().trim().min(1, "Enter your phone number.").max(40).transform((value, context) => {
    const checked = validatePhone(value);
    if (checked.ok) return checked.value;
    context.addIssue({ code: "custom", message: problemMessage("Your phone", checked.problem) });
    return z.NEVER;
  }),
});

export const RELATIONSHIPS = ["Mother", "Father", "Grandparent", "Legal guardian", "Other guardian"] as const;

const invitationShape = {
  /** Asked only when the roster has no birth date. */
  birthDate: z.string().trim().max(10).default(""),
  answers: z.record(z.string().max(60), z.unknown()).default({}),
  classOfferingIds: z.array(z.string().min(1).max(64)).max(6).default([]),
  relationship: z.enum(RELATIONSHIPS, "Choose your relationship to the child."),
  guardian: z.literal(true, "Tick that you are the child's parent or guardian."),
  ...parentContactSchema.shape,
};

/** Not strict: any child, event or club identifier a caller adds is dropped, because the link alone says who. */
export const invitationSubmissionSchema = z.object({ ...invitationShape, website: honeypotFieldSchema });

export const invitationEditSchema = z.object({ revision: z.number().int().min(1), ...invitationShape });

export const invitationCreateSchema = z.object({ rosterMemberId: z.string().min(1).max(64) }).strict();

const childShape = {
  childFirstName: nameSchema("first name"),
  childLastName: nameSchema("last name"),
  birthDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the birth date."),
  gender: z.enum(["FEMALE", "MALE"], "Choose Male or Female."),
  answers: z.record(z.string().max(60), z.unknown()).default({}),
  classOfferingIds: z.array(z.string().min(1).max(64)).max(6).default([]),
};

export const parentSubmissionSchema = z.object({
  registrationKey: z.string().trim().min(1, "Enter the registration key.").max(20),
  ...childShape,
  ...parentContactSchema.shape,
  website: honeypotFieldSchema,
}).strict();

export const parentEditSchema = z.object({
  revision: z.number().int().min(1),
  ...childShape,
  ...parentContactSchema.shape,
}).strict();

export type ParentSubmissionInput = z.input<typeof parentSubmissionSchema>;
export type ParentEditInput = z.input<typeof parentEditSchema>;

export const directorDecisionSchema = z.object({
  decision: z.enum(["APPROVE", "DECLINE"]),
  /** The version of the submission the director looked at. */
  revision: z.number().int().min(1),
  reason: z.string().trim().max(300).default(""),
  /** Treat this as an existing roster person with the same name (a different birth date). */
  linkMemberId: z.string().min(1).max(64).optional(),
  /** On an event where a club enters several teams: the team's key, or the draft being built. */
  teamKey: z.string().max(200).optional(),
  draftKey: z.string().max(64).optional(),
  /** Classes whose level or prerequisites the director confirms the child meets. */
  confirmClassIds: z.array(z.string().min(1).max(64)).max(6).optional(),
  /** Approve the sign-up but leave these classes out. */
  skipClassIds: z.array(z.string().min(1).max(64)).max(6).optional(),
}).strict();

/** What "approve without that class" sends: everything left out so far plus what is still wrong, less what was ticked. */
export function classesToSkip(skipped: readonly string[], problems: ReadonlyArray<{ id: string; confirmable: boolean }>, confirmed: readonly string[]) {
  const unsettled = problems.filter((problem) => !(problem.confirmable && confirmed.includes(problem.id))).map((problem) => problem.id);
  const ticked = new Set(problems.filter((problem) => problem.confirmable && confirmed.includes(problem.id)).map((problem) => problem.id));
  return [...new Set([...skipped, ...unsettled])].filter((id) => !ticked.has(id));
}

export const staffOverrideSchema = directorDecisionSchema.extend({
  reason: z.string().trim().min(1, "Give a reason for the override.").max(500),
  /** The page said the reason is emailed to the parent on a decline. A page opened before it did never sends this. */
  emailReason: z.boolean().optional(),
}).strict();

export const intakeActionSchema = z.object({ action: z.enum(["ENABLE", "DISABLE", "NEW_LINK"]) }).strict();
