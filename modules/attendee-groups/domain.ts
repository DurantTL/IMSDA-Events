import { z } from "zod";
import type { RuleKind } from "@/modules/attendee-groups/constraints";
import { compareByName } from "@/lib/list-sort";
import { toCsv } from "@/modules/reporting/csv";

/**
 * General attendee grouping (#89, first slice): the rules that need no database. Staff only. A group is a list of
 * members with history; it reserves no bed, seat or class place.
 */
export const ATTENDEE_GROUPS_MODULE_KEY = "attendee-groups" as const;

export const MAX_GROUP_NAME_LENGTH = 80;
export const MAX_GROUP_TEXT_LENGTH = 120;
export const MAX_GROUP_CAPACITY = 10_000;
export const MAX_GROUP_AGE = 130;
export const MAX_OVERRIDE_REASON_LENGTH = 300;

const name = z.string().trim().min(1, "Enter a name.").max(MAX_GROUP_NAME_LENGTH, `Use ${MAX_GROUP_NAME_LENGTH} characters or fewer.`);
const capacity = z.number({ message: "Enter a whole number." }).int("Enter a whole number.").min(1, "Enter 1 or more.").max(MAX_GROUP_CAPACITY, `Enter ${MAX_GROUP_CAPACITY} or less.`);
const text = z.string().trim().max(MAX_GROUP_TEXT_LENGTH, `Use ${MAX_GROUP_TEXT_LENGTH} characters or fewer.`).default("");

const age = z.number({ message: "Enter a whole number." }).int("Enter a whole number.").min(0, "Enter 0 or more.").max(MAX_GROUP_AGE, `Enter ${MAX_GROUP_AGE} or less.`);

export const groupTypeInputSchema = z.object({
  name,
  defaultCapacity: capacity.nullable().default(null),
  capacityHardLimit: z.boolean().default(true),
  eligibleAttendeeTypeIds: z.array(z.string().min(1).max(64)).max(100).default([]),
  minimumAge: age.nullable().default(null),
  maximumAge: age.nullable().default(null),
  keepRegistrationsTogether: z.boolean().default(false),
  isPrivate: z.boolean().default(true),
  selfChoice: z.boolean().default(false),
}).strict().refine((value) => !(value.isPrivate && value.selfChoice), {
  path: ["selfChoice"], message: "Turn Private off before letting people choose.",
}).refine((value) => value.minimumAge === null || value.maximumAge === null || value.minimumAge <= value.maximumAge, {
  path: ["maximumAge"], message: "Enter an oldest age that is not below the youngest age.",
});
export const groupInputSchema = z.object({ name, capacity, locationText: text, leaderName: text }).strict();
export const assignInputSchema = z.object({
  attendeeId: z.string().min(1).max(64),
  overrideReason: z.string().trim().min(1, "Enter a reason.").max(MAX_OVERRIDE_REASON_LENGTH, `Use ${MAX_OVERRIDE_REASON_LENGTH} characters or fewer.`).optional(),
  /** The conflicts the person was shown when they gave the reason. A conflict not listed is asked about again. */
  overrideRuleKeys: z.array(z.string().min(1).max(100)).max(200).optional(),
}).strict();
const id = z.string().min(1).max(64);
export const waitlistInputSchema = z.object({ attendeeId: id }).strict();
export const MAX_GROUP_MOVES = 1_000;
/** A CSV of up to MAX_GROUP_MOVES short rows. */
export const MAX_GROUP_CSV_CHARS = 300_000;
export const registrationPlacementSchema = z.object({
  registrationId: id,
  /** The people the page said would be moved out of another group. */
  expectedMoveIds: z.array(id).max(MAX_GROUP_MOVES).default([]),
  overrideReason: assignInputSchema.shape.overrideReason,
  overrideRuleKeys: assignInputSchema.shape.overrideRuleKeys,
}).strict();
/** Every team of one club at once. */
export const clubPlacementSchema = registrationPlacementSchema.omit({ registrationId: true }).extend({ organizationId: id }).strict();
/** A registrant's own choice. `attendeeIds` are the people of one row on their page; a null group leaves it. */
export const selfChoiceInputSchema = z.object({ groupTypeId: id, attendeeIds: z.array(id).min(1).max(MAX_GROUP_MOVES), groupId: id.nullable() }).strict();
export const importPreviewSchema = z.object({ csv: z.string().min(1, "Choose a CSV file.").max(MAX_GROUP_CSV_CHARS, "That file is too large. Split it into smaller files.") }).strict();
export const applyMovesSchema = z.object({
  moves: z.array(z.object({ attendeeId: id, groupId: id, fromGroupId: id.nullable() }).strict()).min(1, "There is nothing to apply.").max(MAX_GROUP_MOVES),
}).strict();
export type ApplyMove = z.infer<typeof applyMovesSchema>["moves"][number];

