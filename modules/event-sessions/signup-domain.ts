/**
 * Session sign-up (#207): the rules that need no database, shared by the registrant and staff paths. Times are
 * event-local `YYYY-MM-DDTHH:mm`, so text order is time order.
 */
import { feeText } from "@/modules/event-sessions/domain";
import { toCsv } from "@/modules/reporting/csv";
export type TimeSpan = { startsAt: string; endsAt: string };

export const overlaps = (left: TimeSpan, right: TimeSpan) => left.startsAt < right.endsAt && right.startsAt < left.endsAt;

export type SignupTarget = TimeSpan & {
  id: string;
  /** The time or its session is cancelled. */
  cancelled: boolean;
  capacity: number | null;
  /** Empty means everyone. */
  attendeeTypeIds: readonly string[];
};

export type HeldSignup = TimeSpan & { occurrenceId: string; cancelled: boolean };

export type SignupProblem = "CANCELLED" | "ALREADY" | "NOT_ELIGIBLE" | "FULL" | "OVERLAP";

export function typeAllowed(target: { attendeeTypeIds: readonly string[] }, attendeeTypeId: string | null) {
  return target.attendeeTypeIds.length === 0 || (attendeeTypeId !== null && target.attendeeTypeIds.includes(attendeeTypeId));
}

/** The first reason this person can't take this time, or null. `held` is every sign-up the same person has in the event. */
export function signupProblem(target: SignupTarget, person: { attendeeTypeId: string | null; held: readonly HeldSignup[] }, taken: number): SignupProblem | null {
  if (target.cancelled) return "CANCELLED";
  if (person.held.some((row) => row.occurrenceId === target.id)) return "ALREADY";
  if (!typeAllowed(target, person.attendeeTypeId)) return "NOT_ELIGIBLE";
  // A cancelled time holds nothing, so it can't clash.
  if (person.held.some((row) => !row.cancelled && overlaps(row, target))) return "OVERLAP";
  if (target.capacity !== null && taken >= target.capacity) return "FULL";
  return null;
}

export const signupProblemMessages: Record<SignupProblem, string> = {
  CANCELLED: "That time is cancelled.",
  ALREADY: "They are already signed up for that time.",
  NOT_ELIGIBLE: "That session isn't open to their attendee type.",
  FULL: "That time is full.",
  OVERLAP: "They are already signed up for something at that time.",
};

/** The short reason shown beside a time that can't be picked. */
export const signupProblemLabels: Record<SignupProblem, string> = {
  CANCELLED: "cancelled",
  ALREADY: "signed up",
  NOT_ELIGIBLE: "not open to their attendee type",
  FULL: "full",
  OVERLAP: "same time as another of theirs",
};

export type RegistrantTime = {
  id: string;
  /** Staff hid this session after the sign-up: only its time is given. */
  hidden: boolean;
  title: string;
  instructions: string;
  when: string;
  location: string;
  leader: string;
  /** Null means no limit. */
  spotsLeft: number | null;
  /** What signing up now adds to the balance; 0 is free. */
  feeCents: number;
  cancelled: boolean;
  started: boolean;
};

export type RegistrantPerson = {
  attendeeId: string;
  name: string;
  signedUp: string[];
  /** The other listed times this person can't pick, with why. */
  unavailable: Record<string, string>;
  /** The fee each held time was signed up at, for the ones that had one. */
  fees: Record<string, number>;
};

export type RegistrantSessionView = { readOnly: boolean; times: RegistrantTime[]; people: RegistrantPerson[] };

export type RosterEntry = {
  signupId: string;
  name: string;
  confirmationCode: string;
  attendeeType: string;
  addedBy: "Registrant" | "Staff";
  addedAt: string;
  /** The fee they signed up at. */
  feeCents: number;
  /** What staff should look at, for example after a schedule change. */
  notes: string[];
};

export type Roster = {
  timeZone: string;
  occurrenceId: string;
  title: string;
  when: string;
  location: string;
  leader: string;
  capacity: number | null;
  /** The fee a new sign-up would be charged. */
  feeCents: number;
  cancelled: boolean;
  entries: RosterEntry[];
  /** Who staff may add now. */
  eligible: Array<{ attendeeId: string; name: string; confirmationCode: string }>;
};

export function rosterCsv(roster: Roster) {
  return toCsv([
    ["Session", "When", "Name", "Confirmation code", "Attendee type", "Added by", "Fee", "Needs a look"],
    ...roster.entries.map((entry) => [roster.title, roster.when, entry.name, entry.confirmationCode, entry.attendeeType, entry.addedBy, feeText(entry.feeCents), entry.notes.join("; ")]),
  ]);
}
