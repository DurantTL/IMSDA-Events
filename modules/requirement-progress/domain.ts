import { isCalendarDate } from "@/modules/calendar/domain";

/**
 * Requirement tracking (#1689), pure rules. A leader ticks one requirement of an honor with a date and signs it off; when
 * every requirement is ticked the honor can be marked complete through the honor record's own path. Honors first; the same
 * `kind` and `requirementKey` are meant to carry class requirements later.
 */

/** The optional club feature that switches this on (off by default, audited). */
export const REQUIREMENT_TRACKING_FEATURE_KEY = "requirement-tracking";

export const REQUIREMENT_NOTE_MAX = 300;

/** The stable key of one top-level requirement: its number, with the section in front when it has one. */
export function requirementKeyFor(requirement: { section: string; number: number }): string {
  return requirement.section ? `${requirement.section}#${requirement.number}` : String(requirement.number);
}

/** Why a tick can't be saved, or null: a real calendar day that isn't in the future, and a note of a sensible length. */
export function requirementTickProblem(input: { completedOn: string; note: string }, today: string): string | null {
  if (!input.completedOn || !isCalendarDate(input.completedOn)) return "Enter a real date for when it was done.";
  if (input.completedOn > today) return "The date can't be in the future.";
  if (input.note.length > REQUIREMENT_NOTE_MAX) return `Keep the note to ${REQUIREMENT_NOTE_MAX} characters or fewer.`;
  return null;
}

/** Whole-number percent complete, 0 when there is nothing to complete. */
export function percentComplete(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((Math.min(done, total) / total) * 100);
}

/** The earliest completion date that is not before the latest tick (calendar days sort as text). */
export function completionBeforeTicks(completionDate: string, tickDates: readonly string[]): string | null {
  const last = lastTickDate(tickDates);
  return last && completionDate < last ? last : null;
}

/** The date to offer for "Mark honor complete": the latest tick (calendar days sort as text). Null when nothing is ticked. */
export function lastTickDate(dates: readonly string[]): string | null {
  return dates.length === 0 ? null : [...dates].sort().at(-1)!;
}

export const SIGN_OFF_OWN_MESSAGE = "You can't sign off your own requirements. Ask another leader in the club.";
export const SIGN_OFF_CHILD_MESSAGE = "You can't sign off requirements for your own child or for a member you are the responsible adult for. Ask another leader in the club.";
export const SIGN_OFF_HOUSEHOLD_MESSAGE = "You can't sign off a requirement for someone in your household. Ask another leader in the club.";

export type SignOffFacts = {
  /** The people the signer is: the person their account (or staff login) is linked to. */
  signerPersonIds: readonly string[];
  /** The signer's sign-in email, normalised, or null for a staff login with no account. */
  signerEmail: string | null;
  member: {
    personId: string;
    attendeeType: string;
    /** The member's own emails, normalised: their person email and their own roster contact email. */
    ownEmails: readonly string[];
    /** Parent and guardian contact emails on the member's roster record, normalised. */
    contactEmails: readonly string[];
    /** People who share a household with the member (not the member). */
    householdPersonIds: readonly string[];
    /** Adults who declared guardian authority for this member (as a minor) on a registration, still in force. */
    guardianPersonIds: readonly string[];
  };
};

/** Youth and under-age members are the ones who can be someone's child. */
const CHILD_TYPES: readonly string[] = ["YOUTH", "UNDERAGE"];

/**
 * Whether the signer may sign off this member: nobody signs off their own work or their own child's. Own: the signer is
 * the member's person, or one of the member's own emails is the signer's email. Child: the signer's person has declared
 * guardian authority for the member, or the signer's email is a parent or guardian email on the member's roster record.
 * Household: the member is a youth or under-age member who shares a household with the signer's person (the household
 * record doesn't say whose child, so the wording stays general). Returns the plain message to show, or null when it is fine.
 * It checks person links and emails as recorded; merged-person resolution is not applied here.
 */
export function signOffConflict(facts: SignOffFacts): string | null {
  const { member } = facts;
  if (facts.signerPersonIds.includes(member.personId)) return SIGN_OFF_OWN_MESSAGE;
  if (facts.signerEmail && member.ownEmails.includes(facts.signerEmail)) return SIGN_OFF_OWN_MESSAGE;
  if (member.guardianPersonIds.some((id) => facts.signerPersonIds.includes(id))) return SIGN_OFF_CHILD_MESSAGE;
  if (facts.signerEmail && member.contactEmails.includes(facts.signerEmail)) return SIGN_OFF_CHILD_MESSAGE;
  const sharesHousehold = member.householdPersonIds.some((id) => facts.signerPersonIds.includes(id));
  if (CHILD_TYPES.includes(member.attendeeType) && sharesHousehold) return SIGN_OFF_HOUSEHOLD_MESSAGE;
  return null;
}

export const normalizeEmail = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

export type RequirementProgressItem = {
  key: string;
  number: number;
  text: string;
  parts: Array<{ label: string; depth: 1 | 2; text: string }>;
  /** Null until ticked under the current wording. */
  tick: { completedOn: string; note: string; signedOffBy: string } | null;
  /** A tick made under earlier wording of the requirements: shown, not counted; the leader ticks again. */
  earlierTick: { completedOn: string; signedOffBy: string } | null;
};

export type RequirementProgressSection = { title: string; items: RequirementProgressItem[] };

export type RequirementProgressView = {
  honor: { id: string; name: string };
  memberName: string;
  status: "IN_PROGRESS" | "COMPLETED" | null;
  sections: RequirementProgressSection[];
  total: number;
  done: number;
  percent: number;
  /** Every requirement is ticked and the honor is still in progress: offer "Mark honor complete". */
  canComplete: boolean;
  /** The date the completion would be recorded with unless the leader picks another. */
  suggestedCompletionDate: string | null;
  /** Today in the conference's time zone, the latest date a tick can have. */
  today: string;
};