/** One person a preview would place or move. */
export type PlannedMove = ApplyMove & { name: string; confirmationCode: string; groupName: string; fromGroupName: string | null };
export type FillPreview = { moves: PlannedMove[]; remaining: number; unmet: string[]; reserved: string[]; unplaced: Array<{ attendeeId: string; name: string; confirmationCode: string; reason: string }> };
export type ImportPreview = { moves: PlannedMove[]; problems: Array<{ row: number; name: string; reason: string }>; unchanged: number };

export const ruleInputSchema = z.object({
  attendeeId: z.string().min(1, "Choose a person.").max(64),
  otherAttendeeId: z.string().min(1, "Choose a second person.").max(64),
  kind: z.enum(["KEEP_TOGETHER", "KEEP_APART", "WOULD_LIKE"]),
  /** Null applies the rule in every group type. */
  groupTypeId: z.string().min(1).max(64).nullable(),
}).strict();

export type GroupTypeInput = z.infer<typeof groupTypeInputSchema>;
export type GroupInput = z.infer<typeof groupInputSchema>;
export type RuleInput = z.infer<typeof ruleInputSchema>;

export type GroupTypeView = GroupTypeInput & { id: string };
export type AttendeeTypeChoice = { id: string; label: string };
export type RuleView = { id: string; kind: RuleKind; groupTypeId: string | null; firstName: string; secondName: string };
export type ViolationView = { key: string; groupTypeId: string; groupIds: string[]; text: string; overrideReason: string | null };
export const ruleKindText = (kind: RuleKind) => ({ KEEP_TOGETHER: "Keep together", KEEP_APART: "Keep apart", WOULD_LIKE: "Would like to be with" })[kind];
export type GroupView = { id: string; groupTypeId: string; name: string; capacity: number; locationText: string; leaderName: string; memberCount: number };
export type AttendeeView = { id: string; personId: string; firstName: string; lastName: string; name: string; confirmationCode: string; attendeeType: string; registrationId: string; contactName: string };
export type MembershipView = { id: string; groupTypeId: string; groupId: string; attendeeId: string; personId: string };
/** What the private registration page offers a registrant (#2444). Only free places are told about other people. */
export type SelfChoiceView = {
  groupTypeId: string;
  typeName: string;
  groups: Array<{ id: string; name: string; locationText: string; leaderName: string; placesLeft: number }>;
  choosers: Array<{
    attendeeIds: string[];
    names: string[];
    groupId: string | null;
    /** They are not all in the same one. */
    split: boolean;
    /** The event team chooses for these people. */
    locked: boolean;
    openGroupIds: string[];
  }>;
};
export type ClubChoice = { id: string; name: string; registrationIds: string[] };
export type GroupsState = {
  types: GroupTypeView[];
  groups: GroupView[];
  attendees: AttendeeView[];
  memberships: MembershipView[];
  attendeeTypes: AttendeeTypeChoice[];
  /** Clubs with people registered for this event. */
  clubs: ClubChoice[];
  rules: RuleView[];
  violations: ViolationView[];
  /** "Would like to be with" preferences not met now. Never a broken rule. */
  preferences: ViolationView[];
  /** By group type id, then attendee id: why that attendee may not be added. Only those who may not. */
  ineligible: Record<string, Record<string, string>>;
};

/** One person's current group, as shown outside the groups pages. No other members. */
export type CurrentGroup = { groupId: string; typeName: string; groupName: string; locationText: string; leaderName: string };

export type RosterMember = { membershipId: string; attendee: AttendeeView; since: string };
export type HistoryEntry = { id: string; name: string; startedAt: string; startedBy: string; endedAt: string | null; endedBy: string | null; counted: boolean; overrode: RuleKind[]; overrideReason: string | null };
/** What another module says about someone, read only. Only what the viewer may already see there. */
export type RosterExtra = { room?: string; sessions?: string };
export type RosterExtras = { shows: { room: boolean; sessions: boolean }; byAttendee: Record<string, RosterExtra> };
export const NO_EXTRAS: RosterExtras = { shows: { room: false, sessions: false }, byAttendee: {} };
export type WaitlistView = { id: string; attendee: AttendeeView; addedAt: string; addedBy: string; currentGroupName: string | null };
export type WaitlistHistoryEntry = { id: string; name: string; addedAt: string; addedBy: string; endedAt: string | null; endedBy: string | null; joined: boolean };

