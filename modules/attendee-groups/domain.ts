import { z } from "zod";
import { toCsv } from "@/modules/reporting/csv";

/**
 * General attendee grouping (#89, first slice): the rules that need no database. Staff only. A group is a list of
 * members with history; it reserves no bed, seat or class place.
 */
export const ATTENDEE_GROUPS_MODULE_KEY = "attendee-groups" as const;

export const MAX_GROUP_NAME_LENGTH = 80;
export const MAX_GROUP_TEXT_LENGTH = 120;
export const MAX_GROUP_CAPACITY = 10_000;

const name = z.string().trim().min(1, "Enter a name.").max(MAX_GROUP_NAME_LENGTH, `Use ${MAX_GROUP_NAME_LENGTH} characters or fewer.`);
const capacity = z.number({ message: "Enter a whole number." }).int("Enter a whole number.").min(1, "Enter 1 or more.").max(MAX_GROUP_CAPACITY, `Enter ${MAX_GROUP_CAPACITY} or less.`);
const text = z.string().trim().max(MAX_GROUP_TEXT_LENGTH, `Use ${MAX_GROUP_TEXT_LENGTH} characters or fewer.`).default("");

export const groupTypeInputSchema = z.object({ name, defaultCapacity: capacity.nullable().default(null) }).strict();
export const groupInputSchema = z.object({ name, capacity, locationText: text, leaderName: text }).strict();
export const assignInputSchema = z.object({ attendeeId: z.string().min(1).max(64) }).strict();

export type GroupTypeInput = z.infer<typeof groupTypeInputSchema>;
export type GroupInput = z.infer<typeof groupInputSchema>;

export type GroupTypeView = { id: string; name: string; defaultCapacity: number | null };
export type GroupView = { id: string; groupTypeId: string; name: string; capacity: number; locationText: string; leaderName: string; memberCount: number };
export type AttendeeView = { id: string; personId: string; firstName: string; lastName: string; name: string; confirmationCode: string; attendeeType: string };
export type MembershipView = { id: string; groupTypeId: string; groupId: string; attendeeId: string; personId: string };
export type GroupsState = { types: GroupTypeView[]; groups: GroupView[]; attendees: AttendeeView[]; memberships: MembershipView[] };

export type RosterMember = { membershipId: string; attendee: AttendeeView; since: string };
export type HistoryEntry = { id: string; name: string; startedAt: string; startedBy: string; endedAt: string | null; endedBy: string | null; counted: boolean };
export type RosterView = {
  group: GroupView;
  type: GroupTypeView;
  /** The other groups of the same type, to move someone to. */
  otherGroups: GroupView[];
  members: RosterMember[];
  history: HistoryEntry[];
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

export function rosterCsv(view: RosterView) {
  return toCsv([
    ["Group type", "Group", "Location", "Leader", "Last name", "First name", "Attendee type", "Registration code"],
    ...view.members.map((member) => [
      view.type.name, view.group.name, view.group.locationText, view.group.leaderName,
      member.attendee.lastName, member.attendee.firstName, member.attendee.attendeeType, member.attendee.confirmationCode,
    ]),
  ]);
}
