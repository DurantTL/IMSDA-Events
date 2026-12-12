import { z } from "zod";
import { isLooseEmail } from "@/lib/field-validation";
import { formatPersonName } from "@/lib/person-name";
import { nameKey, normalizeDelegateEmail, normalizeKey } from "@/modules/constituency-session/domain";
import {
  CHURCH_MAX,
  EMAIL_MAX,
  MAJOR_FRACTION_MAX,
  MAJOR_FRACTION_MIN,
  NAME_MAX,
  delegateTypeLabels,
  type DelegateType,
} from "@/modules/constituency-session/shared";
import {
  MEMBER_COUNT_MAX,
  REVIEW_DECISIONS,
  SUBMITTABLE_TYPES,
  type SubmittableType,
} from "@/modules/constituency-session/church-shared";

/**
 * Church submission rules (#2047, slice 4): the allotment, what a church may send, how a submission is checked against the
 * delegate list, and what the secretary's office may do with it. Pure functions: no database, no clock. A name here is personal
 * data and never leaves these functions except in the rows the caller passed in.
 */

const text = (value: unknown, max: number) => (typeof value === "string" ? value.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, max) : "");
const startsLikeFormula = (value: string) => /^[=+@\t\r]/.test(value);

// ---------------------------------------------------------------------------------------------
// The allotment
// ---------------------------------------------------------------------------------------------

export const MEMBERS_PER_DELEGATE = 25;

/** True for a usable leftover-members rule: a whole number from 1 to 24. Anything else is treated as "not set". */
export function isMajorFractionRule(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MAJOR_FRACTION_MIN && value <= MAJOR_FRACTION_MAX;
}

/**
 * Regular delegates a church may send (Bylaws Art. III, Sec. 1): 1 for the church, plus 1 for each 25 members, plus 1 more for a
 * "major fraction" of 25. What counts as a major fraction is not decided yet, so it is a setting (`majorFractionFrom`: the fewest
 * leftover members that add one delegate). While it is blank a leftover never adds a delegate. Null when the number of members is
 * not known, so nothing is guessed.
 */
export function regularAllotment(memberCount: number | null, majorFractionFrom: number | null = null): number | null {
  if (memberCount === null || !Number.isInteger(memberCount) || memberCount < 0) return null;
  const whole = Math.floor(memberCount / MEMBERS_PER_DELEGATE);
  const remainder = memberCount % MEMBERS_PER_DELEGATE;
  return 1 + whole + (isMajorFractionRule(majorFractionFrom) && remainder >= majorFractionFrom ? 1 : 0);
}

/** The plain sentence about the leftover-members rule, for the church page, Church setup and the review page. */
export function majorFractionSentence(majorFractionFrom: number | null): string {
  if (!isMajorFractionRule(majorFractionFrom)) return `Part-groups of ${MEMBERS_PER_DELEGATE} do not add a delegate yet: the conference has not set that rule.`;
  return `A part-group of ${MEMBERS_PER_DELEGATE} adds one delegate when it has ${majorFractionFrom} or more members.`;
}

export type AllotmentStatus = {
  allotted: number | null;
  /** Regular delegates counted against the allotment. */
  regular: number;
  over: boolean;
  /** How many more regular delegates fit; 0 when full or when the allotment is not known. */
  room: number;
};

export function allotmentStatus(memberCount: number | null, regular: number, majorFractionFrom: number | null = null): AllotmentStatus {
  const allotted = regularAllotment(memberCount, majorFractionFrom);
  return {
    allotted,
    regular,
    over: allotted !== null && regular > allotted,
    room: allotted === null ? 0 : Math.max(0, allotted - regular),
  };
}

/** The sentence the church and the secretary's office read about the allotment. Never blames: the office settles it. */
export function allotmentSentence(status: AllotmentStatus): string {
  if (status.allotted === null) return "The number of members is not on file yet, so the allotment is not worked out.";
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const base = `Allotment: ${plural(status.allotted, "regular delegate", "regular delegates")}. ${plural(status.regular, "regular delegate is", "regular delegates are")} named.`;
  if (status.over) return `${base} That is ${status.regular - status.allotted} more than the allotment.`;
  return `${base} ${status.room === 0 ? "The allotment is full." : `${plural(status.room, "more fits", "more fit")}.`}`;
}

// ---------------------------------------------------------------------------------------------
// What a church sends, and what the office types for a church
// ---------------------------------------------------------------------------------------------

/** One delegate or alternate, as a church types it. Checked again by the route and the repository. */
export const churchSubmissionSchema = z.object({
  firstName: z.string().transform((value) => text(value, NAME_MAX)).pipe(z.string().min(1, "Enter a first name.")),
  lastName: z.string().transform((value) => text(value, NAME_MAX)).pipe(z.string().min(1, "Enter a last name.")),
  delegateType: z.enum(SUBMITTABLE_TYPES, { error: "Choose regular delegate or alternate." }),
  email: z.string().max(EMAIL_MAX).optional().default("").transform(normalizeDelegateEmail).refine((value) => value === "" || isLooseEmail(value, EMAIL_MAX), "Enter a valid email address, or leave it blank."),
}).strict().superRefine((value, ctx) => {
  for (const [field, content] of [["firstName", value.firstName], ["lastName", value.lastName]] as const) {
    if (startsLikeFormula(content)) ctx.addIssue({ code: "custom", path: [field], message: "Start this with a letter or number." });
  }
});

export type ChurchSubmissionForm = z.infer<typeof churchSubmissionSchema>;

