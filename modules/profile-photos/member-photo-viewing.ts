import "server-only";

import { getPrisma } from "@/lib/prisma";
import { listActiveEventPermissionsForUser } from "@/modules/access/membership-repository";
import { getRosterAccessState } from "@/modules/club-rosters/access";
import { canRosterMemberHavePhoto, memberPhotoUrl, type MemberPhotoSubject } from "@/modules/profile-photos/member-photo-domain";

/** Who is asking: a staff user, a signed-in attendee account, or both (the two sessions stay separate, ADR 0003). */
export type MemberPhotoViewer = {
  staff?: { id: string; globalRole?: "SYSTEM_ADMIN" | null } | null;
  attendeeAccountId?: string | null;
};

/** Event permissions that already let staff see who a registered person is (the check-in desk and the registrations list). */
const EVENT_PERMISSIONS_THAT_SEE_PEOPLE = ["MANAGE_CHECK_IN", "MANAGE_REGISTRATION"] as const;

async function personIdsOf(subject: MemberPhotoSubject): Promise<string[]> {
  if (subject.kind === "account") {
    const links = await getPrisma().attendeeAccountPersonLink.findMany({ where: { accountId: subject.id }, select: { personId: true } });
    return links.map((link) => link.personId);
  }
  const member = await getPrisma().clubRosterMember.findUnique({ where: { id: subject.id }, select: { personId: true } });
  return member?.personId ? [member.personId] : [];
}

/** Staff who hold a people-seeing permission on an event where one of these people is registered. One bounded query each. */
async function staffSeesPeopleViaEvents(userId: string, personIds: string[]) {
  if (personIds.length === 0) return false;
  const rows = await getPrisma().registrationAttendee.findMany({
    where: { personId: { in: personIds } },
    select: { eventId: true },
    distinct: ["eventId"],
    take: 500,
  });
  if (rows.length === 0) return false;
  const permissions = await listActiveEventPermissionsForUser(userId, rows.map((row) => row.eventId));
  return [...permissions.values()].some((held) => EVENT_PERMISSIONS_THAT_SEE_PEOPLE.some((needed) => held.includes(needed)));
}

async function directorPhotosSwitchedOn() {
  const row = await getPrisma().platformSettings.findUnique({ where: { id: "platform" }, select: { clubMemberPhotosEnabled: true } });
  return row?.clubMemberPhotosEnabled === true;
}

/**
 * Who may see an adult's photo (#1640). Only places where the viewer already sees that person:
 * - the person's own account, or the account linked to the roster row's person;
 * - a system administrator;
 * - staff holding check-in or registration permission on an event where the person is registered;
 * - for a roster photo, a director or deputy of that club whose roster is unlocked (second step), or a staff member acting
 *   as that club's director (never another club's, never a registrar).
 * A roster photo is never served for a row that is not an active adult row, to anyone (system administrators included),
 * nor while the conference switch for director-added photos is off. Anyone else is treated as "no photo here".
 */
export async function canViewMemberPhoto(viewer: MemberPhotoViewer, subject: MemberPhotoSubject): Promise<boolean> {
  if (subject.kind === "account") {
    if (viewer.attendeeAccountId === subject.id) return true;
    if (viewer.staff?.globalRole === "SYSTEM_ADMIN") return true;
    if (viewer.staff) return staffSeesPeopleViaEvents(viewer.staff.id, await personIdsOf(subject));
    return false;
  }
  const member = await getPrisma().clubRosterMember.findUnique({
    where: { id: subject.id },
    select: { organizationId: true, personId: true, attendeeType: true, reportedAge: true, status: true, removedAt: true },
  });
  // Adults only, also on read, for every viewer: a row that is not an active adult row never serves a photo.
  if (!member || member.status !== "ACTIVE" || member.removedAt || !canRosterMemberHavePhoto(member)) return false;
  // Director-added photos are hidden (not deleted) while the switch is off.
  if (!(await directorPhotosSwitchedOn())) return false;
  if (viewer.staff?.globalRole === "SYSTEM_ADMIN") return true;
  if (viewer.attendeeAccountId && member.personId) {
    const own = await getPrisma().attendeeAccountPersonLink.count({ where: { accountId: viewer.attendeeAccountId, personId: member.personId } });
    if (own > 0) return true;
  }
  if (viewer.attendeeAccountId || viewer.staff) {
    // The roster's own gate (second step passed, role with team management) decides for directors and for a staff act-as director.
    const access = await getRosterAccessState(member.organizationId);
    if (access.state === "OPEN" && access.capabilities.manageTeam) {
      if (access.actor.kind === "ATTENDEE" && access.actor.accountId === viewer.attendeeAccountId) return true;
      if (access.actor.kind === "STAFF_ACTING" && access.actor.userId === viewer.staff?.id) return true;
    }
  }
  if (viewer.staff) return staffSeesPeopleViaEvents(viewer.staff.id, member.personId ? [member.personId] : []);
  return false;
}

