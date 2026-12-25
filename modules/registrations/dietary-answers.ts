/**
 * One reading of the allergy and diet answers, for every list, sheet and export that shows them: `food_allergies` is
 * text, `dietary_needs` is text or a pick-any list (#1665). Pure rules; who may see the answers is the caller's check.
 */
import { choiceDisplayLabel, registrationFormDefinitionSchema } from "@/modules/forms/definition";

/**
 * Allergies first, so they lead the text and survive any shortening. `dietary_restrictions` is another name for the
 * diet question; a form can carry both, so both are read.
 */
export const FOOD_ANSWER_KEYS: readonly string[] = ["food_allergies", "dietary_needs", "dietary_restrictions"];

export const NO_DIETARY_NEEDS = /^(?:none(?: needed| known)?|n\/?a|na|nope|no(?: (?:dietary )?(?:restrictions?|needs?))?|no (?:known )?(?:food )?allerg(?:y|ies)|nka|nkfa|neither|nil|nothing|-+|\.)\.?$/i;

function answerParts(answer: string) {
  return answer.split(";").map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
}

export function hasDietaryNeeds(text: string): boolean {
  return answerParts(text).some((part) => !NO_DIETARY_NEEDS.test(part));
}

/** The answer as staff read it: "None"-style parts left out ("None; Vegan" reads "Vegan"), an all-"None" answer "None". */
export function shownDietaryText(answer: string): string {
  return answerParts(answer).filter((part) => !NO_DIETARY_NEEDS.test(part)).join("; ") || (answer.trim() ? "None" : "");
}

/** Choice labels by field key. */
export type AnswerLabels = Record<string, Record<string, string> | undefined>;

export function answerLabelsFrom(definition: unknown): AnswerLabels {
  const parsed = registrationFormDefinitionSchema.safeParse(definition);
  if (!parsed.success) return {};
  return Object.fromEntries(parsed.data.sections.flatMap((section) => section.fields).map((field) => [field.key, field.optionLabels]));
}

/**
 * One person's answers to `keys`, joined with "; " and using the form's choice labels. A repeated answer (ignoring
 * case) appears once, and "None"-type answers are left out when there is a real one. Empty when nothing was
 * answered. `maxPerAnswer` shortens each answer on its own, so a long one never pushes another out.
 */
export function readFoodAnswers(
  responses: unknown,
  options: { keys?: readonly string[]; labels?: AnswerLabels; maxPerAnswer?: number } = {},
): string {
  if (!responses || typeof responses !== "object") return "";
  const answers = responses as Record<string, unknown>;
  const answerText = (key: string) => {
    const raw = answers[key];
    const text = (Array.isArray(raw) ? raw : [raw])
      .map((value) => {
        if (typeof value !== "string") return "";
        const trimmed = value.replace(/\s+/g, " ").trim();
        return options.labels?.[key]?.[trimmed] ?? choiceDisplayLabel(trimmed);
      })
      .filter(Boolean)
      .join("; ");
    return options.maxPerAnswer ? text.slice(0, options.maxPerAnswer) : text;
  };
  return joinFoodAnswers((options.keys ?? FOOD_ANSWER_KEYS).map(answerText));
}

/** Answers from several questions as one text: repeats (ignoring case) once, "None"-type parts only when nothing else was answered. */
export function joinFoodAnswers(answers: readonly string[]): string {
  const parts = answers.flatMap(answerParts);
  const unique = [...new Map(parts.map((part) => [part.toLowerCase(), part])).values()];
  const real = unique.filter((part) => !NO_DIETARY_NEEDS.test(part));
  return (real.length ? real : unique).join("; ");
}