const memberCountField = z.union([z.number(), z.string(), z.null()]).transform((value, ctx) => {
  if (value === null || (typeof value === "string" && value.trim() === "")) return null;
  const parsed = typeof value === "number" ? value : /^\d{1,6}$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > MEMBER_COUNT_MAX) {
    ctx.addIssue({ code: "custom", message: `Enter a whole number of members from 0 to ${MEMBER_COUNT_MAX.toLocaleString("en-US")}, or leave it blank.` });
    return z.NEVER;
  }
  return parsed;
});

/** The secretary's office sets or changes a church's number of members. */
export const churchSetupSchema = z.object({
  churchName: z.string().transform((value) => text(value, CHURCH_MAX)).pipe(z.string().min(1, "Choose or type a church.")),
  memberCount: memberCountField.optional().default(null),
}).strict().superRefine((value, ctx) => {
  if (startsLikeFormula(value.churchName)) ctx.addIssue({ code: "custom", path: ["churchName"], message: "Start this with a letter or number." });
});

export type ChurchSetupForm = z.infer<typeof churchSetupSchema>;

/** Make, replace or turn off a church's private link. */
export const churchLinkSchema = z.object({
  churchName: z.string().transform((value) => text(value, CHURCH_MAX)).pipe(z.string().min(1, "Choose a church.")),
  action: z.enum(["ISSUE", "TURN_OFF"], { error: "Choose what to do with the link." }),
}).strict();

export const reviewDecisionSchema = z.object({
  decision: z.enum(REVIEW_DECISIONS, { error: "Choose what to do with this submission." }),
  matchedDelegateId: z.string().max(60).nullable().optional().default(null),
}).strict();

export type ReviewDecisionForm = z.infer<typeof reviewDecisionSchema>;

// ---------------------------------------------------------------------------------------------
// Matching a submission against the delegate list
// ---------------------------------------------------------------------------------------------

export type ListedDelegate = {
  id: string;
  firstName: string;
  lastName: string;
  churchName: string;
  delegateType: DelegateType;
  email: string | null;
};

export type SubmissionPerson = {
  firstName: string;
  lastName: string;
  churchName: string;
  delegateType: SubmittableType;
  email: string | null;
};

export type DelegateMatch = {
  delegateId: string;
  name: string;
  church: string;
  typeLabel: string;
  /** Why this row looks like the same person, in plain words. */
  reason: string;
  /** Whether the stored type is the one the church named. */
  sameType: boolean;
};

/**
 * The delegates already on the list that look like the same person: the same email, or the same name at the same church. Never
 * decides anything: a match only puts the submission in front of the secretary as "a match for review". Two people can share a
 * name, so even a same-name match is a question, not an answer.
 */
export function findListMatches(person: SubmissionPerson, listed: readonly ListedDelegate[]): DelegateMatch[] {
  const email = person.email ? normalizeDelegateEmail(person.email) : "";
  const name = nameKey(person.firstName, person.lastName);
  const church = normalizeKey(person.churchName);
  const matches: DelegateMatch[] = [];
  for (const row of listed) {
    const sameEmail = email !== "" && row.email !== null && normalizeDelegateEmail(row.email) === email;
    const sameName = nameKey(row.firstName, row.lastName) === name && normalizeKey(row.churchName) === church;
    if (!sameEmail && !sameName) continue;
    matches.push({
      delegateId: row.id,
      name: formatPersonName(row),
      church: row.churchName,
      typeLabel: delegateTypeLabels[row.delegateType],
      reason: sameEmail && sameName ? "Same name and email address." : sameEmail ? "Same email address." : "Same name at the same church.",
      sameType: row.delegateType === person.delegateType,
    });
  }
  return matches;
}

/** What the secretary's office may press for one submission: with a match, all four; without one, add or decline. */
export function allowedDecisions(matchCount: number): ReviewDecisionForm["decision"][] {
  return matchCount > 0 ? ["KEEP_LIST_ROW", "UPDATE_LIST_ROW", "ADD_NEW", "DECLINE"] : ["ADD_NEW", "DECLINE"];
}

export const decisionLabels: Record<ReviewDecisionForm["decision"], string> = {
  ADD_NEW: "Add to the list",
  KEEP_LIST_ROW: "Same person: keep the list's row",
  UPDATE_LIST_ROW: "Same person: update the list's row",
  DECLINE: "Do not accept",
};

/** A match needs a decision on the match. Returns a plain-words problem, or null when the decision can go ahead. */
export function decisionProblem(decision: ReviewDecisionForm, matches: readonly DelegateMatch[]): string | null {
  if (!allowedDecisions(matches.length).includes(decision.decision)) {
    return "This submission does not match anyone on the list, so it can only be added or declined.";
  }
  if (decision.decision === "KEEP_LIST_ROW" || decision.decision === "UPDATE_LIST_ROW") {
    if (!decision.matchedDelegateId || !matches.some((match) => match.delegateId === decision.matchedDelegateId)) {
      return "Choose which delegate on the list this is.";
    }
  }
  return null;
}

/** Counts regular delegates for a church against its allotment: the list plus what is waiting for review. */
export function regularCountForChurch(
  churchName: string,
  listed: readonly Pick<ListedDelegate, "churchName" | "delegateType">[],
  waiting: readonly Pick<SubmissionPerson, "churchName" | "delegateType">[],
): number {
  const key = normalizeKey(churchName);
  return [...listed, ...waiting].filter((row) => row.delegateType === "REGULAR" && normalizeKey(row.churchName) === key).length;
}