/**
 * The photo to show for each person on a staff screen that already lists them (the check-in desk), or nothing. An
 * account's own photo wins over a photo a director added. Only adult roster rows are considered, and director-added photos only while the switch is on. Returns the thumbnail
 * URL by person id; the route checks the viewer again when the picture is fetched.
 */
export async function memberPhotoThumbUrlsByPerson(personIds: readonly string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return result;
  const prisma = getPrisma();
  const directorPhotosOn = await directorPhotosSwitchedOn();
  const [links, members, nonAdultRows] = await Promise.all([
    prisma.attendeeAccountPersonLink.findMany({
      where: { personId: { in: ids }, account: { memberProfilePhoto: { is: { storageKey: { not: null } } } } },
      select: { personId: true, accountId: true, account: { select: { memberProfilePhoto: { select: { uploadedAt: true } } } } },
    }),
    directorPhotosOn
      ? prisma.clubRosterMember.findMany({
        where: {
          personId: { in: ids },
          status: "ACTIVE",
          removedAt: null,
          attendeeType: { in: ["ADULT", "STAFF"] },
          memberProfilePhoto: { is: { storageKey: { not: null } } },
        },
        select: { personId: true, id: true, attendeeType: true, reportedAge: true, memberProfilePhoto: { select: { uploadedAt: true } } },
      })
      : Promise.resolve([]),
    // A person with an active youth or under-18 roster row never gets a photo on the desk, whichever account holds one.
    prisma.clubRosterMember.findMany({
      where: { personId: { in: ids }, status: "ACTIVE", removedAt: null },
      select: { personId: true, attendeeType: true, reportedAge: true },
    }),
  ]);
  const notAdult = new Set(nonAdultRows.filter((row) => !canRosterMemberHavePhoto(row)).flatMap((row) => (row.personId ? [row.personId] : [])));
  for (const member of members) {
    const uploadedAt = member.memberProfilePhoto?.uploadedAt;
    if (member.personId && uploadedAt && !notAdult.has(member.personId) && canRosterMemberHavePhoto(member)) {
      result.set(member.personId, memberPhotoUrl({ kind: "roster", id: member.id }, uploadedAt.getTime()));
    }
  }
  for (const link of links) {
    const uploadedAt = link.account.memberProfilePhoto?.uploadedAt;
    if (uploadedAt && !notAdult.has(link.personId)) result.set(link.personId, memberPhotoUrl({ kind: "account", id: link.accountId }, uploadedAt.getTime()));
  }
  return result;
}

/**
 * Which roster rows offer "Profile photo" to a director (#1640): none while the switch is off; otherwise the active adult
 * and staff rows whose person has no account (an account holder adds their own photo). Youth and underage rows are never listed.
 */
export async function rosterRowsOfferingPhoto(
  members: ReadonlyArray<{ id: string; attendeeType: string; status: string; personId?: string | null; reportedAge?: number | null }>,
  switchedOn: boolean,
): Promise<string[]> {
  if (!switchedOn) return [];
  const adults = members.filter((member) => member.status === "ACTIVE" && canRosterMemberHavePhoto(member));
  const personIds = adults.flatMap((member) => (member.personId ? [member.personId] : []));
  const withAccount = personIds.length === 0
    ? []
    : await getPrisma().attendeeAccountPersonLink.findMany({ where: { personId: { in: personIds } }, select: { personId: true } });
  const accountPersons = new Set(withAccount.map((link) => link.personId));
  return adults.filter((member) => !(member.personId && accountPersons.has(member.personId))).map((member) => member.id);
}