export type RosterView = {
  group: GroupView;
  type: GroupTypeView;
  /** The other groups of the same type, to move someone to. */
  otherGroups: GroupView[];
  members: RosterMember[];
  history: HistoryEntry[];
  /** Who is waiting for this group, first in line first. */
  waitlist: WaitlistView[];
  waitlistHistory: WaitlistHistoryEntry[];
  /** People who may be added to the line. Empty while the group has room. */
  waitCandidates: AttendeeView[];
  preferences: ViolationView[];
  extras: RosterExtras;
  /** What is currently broken that involves this group. */
  violations: ViolationView[];
};

export function nameKey(value: string) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

/** People with no current group of this type, once each (someone on two registrations is one person). */
export function unassignedAttendees(state: Pick<GroupsState, "attendees" | "memberships">, groupTypeId: string) {
  const seen = new Set(state.memberships.filter((row) => row.groupTypeId === groupTypeId).map((row) => row.personId));
  return state.attendees.filter((attendee) => {
    if (seen.has(attendee.personId)) return false;
    seen.add(attendee.personId);
    return true;
  });
}

export function spacesText(group: Pick<GroupView, "memberCount" | "capacity">) {
  const base = `${group.memberCount} of ${group.capacity}`;
  if (group.memberCount > group.capacity) return `${base} (over)`;
  return group.memberCount === group.capacity ? `${base} (full)` : base;
}

const CSV_HEADER = ["Group type", "Group", "Location", "Leader", "Last name", "First name", "Attendee type", "Registration code", "Registration contact"];
export const NOT_IN_A_GROUP = "Not in a group";

const csvRow = (typeName: string, group: Pick<GroupView, "name" | "locationText" | "leaderName">, attendee: AttendeeView) => [
  typeName, group.name, group.locationText, group.leaderName,
  attendee.lastName, attendee.firstName, attendee.attendeeType, attendee.confirmationCode, attendee.contactName,
];

const extraHeader = ({ shows }: RosterExtras) => [...(shows.room ? ["Room or housing"] : []), ...(shows.sessions ? ["Sessions"] : [])];
const extraCells = ({ shows, byAttendee }: RosterExtras, attendeeId: string) => [
  ...(shows.room ? [byAttendee[attendeeId]?.room ?? ""] : []),
  ...(shows.sessions ? [byAttendee[attendeeId]?.sessions ?? ""] : []),
];

export function rosterCsv(view: RosterView) {
  return toCsv([
    [...CSV_HEADER, ...extraHeader(view.extras)],
    ...view.members.map((member) => [...csvRow(view.type.name, view.group, member.attendee), ...extraCells(view.extras, member.attendee.id)]),
  ]);
}

export type TypeRoster = {
  type: GroupTypeView;
  groups: Array<{ group: GroupView; members: AttendeeView[] }>;
  unassigned: AttendeeView[];
};

/** Every group of one type with its members by last name, then who is in none. Null when the type is gone. */
export function typeRoster(state: Pick<GroupsState, "types" | "groups" | "attendees" | "memberships">, groupTypeId: string): TypeRoster | null {
  const type = state.types.find((row) => row.id === groupTypeId);
  if (!type) return null;
  const attendee = new Map(state.attendees.map((row) => [row.id, row]));
  return {
    type,
    groups: state.groups.filter((group) => group.groupTypeId === groupTypeId).map((group) => ({
      group,
      members: state.memberships.flatMap((row) => (row.groupId === group.id && attendee.has(row.attendeeId) ? [attendee.get(row.attendeeId)!] : [])).sort(compareByName),
    })),
    unassigned: unassignedAttendees(state, groupTypeId).sort(compareByName),
  };
}

export function typeRosterCsv(roster: TypeRoster, extras: RosterExtras = NO_EXTRAS) {
  const none = { name: NOT_IN_A_GROUP, locationText: "", leaderName: "" };
  const row = (group: Parameters<typeof csvRow>[1], attendee: AttendeeView) => [...csvRow(roster.type.name, group, attendee), ...extraCells(extras, attendee.id)];
  return toCsv([
    [...CSV_HEADER, ...extraHeader(extras)],
    ...roster.groups.flatMap(({ group, members }) => members.map((attendee) => row(group, attendee))),
    ...roster.unassigned.map((attendee) => row(none, attendee)),
  ]);
}

/**
 * Name labels for a group or a group type: only its members, sorted by group name and otherwise in the order given
 * (the badge order, by last name). `groupByAttendee` holds the members and each one's group name.
 */
export function labelsForGroups<Label extends { attendeeId: string }>(labels: readonly Label[], groupByAttendee: ReadonlyMap<string, string>) {
  return labels
    .flatMap((label) => {
      const attendeeGroupName = groupByAttendee.get(label.attendeeId);
      return attendeeGroupName === undefined ? [] : [{ ...label, attendeeGroupName }];
    })
    .sort((left, right) => left.attendeeGroupName.localeCompare(right.attendeeGroupName, "en-US"));
}
