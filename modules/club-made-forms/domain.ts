import { z } from "zod";
import { isEmail } from "@/lib/field-validation";
import { clubQuestionRefusalKind, outingRecipientEmail } from "@/modules/club-forms/outing-domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { formatCents } from "@/modules/payments/format-cents";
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

// ---------------------------------------------------------------------------
// Fee (#2100)

/** The smallest price and the largest total a form may charge: the same limits as any club charge (#2094). */
export const MADE_FORM_FEE_MIN_CENTS = 100;
export const MADE_FORM_FEE_MAX_CENTS = 500_000;
/** One price per choice at most: 20 questions of 12 choices would never be priced by hand. */
export const MADE_FORM_MAX_PRICED_CHOICES = 60;

/**
 * A form's optional fee: one fixed amount, and or an amount for each priced choice (for example camp-out $25, shirt $12).
 * `question` is the question's number (1 first) and `option` the choice's exact text. `payerPaysCardFee` is the club's card-fee
 * choice for this form: the family pays the card fee on top (the default) or the club does.
 */
export const madeFormFeeSchema = z.object({
  fixedCents: z.number({ error: "Enter an amount like 15.00." }).int("Enter an amount like 15.00.").min(0).max(MADE_FORM_FEE_MAX_CENTS, "That amount is too large. Check the decimal point.").default(0),
  choices: z.array(z.object({
    question: z.number().int().min(1).max(MADE_FORM_MAX_QUESTIONS),
    option: z.string().trim().min(1).max(60),
    cents: z.number({ error: "Enter an amount like 12.00." }).int("Enter an amount like 12.00.").min(MADE_FORM_FEE_MIN_CENTS, "A price must be at least $1.00.").max(MADE_FORM_FEE_MAX_CENTS, "That amount is too large. Check the decimal point."),
  }).strict()).max(MADE_FORM_MAX_PRICED_CHOICES).default([]),
  payerPaysCardFee: z.boolean().default(true),
}).strict();

export type MadeFormFee = z.infer<typeof madeFormFeeSchema>;

