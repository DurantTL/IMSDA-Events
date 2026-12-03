import { z } from "zod";
import { isEmail } from "@/lib/field-validation";
import { clubQuestionRefusalKind, outingRecipientEmail } from "@/modules/club-forms/outing-domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { registrationFormDefinitionSchema, type RegistrationFormDefinition, type RegistrationFormField } from "@/modules/forms/definition";

/**
 * Club-made forms (#2098): a form a club's director builds, sends to chosen families by private link and reads the
 * answers of. This file is the pure part: the shapes, the refusal rules for questions, how questions become a fill-in
 * definition, and how answers are counted. See README.md for who may read what.
 */

export const MADE_FORM_QUESTION_TYPES = ["SHORT_TEXT", "PARAGRAPH", "YES_NO", "PICK_ONE", "PICK_SEVERAL", "NUMBER", "DATE"] as const;
export type MadeFormQuestionType = (typeof MADE_FORM_QUESTION_TYPES)[number];

export const madeFormQuestionTypeLabel: Record<MadeFormQuestionType, string> = {
  SHORT_TEXT: "Short answer",
  PARAGRAPH: "Paragraph",
  YES_NO: "Yes or no",
  PICK_ONE: "Pick one",
  PICK_SEVERAL: "Pick several",
  NUMBER: "Number",
  DATE: "Date of the event",
};

export const MADE_FORM_MAX_QUESTIONS = 20;
export const MADE_FORM_MIN_CHOICES = 2;
export const MADE_FORM_MAX_CHOICES = 12;
export const MADE_FORM_MAX_SEND = 100;
export const MADE_FORM_SECTION_ID = "sec_club_made";
export const MADE_FORM_CONFIRMATION = "Thank you. Your answers have been sent to the club.";

const CHOICE_TYPES: ReadonlySet<string> = new Set(["PICK_ONE", "PICK_SEVERAL"]);
export const isMadeFormChoiceType = (type: string) => CHOICE_TYPES.has(type);
const COUNTED_TYPES: ReadonlySet<string> = new Set(["YES_NO", "PICK_ONE", "PICK_SEVERAL"]);

export const madeFormQuestionSchema = z.object({
  label: z.string().trim().min(2, "Enter the question.").max(120, "A question can be 120 characters or fewer."),
  type: z.enum(MADE_FORM_QUESTION_TYPES),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1, "A choice can't be empty.").max(60, "A choice can be 60 characters or fewer."))
    .max(MADE_FORM_MAX_CHOICES, `Offer ${MADE_FORM_MAX_CHOICES} choices or fewer.`).default([]),
}).strict();

export type MadeFormQuestion = z.infer<typeof madeFormQuestionSchema>;

export const madeFormInputSchema = z.object({
  name: z.string().trim().min(3, "Enter a name for the form (at least 3 characters).").max(80, "The name can be 80 characters or fewer."),
  note: z.string().trim().max(500, "The note can be 500 characters or fewer.").default(""),
  questions: z.array(madeFormQuestionSchema)
    .min(1, "Add at least one question.")
    .max(MADE_FORM_MAX_QUESTIONS, `Ask ${MADE_FORM_MAX_QUESTIONS} questions or fewer.`),
}).strict();

export type MadeFormInput = z.infer<typeof madeFormInputSchema>;

