import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import { formatPerPersonAmount, NO_COST_NOTICE, type PerPersonPrice } from "@/modules/club-registrations/per-person-price";

/**
 * Who a bill-later registration tells the registrant is billed (Music Fest
 * 2027 wording fix). Most bill-later events bill a church, and their wording
 * stays as it is. A school-billed form (Music Festival, Outdoor School) says
 * the school is billed instead.
 *
 * The event's audience and billing mode are shared with church-billed events,
 * so neither decides this. The form does: the invoice goes to the answer in its
 * `responsible_organization` question (the same reading the staff invoice uses,
 * `resolveResponsibleOrganization`), and a school-billed form labels that
 * question as a school. Display only: prices, the billing mode and the invoice
 * recipient are unchanged.
 *
 * A form may also set its own `billingNote` (who sends the invoice, and when).
 * That text then stands in for every built-in "The church/school is billed"
 * sentence, and no price that is zero is ever called free.
 */

export type BilledOrganization =
  | { kind: "CHURCH" }
  | { kind: "SCHOOL"; eventNoun: "festival" | "event" }
  | { kind: "NOTE"; note: string };

export const CHURCH_BILLED_ORGANIZATION: BilledOrganization = { kind: "CHURCH" };

/**
 * The form's own billing wording, or null. Takes the stored definition as it is, so a caller that only needs the
 * wording does not have to parse the whole form. Only meaningful on an event billed after it ends.
 */
export function billingNoteOf(definition: unknown): string | null {
  if (!definition || typeof definition !== "object" || Array.isArray(definition)) return null;
  const note = (definition as { billingNote?: unknown }).billingNote;
  return typeof note === "string" && note.trim() ? note.trim() : null;
}

/** Whether any amount above zero would be shown with this price. */
export function hasShownAmount(price: PerPersonPrice) {
  return (price.uniformAmountCents ?? 0) > 0
    || price.attendeeLines.some((line) => line.amountCents !== 0)
    || price.registrationLines.some((line) => line.amountCents !== 0);
}

/**
 * The price under a form's own billing wording: the note replaces the "billed" sentence, real amounts stay, and a
 * roster that owes nothing shows the note alone, never "$0" or "No cost". A free team's "No cost." is left alone.
 */
export function priceWithBillingNote(price: PerPersonPrice, note: string): PerPersonPrice {
  if (price.notice === NO_COST_NOTICE) return price;
  const shown = { ...price, registrationLines: price.registrationLines.filter((line) => line.amountCents !== 0) };
  if (shown.attendeeLines.length > 0) return { ...shown, notice: `Prices are per person. ${note}` };
  if ((shown.uniformAmountCents ?? 0) > 0) return { ...shown, notice: `${formatPerPersonAmount(shown.uniformAmountCents as number)} per person. ${note}` };
  return { ...shown, notice: note };
}

/** "The school will be billed after the festival. No payment is due online." */
export function schoolBilledSentence(billed: Extract<BilledOrganization, { kind: "SCHOOL" }>) {
  return `The school will be billed after the ${billed.eventNoun}. No payment is due online.`;
}

/** The invoice timing on the review step for a school-billed form. */
export function schoolInvoiceTiming(billed: Extract<BilledOrganization, { kind: "SCHOOL" }>) {
  return `The school will be billed after the ${billed.eventNoun}.`;
}

/**
 * SCHOOL only when the form asks for the responsible organization with a
 * registration-level question whose label names a school ("School name").
 * Everything else, including a GENERAL bill-later event, stays CHURCH.
 */
export function billedOrganization(
  definition: Pick<RegistrationFormDefinition, "title" | "sections" | "billingNote">,
  options: { eventName?: string | null } = {},
): BilledOrganization {
  const note = billingNoteOf(definition);
  if (note) return { kind: "NOTE", note };
  const recipientField = definition.sections
    .flatMap((section) => section.fields)
    .find((field) => field.key === "responsible_organization" && field.scope === "REGISTRATION");
  if (!recipientField || !/\bschool\b/i.test(recipientField.label)) return CHURCH_BILLED_ORGANIZATION;
  const named = `${options.eventName ?? ""} ${definition.title}`;
  return { kind: "SCHOOL", eventNoun: /\bfest(ival)?\b/i.test(named) ? "festival" : "event" };
}

/**
 * The per-person price with its notice in the billed organization's words. A
 * church keeps the notice it has. For a school the per-person amount stays
 * when every person costs the same nonzero amount, "Prices are per person"
 * stays when amounts differ (their lines stay listed), and a $0 or empty
 * roster says only who is billed, never "No cost to you": a person whose
 * attendee type is not chosen yet is priced at $0 before they are.
 */
export function priceForBilledOrganization(price: PerPersonPrice, billed: BilledOrganization): PerPersonPrice {
  if (billed.kind === "NOTE") return priceWithBillingNote(price, billed.note);
  if (billed.kind === "CHURCH" || price.notice === NO_COST_NOTICE) return price;
  const sentence = schoolBilledSentence(billed);
  if (!price.roster) return { ...price, notice: sentence };
  if (price.attendeeLines.length > 0) return { ...price, notice: `Prices are per person. ${sentence}` };
  if (price.uniformAmountCents !== null && price.uniformAmountCents > 0) {
    return { ...price, notice: `${formatPerPersonAmount(price.uniformAmountCents)} per person. ${sentence}` };
  }
  return { ...price, notice: sentence };
}