export const madeFormInputSchema = z.object({
  name: z.string().trim().min(3, "Enter a name for the form (at least 3 characters).").max(80, "The name can be 80 characters or fewer."),
  note: z.string().trim().max(500, "The note can be 500 characters or fewer.").default(""),
  questions: z.array(madeFormQuestionSchema)
    .min(1, "Add at least one question.")
    .max(MADE_FORM_MAX_QUESTIONS, `Ask ${MADE_FORM_MAX_QUESTIONS} questions or fewer.`),
  /** Null (the default) is a form with no fee: it behaves exactly as it did before fees (#2100). */
  fee: madeFormFeeSchema.nullable().default(null),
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
  const questions = input.questions.map((question) => ({ ...question, options: isMadeFormChoiceType(question.type) ? question.options : [] }));
  const fee = input.fee ? checkMadeFormFee(input.fee, questions, issues) : null;
  if (issues.length > 0) throw new ClubFormError("VALIDATION_FAILED", issues[0].message, issues);
  // Only a "pick" question keeps its choices.
  return { ...input, questions, fee };
}

/**
 * A fee's own checks, against the questions it prices: each priced choice must be a real choice of a pick question, once, and
 * the dearest possible total must stay within a club charge's limit. A fee with no amount at all is no fee (null).
 */
function checkMadeFormFee(fee: MadeFormFee, questions: readonly MadeFormQuestion[], issues: Issue[]): MadeFormFee | null {
  const seen = new Set<string>();
  const priceOf = new Map<number, number[]>();
  for (const choice of fee.choices) {
    const question = questions[choice.question - 1];
    if (!question || !isMadeFormChoiceType(question.type)) {
      issues.push({ key: "fee", message: `A price is set for a choice on question ${choice.question}, which is not a pick question.` });
      continue;
    }
    if (!question.options.includes(choice.option)) {
      issues.push({ key: "fee", message: `A price is set for a choice that question ${choice.question} does not offer.` });
      continue;
    }
    const id = `${choice.question}\u0000${choice.option}`;
    if (seen.has(id)) {
      issues.push({ key: "fee", message: `Question ${choice.question} prices the same choice twice.` });
      continue;
    }
    seen.add(id);
    priceOf.set(choice.question, [...(priceOf.get(choice.question) ?? []), choice.cents]);
  }
  if (fee.fixedCents > 0 && fee.fixedCents < MADE_FORM_FEE_MIN_CENTS) issues.push({ key: "fee", message: "The fixed amount must be at least $1.00." });
  let dearest = fee.fixedCents;
  for (const [number, prices] of priceOf) dearest += questions[number - 1]?.type === "PICK_SEVERAL" ? prices.reduce((sum, cents) => sum + cents, 0) : Math.max(...prices);
  if (dearest > MADE_FORM_FEE_MAX_CENTS) issues.push({ key: "fee", message: `The most a family could owe is ${formatCents(dearest)}. A form can charge at most ${formatCents(MADE_FORM_FEE_MAX_CENTS)}.` });
  return fee.fixedCents === 0 && fee.choices.length === 0 ? null : fee;
}

/** Reads a stored form's JSON back; one that no longer parses reads as not usable. */
export function readStoredMadeForm(row: { name: string; note: string; questions: unknown; fee?: unknown }): MadeFormInput | null {
  const parsed = madeFormInputSchema.safeParse({ name: row.name, note: row.note, questions: row.questions, fee: row.fee ?? null });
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
  RATE_LIMITED: "This address has been sent this form 3 times in the last hour, or 12 club emails in all: try again later",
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

// ---------------------------------------------------------------------------
// Fee amounts (#2100)

/** The answers a choice question was given, as a list of the choices picked. */
function pickedChoices(value: unknown): string[] {
  return (Array.isArray(value) ? value : typeof value === "string" ? [value] : []).filter((item): item is string => typeof item === "string");
}

/**
 * What a family owes for these answers, in cents: the fixed amount plus the price of each priced choice they picked. The ONE
 * place the amount is worked out. The server calls it on the answers it stored after its own clean-up; the fill-in page calls
 * it only to show a running total, and the browser's number is never sent or trusted.
 */
export function madeFormFeeCents(fee: MadeFormFee | null, questions: readonly MadeFormQuestion[], answers: Record<string, unknown>): number {
  if (!fee) return 0;
  let total = fee.fixedCents;
  fee.choices.forEach((choice) => {
    const question = questions[choice.question - 1];
    if (!question || !isMadeFormChoiceType(question.type) || !question.options.includes(choice.option)) return;
    const picked = pickedChoices(answers[madeFormQuestionKey(choice.question - 1)]);
    // A pick-one answer is one choice; a repeated choice in a pick-several answer is counted once.
    if (new Set(picked).has(choice.option) && (question.type === "PICK_SEVERAL" || picked.length === 1)) total += choice.cents;
  });
  return total;
}

/** The fee as lines for a person to read: the fixed amount, then each priced choice with its question. Empty without a fee. */
export function madeFormFeeLines(fee: MadeFormFee | null, questions: readonly MadeFormQuestion[]): Array<{ label: string; cents: number }> {
  if (!fee) return [];
  return [
    ...(fee.fixedCents > 0 ? [{ label: "Fee for this form", cents: fee.fixedCents }] : []),
    ...fee.choices.flatMap((choice) => {
      const question = questions[choice.question - 1];
      return question ? [{ label: `${question.label}: ${choice.option}`, cents: choice.cents }] : [];
    }),
  ];
}

/** One short line for the director's page: "No fee", "$15.00", "$15.00 plus prices on some choices" or "Prices on 2 choices". */
export function madeFormFeeSummary(fee: MadeFormFee | null): string {
  if (!fee) return "No fee";
  const count = fee.choices.length;
  if (count === 0) return formatCents(fee.fixedCents);
  return fee.fixedCents > 0 ? `${formatCents(fee.fixedCents)} plus prices on some choices` : `Prices on ${count} ${count === 1 ? "choice" : "choices"}`;
}

// ---------------------------------------------------------------------------
// How a reply was paid (#2100)

export type MadeFormPayment = "CARD" | "CARD_PARTLY_REFUNDED" | "CARD_REFUNDED" | "HAND" | "UNPAID" | "CARD_PENDING";

export const madeFormPaymentLabel: Record<MadeFormPayment, string> = {
  CARD: "Paid by card",
  CARD_PARTLY_REFUNDED: "Paid by card, partly refunded",
  CARD_REFUNDED: "Paid by card, refunded",
  HAND: "Paid by hand",
  UNPAID: "Unpaid",
  CARD_PENDING: "Unpaid, card payment not finished",
};

/**
 * How one reply stands. A charge that was paid by card wins over a hand tick (the money is in the club's account); a hand
 * tick wins over an open charge; an open charge is "card payment not finished". A cancelled charge counts as no charge.
 * `charge` must already be this club's charge for this reply: the repository only ever passes one found by both ids.
 */
export function madeFormPaymentState(
  reply: { paidAt: Date | null },
  charge: { status: "OPEN" | "PAID" | "CANCELLED"; refundState: "NONE" | "PARTIAL" | "FULL" } | null,
): MadeFormPayment {
  if (charge?.status === "PAID") return charge.refundState === "FULL" ? "CARD_REFUNDED" : charge.refundState === "PARTIAL" ? "CARD_PARTLY_REFUNDED" : "CARD";
  if (reply.paidAt) return "HAND";
  return charge?.status === "OPEN" ? "CARD_PENDING" : "UNPAID";
}

/** Whether a card payment was taken for this reply, refunded or not: the Paid tick has nothing left to say. */
export const madeFormPaidByCard = (state: MadeFormPayment) => state === "CARD" || state === "CARD_PARTLY_REFUNDED" || state === "CARD_REFUNDED";

/** Whether the money for this reply counts as in: paid by card (not refunded in full) or ticked by hand. */
export const madeFormPaymentCounts = (state: MadeFormPayment) => state === "CARD" || state === "CARD_PARTLY_REFUNDED" || state === "HAND";