/** Insurance, social security and ID-number wording, on top of the shared birth-date and medical checks. */
const IDENTIFIER_PATTERN =
  /\b(?:insurance|insured|ssn|social\s+security|last\s*(?:4|four)\s+of\s+(?:the\s+)?social|passport|driver'?s?\s+licen[sc]e|(?:policy|(?:insurance|health[- ]?plan|medical)\s+group)\s*(?:number|no|num|#|id)|^\s*group\s*(?:number|no|num|#|id)|(?:id|identification|tax|member|account|card|routing)\s*(?:number|no|num|#)|(?:state|student|member|card|government|photo)\s*id|(?:credit|debit)\s+card)(?![a-z])/i;

/** More health wording than the shared check knows: doctors, shots and diets. */
const EXTRA_HEALTH_PATTERN = /\b(?:pediatric\w*|paediatric\w*|(?:covid|flu|tetanus|booster|measles|vaccine)\s+shots?|shots?\s+(?:record|history|up\s+to\s+date)|vaccin\w*|immuni[sz]\w*|booster\w*|gluten\w*|lactose|vegan|vegetarian|kosher|halal)\b/i;

/** Why a question can't be asked, or null. The wording and every choice count; the type does not matter. */
export function madeFormQuestionProblem(question: Pick<MadeFormQuestion, "label" | "options">, key = "made_form_question"): string | null {
  const texts = [question.label, ...question.options];
  const kind = clubQuestionRefusalKind(texts, key);
  if (kind === "BIRTH") return "can't ask for a birth date or age. The roster already has it.";
  if (kind === "MEDICAL") return "can't ask for medical, health, allergy, medicine or dietary details. Keep those on the conference's health forms.";
  if (texts.some((text) => EXTRA_HEALTH_PATTERN.test(text))) return "can't ask for medical, health, allergy, medicine or dietary details. Keep those on the conference's health forms.";
  if (texts.some((text) => IDENTIFIER_PATTERN.test(text))) return "can't ask for insurance, social security, ID or card numbers.";
  return null;
}

type Issue = { key: string; message: string };

/**
 * Parses and checks a form: the shape, then each question's choices and wording. Throws VALIDATION_FAILED, naming a
 * question by number (`question:N`) and never echoing more than that number. Used on save and again on send.
 */
export function parseMadeFormInput(raw: unknown): MadeFormInput {
  const parsed = madeFormInputSchema.safeParse(raw);
  if (!parsed.success) {
    const issues: Issue[] = parsed.error.issues.slice(0, 12).map((issue) => {
      const number = issue.path[0] === "questions" && typeof issue.path[1] === "number" ? issue.path[1] + 1 : null;
      return { key: number ? `question:${number}` : String(issue.path[0] ?? "form"), message: `${number ? `Question ${number}: ` : ""}${issue.message}` };
    });
    throw new ClubFormError("VALIDATION_FAILED", issues[0]?.message ?? "Check the form and try again.", issues);
  }
  const input = parsed.data;
  const issues: Issue[] = [];
  const nameProblem = madeFormQuestionProblem({ label: input.name, options: [] });
  if (nameProblem) issues.push({ key: "name", message: `The form's name ${nameProblem}` });
  input.questions.forEach((question, index) => {
    const number = index + 1;
    if (isMadeFormChoiceType(question.type)) {
      const unique = new Set(question.options.map((option) => option.toLowerCase()));
      if (question.options.length < MADE_FORM_MIN_CHOICES) issues.push({ key: `question:${number}`, message: `Question ${number}: offer at least ${MADE_FORM_MIN_CHOICES} choices.` });
      else if (unique.size !== question.options.length) issues.push({ key: `question:${number}`, message: `Question ${number}: each choice must be different.` });
    }
    const problem = madeFormQuestionProblem(question, `q_${number}`);
    if (problem) issues.push({ key: `question:${number}`, message: `Question ${number} ${problem}` });
  });
  if (issues.length > 0) throw new ClubFormError("VALIDATION_FAILED", issues[0].message, issues);
  // Only a "pick" question keeps its choices.
  return { ...input, questions: input.questions.map((question) => ({ ...question, options: isMadeFormChoiceType(question.type) ? question.options : [] })) };
}

/** Reads a stored form's JSON back; one that no longer parses reads as not usable. */
export function readStoredMadeForm(row: { name: string; note: string; questions: unknown }): MadeFormInput | null {
  const parsed = madeFormInputSchema.safeParse({ name: row.name, note: row.note, questions: row.questions });
  return parsed.success ? parsed.data : null;
}

export const madeFormQuestionKey = (index: number) => `q_${index + 1}`;

function fieldFor(question: MadeFormQuestion, index: number): RegistrationFormField {
  const key = madeFormQuestionKey(index);
  const type: RegistrationFormField["type"] = {
    SHORT_TEXT: "TEXT", PARAGRAPH: "LONG_TEXT", YES_NO: "RADIO", PICK_ONE: "RADIO", PICK_SEVERAL: "MULTISELECT", NUMBER: "NUMBER", DATE: "DATE",
  }[question.type] as RegistrationFormField["type"];
  return {
    id: `f_${key}`,
    key,
    label: question.label,
    helpText: "",
    type,
    scope: "REGISTRATION",
    required: question.required,
    options: question.type === "YES_NO" ? ["Yes", "No"] : isMadeFormChoiceType(question.type) ? [...question.options] : [],
  } as RegistrationFormField;
}

/** The questions as a one-section fill-in definition, so the parent page reuses the club form renderer and checks. */
export function madeFormDefinition(form: Pick<MadeFormInput, "name" | "questions">): RegistrationFormDefinition {
  return registrationFormDefinitionSchema.parse({
    title: form.name,
    description: "",
    confirmationMessage: MADE_FORM_CONFIRMATION,
    sections: [{ id: MADE_FORM_SECTION_ID, title: "Questions", description: "", fields: form.questions.map(fieldFor) }],
  });
}

// ---------------------------------------------------------------------------
// Link and reply state

export type MadeFormLinkState = "ANSWERED" | "WAITING" | "EXPIRED";

/** One tracking row's word: answered, waiting, or link expired (a withdrawn or undelivered link counts as expired). */
export function madeFormLinkState(link: { status: "OPEN" | "USED" | "REVOKED"; expiresAt: Date }, now: Date): MadeFormLinkState {
  if (link.status === "USED") return "ANSWERED";
  if (link.status === "REVOKED" || link.expiresAt <= now) return "EXPIRED";
  return "WAITING";
}

export const madeFormLinkStateLabel: Record<MadeFormLinkState, string> = { ANSWERED: "Answered", WAITING: "Waiting", EXPIRED: "Link expired" };

export type MadeFormSendOutcome = "SENT" | "ALREADY_ANSWERED" | "ALREADY_SENT" | "NO_PARENT_EMAIL" | "NO_EMAIL" | "NOT_ELIGIBLE" | "RATE_LIMITED" | "CLUB_LIMIT" | "NOT_FOUND" | "FAILED";

export const madeFormSendOutcomeText: Record<MadeFormSendOutcome, string> = {
  SENT: "Sent",
  ALREADY_ANSWERED: "Already answered",
  ALREADY_SENT: "Already sent: use Resend to send again",
  NO_PARENT_EMAIL: "No parent or emergency contact email on the roster",
  NO_EMAIL: "No email on file",
  NOT_ELIGIBLE: "Not on the roster as a person",
  RATE_LIMITED: "This parent's address has been sent this form 3 times in the last hour, or 12 club emails in all: try again later",
  CLUB_LIMIT: "Your club's daily limit of emails is used up: try again tomorrow",
  NOT_FOUND: "Not on the roster",
  FAILED: "Could not be sent",
};

export const MADE_FORM_CHILD_TYPES: ReadonlySet<string> = new Set(["YOUTH", "UNDERAGE"]);

/**
 * Who a form goes to. A youth or underage member: the first parent or guardian with a valid email, else the first emergency
 * contact with one. Any other member (staff, volunteer): their own email, the roster contact email first and then the email
 * on their person record, the same two places club messages read (#1691). Null when there is none.
 */
export function madeFormRecipientEmail(member: {
  attendeeType: string;
  parents: ReadonlyArray<{ email: string }>;
  guardians: ReadonlyArray<{ email: string }>;
  contact?: { email: string | null } | null;
  person?: { normalizedEmail: string | null } | null;
}): string | null {
  if (MADE_FORM_CHILD_TYPES.has(member.attendeeType)) return outingRecipientEmail(member.parents, member.guardians);
  const own = (value: string | null | undefined) => {
    const email = (value ?? "").trim().toLowerCase();
    return email && isEmail(email) ? email : null;
  };
  return own(member.contact?.email) ?? own(member.person?.normalizedEmail);
}

// ---------------------------------------------------------------------------
// Totals

export type MadeFormTotal = { key: string; label: string; type: MadeFormQuestionType; answered: number; counts: Array<{ option: string; count: number }> };

/** Per yes/no and choice question, how many replies picked each option. Other question types have no total. */
export function madeFormTotals(questions: readonly MadeFormQuestion[], replies: ReadonlyArray<Record<string, unknown>>): MadeFormTotal[] {
  return questions.flatMap((question, index) => {
    if (!COUNTED_TYPES.has(question.type)) return [];
    const key = madeFormQuestionKey(index);
    const options = question.type === "YES_NO" ? ["Yes", "No"] : question.options;
    const tally = new Map(options.map((option) => [option, 0]));
    let answered = 0;
    for (const reply of replies) {
      const value = reply[key];
      const picked = (Array.isArray(value) ? value : typeof value === "string" ? [value] : []).filter((item): item is string => typeof item === "string" && tally.has(item));
      if (picked.length === 0) continue;
      answered += 1;
      for (const item of new Set(picked)) tally.set(item, (tally.get(item) ?? 0) + 1);
    }
    return [{ key, label: question.label, type: question.type, answered, counts: options.map((option) => ({ option, count: tally.get(option) ?? 0 })) }];
  });
}

/** One reply's answers as label and text pairs, in question order; an unanswered question reads "No answer". */
export function madeFormAnswerRows(questions: readonly MadeFormQuestion[], answers: Record<string, unknown>) {
  return questions.map((question, index) => {
    const value = answers[madeFormQuestionKey(index)];
    const text = Array.isArray(value) ? value.filter((item) => typeof item === "string").join(", ") : typeof value === "string" || typeof value === "number" ? String(value) : "";
    return { label: question.label, value: text || "No answer" };
  });
}
