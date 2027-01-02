import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { isSerializationFailure, pauseBeforeRetry } from "@/lib/prisma-errors";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  chooseLocationFirstMessage,
  classChangesClosedMessage,
  classChangesOpen,
  differentLocationMessage,
  eventHasActiveLocations,
  offeringSiteId,
  sessionVisibleAtLocation,
} from "@/modules/honors/locations";
import {
  consumesClassSeat,
  hasClassRequirements,
  countUnmetByChange,
  requirementGaps,
  requirementResolution,
  selectionProblem,
  type RequirementWaivers,
  type SelectableOffering,
} from "@/modules/honors/enrollment-domain";
import { effectiveClassLevel, pathfinderClassLevel, type ClubClassLevel } from "@/modules/club-rosters/domain";
import { completedHonorsByPerson } from "@/modules/honors/completed-honors";
import { compareOfferingRows, offeringHonorsSelect, summarizeOfferingHonors } from "@/modules/honors/offering-honors";
import { recordClassChanges } from "@/modules/honors/class-change-log";
import { picksByAttendeeId } from "@/modules/honors/registration-picks";
import { formatPersonName } from "@/lib/person-name";

/**
 * Honors Weekend class seats (#359). Every rule is checked here, inside one
 * serializable transaction that locks the affected classes, so a class can
 * never be overfilled however many directors save at once.
 */

export class ClassSelectionError extends Error {
  constructor(
    public readonly code:
      | "NOT_REGISTERED"
      | "DEADLINE_PASSED"
      | "ATTENDEE_NOT_FOUND"
      | "SELECTION_INVALID"
      | "LOCATION_REQUIRED"
      | "CLASS_FULL"
      | "CLUB_LIMIT_REACHED"
      | "SELECTION_CONFLICT"
      // The saved picks are not the ones the person was looking at when they made this save.
      | "SELECTIONS_CHANGED"
      // The class waitlist (#831).
      | "WAITLIST_NOT_NEEDED"
      | "ALREADY_WAITING"
      | "OFFER_NOT_FOUND"
      | "OFFER_EXPIRED",
    message: string,
  ) {
    super(message);
    this.name = "ClassSelectionError";
  }
}

export type Snapshot = { firstName?: string; lastName?: string; ageOnEventDate?: number | null; clubRosterMemberId?: string; temporaryAttendeeType?: "ADULT" | "YOUTH" | "UNDERAGE"; notPathfinder?: boolean };

/**
 * Whose seats these are (#650). A club holds seats as its club; a "Group"
 * registration has no club, so it is its own "club" for the per-club limit,
 * counted by its registration. A group is never recorded under an organization.
 */
export type SeatOwner = { kind: "club"; organizationId: string } | { kind: "group"; registrationId: string };

/**
 * What the class rules need to know about roster members (#832): the director-set
 * class level on the roster and which of `honorIds` (the event's prerequisite
 * honors) the member's honor record shows completed. Only the latest non-voided entry per honor counts (a completion later corrected to in progress doesn't).
 * Nothing else from the record is read.
 */
export async function loadMemberRequirements(client: Prisma.TransactionClient, memberIds: readonly string[], honorIds: readonly string[]) {
  const result = new Map<string, { classLevel: ClubClassLevel | null; completedHonorIds: string[] }>();
  if (memberIds.length === 0) return result;
  const members = await client.clubRosterMember.findMany({
    where: { id: { in: [...memberIds] } },
    select: { id: true, attendeeType: true, classLevel: true, isTlt: true, personId: true },
  });
  const personIds = members.map((member) => member.personId).filter((id): id is string => Boolean(id));
  const completedByPerson = await completedHonorsByPerson(client, personIds, honorIds);
  for (const member of members) {
    // A youth flagged TLT (#1851) meets a minimum of TLT or lower even with a blank class.
    result.set(member.id, { classLevel: pathfinderClassLevel(effectiveClassLevel(member)), completedHonorIds: member.personId ? [...(completedByPerson.get(member.personId) ?? [])] : [] });
  }
  return result;
}

/**
 * How many youth currently holding a seat in the class don't meet what an edit introduced (#832): the raised level, and
 * the added prerequisite honors, nothing already in force. They keep their seats. A count only, never names. A guest or
 * group person has no level or record, so counts as not meeting it.
 */
export async function countEnrolledYouthNotMeeting(
  client: Prisma.TransactionClient,
  offeringId: string,
  eventId: string,
  change: { raisedLevel: ClubClassLevel | null; addedPrerequisiteIds: readonly string[] },
) {
  const enrollments = await client.honorEnrollment.findMany({
    where: { offeringId, offering: { eventId }, consumesSeat: true, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } },
    select: { registrationAttendee: { select: { profileSnapshot: true } } },
  });
  const memberIds = enrollments
    .map((row) => (row.registrationAttendee.profileSnapshot as Snapshot).clubRosterMemberId)
    .filter((id): id is string => Boolean(id));
  const byMember = await loadMemberRequirements(client, memberIds, change.addedPrerequisiteIds);
  const people = enrollments.map((row) => {
    const memberId = (row.registrationAttendee.profileSnapshot as Snapshot).clubRosterMemberId;
    const known = memberId ? byMember.get(memberId) : undefined;
    return { classLevel: known?.classLevel ?? null, completedHonorIds: known?.completedHonorIds ?? [] };
  });
  return countUnmetByChange(people, { raisedLevel: change.raisedLevel, addedPrerequisites: change.addedPrerequisiteIds.map((id) => ({ id, name: "" })) });
}

/** Honors any class of the event requires first (#832). */
export async function eventPrerequisiteHonorIds(client: Prisma.TransactionClient, eventId: string) {
  const rows = await client.honorOfferingPrerequisite.findMany({ where: { offering: { eventId } }, select: { honorId: true }, distinct: ["honorId"] });
  return rows.map((row) => row.honorId);
}

const registrationForLoading = {
  id: true,
  status: true,
  locationId: true,
  location: { select: { id: true, name: true, firstDay: true, lastDay: true, registrationClosesOn: true } },
  attendees: {
    orderBy: { position: "asc" as const },
    select: { id: true, profileSnapshot: true },
  },
} satisfies Prisma.RegistrationSelect;

const eventForLoading = { id: true, isPublished: true, archivedAt: true, lifecycleState: true, endsAt: true, timezone: true, registrationOpensOn: true, registrationClosesOn: true, waitlistEnabled: true, honorWaitlistOfferHours: true } satisfies Prisma.EventSelect;

export async function loadRegistration(client: Prisma.TransactionClient, owner: SeatOwner, eventId: string) {
  // Class picking works on a club's one registration (#809: an event with several teams per club cannot have classes).
  const clubRegistration = owner.kind === "club"
    ? await client.clubEventRegistration.findUnique({
      where: { eventId_organizationId_teamKey: { eventId, organizationId: owner.organizationId, teamKey: "" } },
      select: { event: { select: eventForLoading }, registration: { select: registrationForLoading } },
    })
    : await client.groupEventRegistration.findFirst({
      where: { eventId, registrationId: owner.registrationId },
      select: { event: { select: eventForLoading }, registration: { select: registrationForLoading } },
    });
  if (!clubRegistration || !["SUBMITTED", "CONFIRMED"].includes(clubRegistration.registration.status)) {
    throw new ClassSelectionError(
      "NOT_REGISTERED",
      owner.kind === "club" ? "Register your club for this event before choosing classes." : "Register your group for this event before choosing classes.",
    );
  }
  const memberIds = clubRegistration.registration.attendees
    .map((attendee) => (attendee.profileSnapshot as Snapshot).clubRosterMemberId)
    .filter((id): id is string => Boolean(id));
  const members = await client.clubRosterMember.findMany({
    where: { id: { in: memberIds } },
    select: { id: true, attendeeType: true },
  });
  const typeByMember = new Map(members.map((member) => [member.id, member.attendeeType]));
  const requirementsByMember = memberIds.length > 0
    ? await loadMemberRequirements(client, memberIds, await eventPrerequisiteHonorIds(client, eventId))
    : new Map<string, { classLevel: ClubClassLevel | null; completedHonorIds: string[] }>();
  const attendees = clubRegistration.registration.attendees.map((attendee) => {
    const snapshot = attendee.profileSnapshot as Snapshot;
    const attendeeType = snapshot.clubRosterMemberId ? typeByMember.get(snapshot.clubRosterMemberId) ?? null : (snapshot.notPathfinder === true ? "UNDERAGE" : snapshot.temporaryAttendeeType) ?? null;
    return {
      id: attendee.id,
      firstName: snapshot.firstName ?? "",
      lastName: snapshot.lastName ?? "",
      ageOnEventDate: typeof snapshot.ageOnEventDate === "number" ? snapshot.ageOnEventDate : null,
      attendeeType,
      consumesSeat: consumesClassSeat(attendeeType),
      // Level and honor records come from the roster member; a guest or group person has none (#832).
      classLevel: snapshot.clubRosterMemberId ? requirementsByMember.get(snapshot.clubRosterMemberId)?.classLevel ?? null : null,
      completedHonorIds: snapshot.clubRosterMemberId ? requirementsByMember.get(snapshot.clubRosterMemberId)?.completedHonorIds ?? [] : [],
    };
  });
  // With active locations on the event, classes are per site, so the club must have picked one (#589).
  const eventHasLocations = await eventHasActiveLocations(client, eventId);
  return {
    event: clubRegistration.event,
    registrationId: clubRegistration.registration.id,
    location: clubRegistration.registration.location,
    locationRequired: eventHasLocations && !clubRegistration.registration.locationId,
    attendees,
  };
}

export async function loadOfferings(client: Prisma.TransactionClient, eventId: string) {
  const offerings = await client.honorOffering.findMany({
    where: { eventId },
    select: {
      id: true,
      span: true,
      sessionId: true,
      locationId: true,
      site: { select: { name: true } },
      capacity: true,
      minimumAge: true,
      minimumClassLevel: true,
      prerequisites: { select: { honor: { select: { id: true, name: true } } } },
      perClubLimit: true,
      teacherName: true,
      location: true,
      requirementNote: true,
      additionalCostCents: true,
      isActive: true,
      honors: offeringHonorsSelect,
      session: { select: { name: true, sortOrder: true, locationId: true, location: { select: { name: true } } } },
    },
  });
  // By the class's honor names in alphabetical order, so reordering a class's honors never moves it (#812).
  return [...offerings].sort(compareOfferingRows).map((offering) => {
    const taught = summarizeOfferingHonors(offering.honors);
    return {
    // The site comes from the session; an all-sessions class has its own (#589).
    siteId: offeringSiteId(offering),
    siteName: offering.span === "ALL_SESSIONS" ? offering.site?.name ?? null : offering.session?.location?.name ?? null,
    id: offering.id,
    // A class can teach several honors (#812): enrolling is enrolling in each, so the picker names them all.
    honorName: taught.honorName,
    honorCode: taught.honorCode,
    span: offering.span,
    sessionId: offering.sessionId,
    sessionName: offering.session?.name ?? null,
    sessionOrder: offering.session?.sortOrder ?? -1,
    capacity: offering.capacity,
    minimumAge: offering.minimumAge,
    minimumClassLevel: offering.minimumClassLevel,
    // Sorted by name so the picker reads the same every time (#832).
    prerequisiteHonors: offering.prerequisites.map((row) => row.honor).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    perClubLimit: offering.perClubLimit,
    teacherName: offering.teacherName,
    location: offering.location,
    requirementNote: offering.requirementNote,
    additionalCostCents: offering.additionalCostCents,
    isActive: offering.isActive,
    };
  });
}

/**
 * Seats held by active registrations; a cancelled club registration gives its seats back. A seat a system administrator placed
 * by hand into a class with no seat left (#962) is not counted: it sits on top of the class's seat limit, so the limit, the
 * waitlist and live offers behave as if it were not there. A hand placement that took a free seat counts like any other.
 */
export const seatHoldingEnrollment = { consumesSeat: true, adminPlacementOverCapacity: false, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } } satisfies Prisma.HonorEnrollmentWhereInput;

/** The seats one owner holds, for its per-club limit: a club's, or a group registration's own (#650). */
function ownerSeats(owner: SeatOwner | null): Prisma.HonorEnrollmentWhereInput {
  if (!owner) return { id: { in: [] } };
  return owner.kind === "club" ? { organizationId: owner.organizationId } : { registrationId: owner.registrationId };
}

/** Offers on a class waitlist that haven't run out (#831): each holds one seat for its youth until the director accepts or it passes on. */
export function liveWaitlistOffer(now: Date) {
  return { status: "OFFERED", offerExpiresAt: { gt: now }, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } } satisfies Prisma.HonorClassWaitlistEntryWhereInput;
}

/**
 * Live seat counts per class. `offeringIds` narrows the count to those classes: a save passes the classes it locked, so it
 * reads only their rows. Counting the whole event made every concurrent save read every other save's new seat, and the
 * database's serializable check then cancelled saves for unrelated classes and asked directors to save again (#2071).
 */
export async function seatCounts(client: Prisma.TransactionClient, eventId: string, owner: SeatOwner | null, now: Date, offeringIds?: readonly string[]) {
  const classes = offeringIds ? { offeringId: { in: [...offeringIds] } } : {};
  const [all, club, offers, clubOffers] = await Promise.all([
    client.honorEnrollment.groupBy({ by: ["offeringId"], where: { eventId, ...classes, ...seatHoldingEnrollment }, _count: { _all: true } }),
    client.honorEnrollment.groupBy({ by: ["offeringId"], where: { eventId, ...classes, ...ownerSeats(owner), ...seatHoldingEnrollment }, _count: { _all: true } }),
    client.honorClassWaitlistEntry.groupBy({ by: ["offeringId"], where: { eventId, ...classes, ...liveWaitlistOffer(now) }, _count: { _all: true } }),
    owner?.kind === "club"
      ? client.honorClassWaitlistEntry.groupBy({ by: ["offeringId"], where: { eventId, ...classes, organizationId: owner.organizationId, ...liveWaitlistOffer(now) }, _count: { _all: true } })
      : Promise.resolve([]),
  ]);
  return {
    /** Seats held by enrolled youth. */
    taken: new Map(all.map((row) => [row.offeringId, row._count._all])),
    /** This owner's seats only: waitlist spots and offers never count toward a per-club limit (#831). */
    clubTaken: new Map(club.map((row) => [row.offeringId, row._count._all])),
    /** Seats held back for live waitlist offers (#831); a class is full when seats plus these reach its capacity. */
    reserved: new Map(offers.map((row) => [row.offeringId, row._count._all])),
    /** This club's live offers: seats it is about to hold, so a direct pick can't use up the club's limit around them (#831). */
    clubReserved: new Map(clubOffers.map((row) => [row.offeringId, row._count._all])),
  };
}

/** What the director's class picker needs: who's going, classes with live seats, and current picks. */
export async function getClassSelectionWorkspace(organizationId: string, eventId: string, now = new Date()) {
  return getOwnerClassSelectionWorkspace({ kind: "club", organizationId }, eventId, now);
}

/** A "Group" registration's class picker (#650): the same workspace, for its own registration. */
export async function getGroupClassSelectionWorkspace(registrationId: string, eventId: string, now = new Date()) {
  return getOwnerClassSelectionWorkspace({ kind: "group", registrationId }, eventId, now);
}

async function getOwnerClassSelectionWorkspace(owner: SeatOwner, eventId: string, now: Date) {
  const prisma = getPrisma();
  const registration = await loadRegistration(prisma, owner, eventId);
  const locationId = registration.location?.id ?? null;
  const [allOfferings, counts, enrollments, allSessions] = await Promise.all([
    loadOfferings(prisma, eventId),
    seatCounts(prisma, eventId, owner, now),
    prisma.honorEnrollment.findMany({
      where: { registrationId: registration.registrationId },
      select: { registrationAttendeeId: true, offeringId: true },
    }),
    prisma.honorSession.findMany({ where: { eventId }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { name: "asc" }], select: { id: true, name: true, locationId: true, sortOrder: true, createdAt: true } }),
  ]);
  // Directors see only their site's sessions and classes, plus any with no site.
  // Before a site is picked they see none (#589).
  const sessions = registration.locationRequired ? [] : allSessions.filter((session) => sessionVisibleAtLocation(session.locationId, locationId));
  const offerings = registration.locationRequired ? [] : allOfferings.filter((offering) => sessionVisibleAtLocation(offering.siteId, locationId));
  // Picks at a class the club can't see (moved with a member transfer, say) stay out of the picker and out of the save.
  const visibleIds = new Set(offerings.map((offering) => offering.id));
  const selections: Record<string, string[]> = {};
  for (const enrollment of enrollments) {
    if (!visibleIds.has(enrollment.offeringId)) continue;
    (selections[enrollment.registrationAttendeeId] ??= []).push(enrollment.offeringId);
  }
  return {
    open: classChangesOpen(registration.event, registration.location, now),
    registrationClosesOn: registration.event.registrationClosesOn,
    location: registration.location,
    locationRequired: registration.locationRequired,
    locationMessage: registration.locationRequired ? chooseLocationFirstMessage : null,
    sessions,
    attendees: registration.attendees,
    offerings: offerings.map((offering) => ({
      ...offering,
      // A seat held for a live waitlist offer is not available to anyone else (#831).
      seatsTaken: (counts.taken.get(offering.id) ?? 0) + (counts.reserved.get(offering.id) ?? 0),
      clubSeatsTaken: counts.clubTaken.get(offering.id) ?? 0,
    })),
    selections,
    // This club's places on class waitlists and offers to accept (#831); a group registration has none.
    waitlist: owner.kind === "club"
      ? await (await import("@/modules/honors/waitlist-repository")).getClubWaitlistView(prisma, { organizationId: owner.organizationId, registrationId: registration.registrationId, event: registration.event, location: registration.location, now })
      : null,
  };
}

export type ClassSelectionWorkspace = Awaited<ReturnType<typeof getClassSelectionWorkspace>>;

/**
 * A lost conflict a retry resolves: a serialization failure or deadlock (the shared check also covers 40P01 and the raw-query
 * P2010 wrapping, #880), or the unique-index race of two saves creating the same seat (P2002).
 */
/**
 * Holds the registrations whose people a class change touches, before any class lock (#2071). A pick save runs at read
 * committed and changes the same row (see setOwnerClassSelections), so a serializable writer that locks it here, and whose
 * snapshot was taken before that save committed, is told to retry with fresh data instead of reading the save's people as they were.
 * FOR NO KEY UPDATE, not FOR UPDATE: it still lets other transactions insert rows that point at the registration.
 */
export async function lockRegistrationsForClassChange(tx: Prisma.TransactionClient, registrationIds: readonly string[]) {
  const ids = [...new Set(registrationIds)].sort();
  if (ids.length === 0) return;
  await tx.$executeRaw`SELECT id FROM "Registration" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR NO KEY UPDATE`;
}

/** A class a save had already checked changed before the save locked it (#2071): the save starts over with fresh classes. */
class ClassesChangedDuringSave extends Error {}

export function isRetryableSeatConflict(error: unknown) {
  return isSerializationFailure(error)
    || error instanceof ClassesChangedDuringSave
    || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002");
}

/**
 * Replaces the classes for the people in `selections` (others are left as
 * they are). Validates every rule, then takes seats and re-counts inside the
 * transaction; if anything is over, nothing is saved.
 */
/** Never an attendee account credited for a staff action (#442): `userId` (with `actAsId`) for a staff "act as" director. */
export type ClassSelectionActor = { accountId: string } | { userId: string; actAsId: string };

/**
 * How a save asks past a class's level or prerequisite-honor rules (#832), keyed
 * by registration attendee id. `confirmations`: the class ids the director
 * confirmed the person meets, for a missing level or honor record. `overrides`:
 * class id to the reason staff placed the person anyway; only staff acting as the
 * director may use them. Both are recorded on the enrollment and audited.
 */
export type RequirementWaiverInput = {
  confirmations?: Record<string, string[]>;
  overrides?: Record<string, Record<string, string>>;
};

export async function setClassSelections(
  organizationId: string,
  eventId: string,
  actor: ClassSelectionActor,
  selections: Record<string, string[]>,
  now = new Date(),
  waivers: RequirementWaiverInput = {},
  startedFrom?: PicksStartedFrom,
) {
  return setOwnerClassSelections({ kind: "club", organizationId }, eventId, actor, selections, now, waivers, startedFrom);
}

/**
 * The picks each person had when the page making a save last read them, by registration attendee id. A save from a page
 * passes it (empty when the page sent none), and is refused rather than replace picks that have changed since, or remove
 * any pick it did not say it saw. Left out only by the server's own callers, which act on what they have just read.
 */
export type PicksStartedFrom = Record<string, string[]>;

/** A pick left out of a save that keeps every pick that fits: who, which class, and why. */
type SkippedPick = { attendeeId: string; offeringId: string; message: string };

function samePicks(left: Iterable<string>, right: Iterable<string>) {
  const a = new Set(left);
  const b = new Set(right);
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/**
 * The contact of a "Group" registration changing its class picks (#650). The
 * contact is identified by their registration's private manage link, not an
 * account, so the audit names the registration and the contact's person id.
 */
export type GroupClassActor = { groupContactPersonId: string };

export async function setGroupClassSelections(
  registrationId: string,
  eventId: string,
  actor: GroupClassActor,
  selections: Record<string, string[]>,
  now = new Date(),
  startedFrom?: PicksStartedFrom,
) {
  // No director or roster stands behind a group's people, so nobody can confirm a level or honor record for them:
  // a class with a level or prerequisite is open to a group only when the person is shown to meet it (never today).
  // Staff override works only when acting as a club director, so there is no placement path for a group person yet (#832).
  return setOwnerClassSelections({ kind: "group", registrationId }, eventId, actor, selections, now, {}, startedFrom);
}

async function setOwnerClassSelections(
  owner: SeatOwner,
  eventId: string,
  actor: ClassSelectionActor | GroupClassActor,
  selections: Record<string, string[]>,
  now: Date,
  waivers: RequirementWaiverInput,
  startedFrom?: PicksStartedFrom,
  /**
   * Given, a pick that breaks a rule or has no seat is listed here and left out, and the rest are saved. Left out, any such
   * pick refuses the whole save. Only for adding picks to people who have none, as at registration.
   */
  skipped?: SkippedPick[],
) {
  const prisma = getPrisma();
  const overridesGiven = Object.values(waivers.overrides ?? {}).some((byClass) => Object.keys(byClass).length > 0);
  if (overridesGiven && !("userId" in actor)) {
    throw new ClassSelectionError("SELECTION_INVALID", "Only staff can place someone who doesn't meet a class requirement.");
  }
  for (let attempt = 0; ; attempt += 1) {
    // Offers the waitlist made in this save (#831), emailed once it commits.
    let waitlistMessageIds: string[] = [];
    // Joins and leaves logged for instructors (#1098); their right-away emails are kicked off once the save commits.
    let classChangesLogged: string[] = [];
    try {
      await prisma.$transaction(async (tx) => {
        waitlistMessageIds = [];
        classChangesLogged = [];
        if (skipped) skipped.length = 0;
        // One class change per registration at a time (#2071). The transaction runs at read committed, so this lock, not the
        // database's serializable check, keeps two changes for the same people from both passing the one-class-per-session
        // rule. It is a write that changes nothing. Writers that add a class for these people or move one they hold (staff
        // placement, waitlist join and accept, a registration move, a schedule-board move) lock this row first
        // (lockRegistrationsForClassChange); one running at serializable whose snapshot is older than this save's commit is
        // made to retry rather than act on the people as they were. Writers that only free a seat are kept in line by the
        // class lock below. Updating a non-key column still lets other rows point at it.
        if (owner.kind === "club") {
          await tx.$executeRaw`UPDATE "Registration" SET "updatedAt" = "updatedAt" WHERE id = (SELECT "registrationId" FROM "ClubEventRegistration" WHERE "eventId" = ${eventId} AND "organizationId" = ${owner.organizationId} AND "teamKey" = '')`;
        } else {
          await tx.$executeRaw`UPDATE "Registration" SET "updatedAt" = "updatedAt" WHERE id = ${owner.registrationId}`;
        }
        const registration = await loadRegistration(tx, owner, eventId);
        // The site's own close when it has one, else the event's: the same deadline the class waitlist uses (#831).
        if (!classChangesOpen(registration.event, registration.location, now)) {
          throw new ClassSelectionError("DEADLINE_PASSED", classChangesClosedMessage(registration.event, registration.location, now));
        }
        if (registration.locationRequired) {
          throw new ClassSelectionError("LOCATION_REQUIRED", chooseLocationFirstMessage);
        }
        const attendeesById = new Map(registration.attendees.map((attendee) => [attendee.id, attendee]));
        const allOfferings = await loadOfferings(tx, eventId);
        const registrationLocationId = registration.location?.id ?? null;
        // The server, not the screen, keeps a club to its own site's classes (#589).
        const offerings = allOfferings.filter((offering) => sessionVisibleAtLocation(offering.siteId, registrationLocationId));
        const otherSite = new Map(allOfferings.filter((offering) => !offerings.includes(offering)).map((offering) => [offering.id, offering]));
        const offeringsById = new Map<string, SelectableOffering & (typeof offerings)[number]>(offerings.map((offering) => [offering.id, offering]));
        const existing = await tx.honorEnrollment.findMany({
          where: { registrationId: registration.registrationId },
          select: { id: true, registrationAttendeeId: true, offeringId: true, adminPlacementReason: true },
        });

        const toCreate: Array<{ attendeeId: string; offeringId: string; consumesSeat: boolean; levelConfirmed: boolean; prerequisitesConfirmed: boolean; overrideReason: string | null }> = [];
        const toDelete: string[] = [];
        const droppedPlacementIds: string[] = [];
        // Classes that lose a seat in this save: their waitlists get the seat (#831).
        const freedOfferingIds = new Set<string>();
        for (const [attendeeId, offeringIds] of Object.entries(selections)) {
          const attendee = attendeesById.get(attendeeId);
          if (!attendee) throw new ClassSelectionError("ATTENDEE_NOT_FOUND", owner.kind === "club" ? "That person isn't on your club's registration." : "That person isn't on your group's registration.");
          // Only picks the club can see are replaced; a hidden pick is left as it is.
          const current = existing.filter((enrollment) => enrollment.registrationAttendeeId === attendeeId && offeringsById.has(enrollment.offeringId));
          const currentIds = new Set(current.map((enrollment) => enrollment.offeringId));
          // Already as asked (a repeat after a lost reply, say) is fine whatever the page started from.
          if (startedFrom && !samePicks(currentIds, offeringIds)) {
            // Only the classes this registration can see are compared; a pick at another site is not part of either side.
            const seen = startedFrom[attendeeId]?.filter((id) => offeringsById.has(id));
            if (seen ? !samePicks(currentIds, seen) : [...currentIds].some((id) => !offeringIds.includes(id))) {
              throw new ClassSelectionError(
                "SELECTIONS_CHANGED",
                seen
                  ? `Classes for ${formatPersonName(attendee)} changed since you opened this page, so nothing was saved. Check what is saved now, then choose again.`
                  : "This page is out of date, so nothing was saved. Reload the page, then choose again.",
              );
            }
          }
          const attendeeWaivers: RequirementWaivers = {
            confirmed: new Set(waivers.confirmations?.[attendeeId] ?? []),
            overrides: new Map(Object.entries(waivers.overrides?.[attendeeId] ?? {})),
          };
          // Picks that can't stand are listed and left out, one at a time, so the others are still saved.
          let wantedIds = offeringIds;
          if (skipped) {
            wantedIds = [];
            for (const offeringId of offeringIds) {
              const elsewhere = otherSite.get(offeringId);
              const problem = elsewhere
                ? differentLocationMessage(elsewhere.honorName, registration.location?.name ?? null)
                : selectionProblem(attendee, [...wantedIds, offeringId], offeringsById, currentIds, attendeeWaivers);
              if (problem) skipped.push({ attendeeId, offeringId, message: `${formatPersonName(attendee)}, ${elsewhere?.honorName ?? offeringsById.get(offeringId)?.honorName ?? "a class"}: ${problem}` });
              else wantedIds.push(offeringId);
            }
          }
          const wrongSite = wantedIds.map((id) => otherSite.get(id)).find(Boolean);
          if (wrongSite) {
            throw new ClassSelectionError(
              "SELECTION_INVALID",
              `${formatPersonName(attendee)}: ${differentLocationMessage(wrongSite.honorName, registration.location?.name ?? null)}`.trim(),
            );
          }
          const problem = selectionProblem(attendee, wantedIds, offeringsById, currentIds, attendeeWaivers);
          if (problem) {
            throw new ClassSelectionError("SELECTION_INVALID", `${formatPersonName(attendee)}: ${problem}`.trim());
          }
          const wanted = new Set(wantedIds);
          const dropped = current.filter((enrollment) => !wanted.has(enrollment.offeringId));
          toDelete.push(...dropped.map((enrollment) => enrollment.id));
          // A seat a system administrator placed by hand (#962) is dropped like any pick when the director's list leaves it out; the audit names it.
          droppedPlacementIds.push(...dropped.filter((enrollment) => enrollment.adminPlacementReason !== null).map((enrollment) => enrollment.id));
          for (const enrollment of dropped) freedOfferingIds.add(enrollment.offeringId);
          for (const offeringId of wantedIds) {
            if (currentIds.has(offeringId)) continue;
            // How the person got past a level or prerequisite rule, if they did, is recorded with the seat (#832).
            const resolution = requirementResolution(attendee, offeringsById.get(offeringId)!, attendeeWaivers);
            toCreate.push({
              attendeeId,
              offeringId,
              consumesSeat: attendee.consumesSeat,
              levelConfirmed: resolution.levelConfirmed,
              prerequisitesConfirmed: resolution.prerequisitesConfirmed,
              overrideReason: resolution.overrideReason,
            });
          }
        }

        const gaining = [...new Set(toCreate.filter((row) => row.consumesSeat).map((row) => row.offeringId))].sort();
        // This club's places on class waitlists (#831): a seat opened or a class picked here can change who is offered what.
        const openEntries = owner.kind === "club"
          ? await tx.honorClassWaitlistEntry.findMany({
            where: { registrationId: registration.registrationId, status: { in: ["WAITING", "OFFERED"] } },
            select: { id: true, registrationAttendeeId: true, offeringId: true, status: true },
          })
          : [];
        // Lock every class this save gains, frees or has a waitlist place in, in one fixed order, so concurrent
        // saves for the same class queue up instead of both reading "one left", and a waitlist offer can't be
        // made against a seat another save is taking.
        const lockIds = [...new Set([...gaining, ...freedOfferingIds, ...openEntries.map((entry) => entry.offeringId)])].sort();
        // The limits are read under the lock, so a staff change to a class's size can't slip in between (#2071).
        const lockedLimits = new Map<string, { capacity: number; perClubLimit: number | null }>();
        if (lockIds.length > 0) {
          const locked = await tx.$queryRaw<Array<{ id: string; capacity: number; perClubLimit: number | null; span: string; sessionId: string | null; isActive: boolean; siteId: string | null }>>`
            SELECT o.id, o.capacity, o."perClubLimit", o.span::text AS span, o."sessionId", o."isActive",
              CASE WHEN o.span = 'ALL_SESSIONS' THEN o."locationId" ELSE s."locationId" END AS "siteId"
            FROM "HonorOffering" o LEFT JOIN "HonorSession" s ON s.id = o."sessionId"
            WHERE o.id IN (${Prisma.join(lockIds)}) ORDER BY o.id FOR UPDATE OF o`;
          // Staff deleted, moved, re-spanned, turned off or changed the site of a class this save checked before the lock:
          // check again from the start rather than save against the class as it was.
          if (locked.length !== lockIds.length) throw new ClassesChangedDuringSave();
          for (const row of locked) {
            lockedLimits.set(row.id, { capacity: row.capacity, perClubLimit: row.perClubLimit });
            const seen = offeringsById.get(row.id);
            if (seen && (seen.span !== row.span || seen.sessionId !== row.sessionId || seen.isActive !== row.isActive || seen.siteId !== row.siteId)) {
              throw new ClassesChangedDuringSave();
            }
          }
          // Touching the locked classes makes any other seat change for them that runs at serializable, and started
          // before this save commits (a staff placement, a waitlist accept, restored seats), fail and retry with fresh
          // counts instead of counting from before this save. Every one of them locks the class first, like this.
          await tx.$executeRaw`UPDATE "HonorOffering" SET "updatedAt" = "updatedAt" WHERE id IN (${Prisma.join(lockIds)})`;
        }
        // A class with a line gives its free seats to the line first, so a direct pick never jumps ahead of it:
        // offers that ran out lapse and their seats go to the next youth (#831). The person's own live offer still holds its seat here.
        // Only classes that have a line need any of this, so a save with no waitlist involved does no extra work.
        const lines = lockIds.length > 0
          ? new Set((await tx.honorClassWaitlistEntry.findMany({
            where: { offeringId: { in: lockIds }, status: { in: ["WAITING", "OFFERED"] } },
            select: { offeringId: true },
            distinct: ["offeringId"],
          })).map((row) => row.offeringId))
          : new Set<string>();
        const waitlistModule = lines.size > 0 ? await import("@/modules/honors/waitlist-repository") : null;
        const gainingWithLine = gaining.filter((id) => lines.has(id));
        // Picking a class the person is waiting on, or holds an offer for, settles that place (#831). Such a place keeps its turn
        // in the line but is not offered and emailed a seat the same save takes for it.
        let takenEntries = openEntries.filter((entry) => toCreate.some((row) => row.attendeeId === entry.registrationAttendeeId && row.offeringId === entry.offeringId));
        if (waitlistModule && gainingWithLine.length > 0) {
          waitlistMessageIds.push(...(await waitlistModule.promoteClassWaitlists(tx, eventId, gainingWithLine, now, new Set(takenEntries.map((entry) => entry.id)))).messageIds);
        }
        if (skipped && gaining.length > 0) {
          // Seats go in the order picked, counted under the class locks; a pick with no seat left is listed and left out.
          const before = await seatCounts(tx, eventId, owner, now, gaining);
          const taken = new Map(gaining.map((id) => [id, (before.taken.get(id) ?? 0) + (before.reserved.get(id) ?? 0)]));
          const ownerTaken = new Map(gaining.map((id) => [id, (before.clubTaken.get(id) ?? 0) + (before.clubReserved.get(id) ?? 0)]));
          const kept = toCreate.filter((row) => {
            if (!row.consumesSeat) return true;
            const offering = { ...offeringsById.get(row.offeringId)!, ...lockedLimits.get(row.offeringId) };
            const who = `${formatPersonName(attendeesById.get(row.attendeeId)!)}, ${offering.honorName}`;
            const reason = taken.get(row.offeringId)! >= offering.capacity
              ? "the class is full."
              : offering.perClubLimit !== null && ownerTaken.get(row.offeringId)! >= offering.perClubLimit
                ? `the class allows ${offering.perClubLimit} youth per ${owner.kind === "club" ? "club" : "group"}.`
                : null;
            if (reason) {
              skipped.push({ attendeeId: row.attendeeId, offeringId: row.offeringId, message: `${who}: ${reason}` });
              return false;
            }
            taken.set(row.offeringId, taken.get(row.offeringId)! + 1);
            ownerTaken.set(row.offeringId, ownerTaken.get(row.offeringId)! + 1);
            return true;
          });
          toCreate.splice(0, toCreate.length, ...kept);
          takenEntries = takenEntries.filter((entry) => kept.some((row) => row.attendeeId === entry.registrationAttendeeId && row.offeringId === entry.offeringId));
        }
        if (takenEntries.length > 0) {
          await tx.honorClassWaitlistEntry.updateMany({
            where: { id: { in: takenEntries.map((entry) => entry.id) }, status: { in: ["WAITING", "OFFERED"] } },
            data: { status: "ACCEPTED", resolvedAt: now, resolution: "Took a seat in the class" },
          });
        }
        // The log row is written in this transaction, before the picks go: it reads them (#1098). Only a row is written here; nothing is sent.
        if (toDelete.length > 0) classChangesLogged.push(...(await recordClassChanges(tx, toDelete, "LEFT", now)));
        if (toDelete.length > 0) await tx.honorEnrollment.deleteMany({ where: { id: { in: toDelete } } });
        if (toCreate.length > 0) {
          const created = await tx.honorEnrollment.createManyAndReturn({
            select: { id: true },
            data: toCreate.map((row) => ({
              eventId,
              offeringId: row.offeringId,
              registrationId: registration.registrationId,
              registrationAttendeeId: row.attendeeId,
              // A group's seats name no club (#650).
              organizationId: owner.kind === "club" ? owner.organizationId : null,
              consumesSeat: row.consumesSeat,
              levelConfirmedByDirector: row.levelConfirmed,
              prerequisitesConfirmedByDirector: row.prerequisitesConfirmed,
              requirementOverrideReason: row.overrideReason,
              requirementOverriddenByUserId: row.overrideReason && "userId" in actor ? actor.userId : null,
            })),
          });
          classChangesLogged.push(...(await recordClassChanges(tx, created.map((row) => row.id), "JOINED", now)));
        }

        // An offer held for someone else keeps its seat: it counts with the seats taken (#831).
        // Only the classes this save gains are checked, and only they are counted (#2071): they are locked above.
        const counts = await seatCounts(tx, eventId, owner, now, gaining);
        // A class whose picks were all left out gains nothing, so there is nothing to check for it.
        for (const offeringId of gaining.filter((id) => toCreate.some((row) => row.offeringId === id))) {
          const offering = { ...offeringsById.get(offeringId)!, ...lockedLimits.get(offeringId) };
          if ((counts.taken.get(offeringId) ?? 0) + (counts.reserved.get(offeringId) ?? 0) > offering.capacity) {
            throw new ClassSelectionError("CLASS_FULL", `${offering.honorName} is full. Choose another class.`);
          }
          if (offering.perClubLimit !== null && (counts.clubTaken.get(offeringId) ?? 0) + (counts.clubReserved.get(offeringId) ?? 0) > offering.perClubLimit) {
            throw new ClassSelectionError(
              "CLUB_LIMIT_REACHED",
              `${offering.honorName} allows ${offering.perClubLimit} youth per ${owner.kind === "club" ? "club" : "group"}.`,
            );
          }
        }

        // Seats this save freed go to the next youth in line, and an offer this club's youth can no longer take
        // (they now hold a class in that session) passes on (#831). Same transaction, so nothing can be overfilled.
        if (waitlistModule) {
          waitlistMessageIds.push(...(await waitlistModule.settleWaitlistAfterSave(tx, {
            eventId,
            registrationId: registration.registrationId,
            freedOfferingIds: [...freedOfferingIds],
            now,
          })).messageIds);
        }

        await writeAuditLog({
          eventId,
          ...("userId" in actor ? { actorUserId: actor.userId } : {}),
          action: "HONOR_CLASSES_UPDATED",
          entityType: "Registration",
          entityId: registration.registrationId,
          summary: owner.kind === "club" ? "A club director updated class choices." : "A group contact updated class choices.",
          metadata: {
            ...(owner.kind === "club" ? { organizationId: owner.organizationId } : { group: true }),
            ...("accountId" in actor
              ? { actorAttendeeAccountId: actor.accountId }
              : "groupContactPersonId" in actor ? { groupContactPersonId: actor.groupContactPersonId } : { actAsId: actor.actAsId }),
            added: toCreate.length,
            removed: toDelete.length,
            ...(droppedPlacementIds.length > 0 ? { droppedAdminPlacementEnrollmentIds: droppedPlacementIds } : {}),
            people: Object.keys(selections).length,
            // Director confirmations of a missing class level or honor record, by person and class (#832).
            ...(toCreate.some((row) => row.levelConfirmed || row.prerequisitesConfirmed)
              ? {
                requirementsConfirmed: toCreate
                  .filter((row) => row.levelConfirmed || row.prerequisitesConfirmed)
                  .map((row) => ({ registrationAttendeeId: row.attendeeId, offeringId: row.offeringId, level: row.levelConfirmed, prerequisites: row.prerequisitesConfirmed })),
              }
              : {}),
          },
        }, tx);
        // Each placement past a rule by staff gets its own entry with the reason (#832).
        for (const row of toCreate.filter((candidate) => candidate.overrideReason)) {
          await writeAuditLog({
            eventId,
            ...("userId" in actor ? { actorUserId: actor.userId } : {}),
            action: "HONOR_CLASS_REQUIREMENT_OVERRIDDEN",
            entityType: "Registration",
            entityId: registration.registrationId,
            summary: "Staff placed someone in a class without meeting its class level or prerequisite honors.",
            metadata: {
              ...(owner.kind === "club" ? { organizationId: owner.organizationId } : { group: true }),
              ...("actAsId" in actor ? { actAsId: actor.actAsId } : {}),
              registrationAttendeeId: row.attendeeId,
              offeringId: row.offeringId,
              reason: row.overrideReason,
              unmet: requirementGaps(attendeesById.get(row.attendeeId)!, offeringsById.get(row.offeringId)!).map((gap) => gap.kind),
            },
          }, tx);
        }
        // Read committed (#2071): each statement sees seats other saves have committed, and the locks above keep two saves
        // for the same class, or for the same registration, in line. At serializable, saves for different classes
        // cancelled each other and directors were asked to save again on nearly half of saves during a rush.
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      // The offer emails go out after the save commits, one to each director; a failure leaves them queued (#831).
      if (waitlistMessageIds.length > 0) await (await import("@/modules/honors/waitlist-repository")).deliverWaitlistOfferMessages(waitlistMessageIds);
      await (await import("@/modules/honors/class-change-emails")).kickClassChangeEmails(classChangesLogged);
      return getOwnerClassSelectionWorkspace(owner, eventId, now);
    } catch (error) {
      if (!isRetryableSeatConflict(error)) throw error;
      if (attempt === 3) {
        throw new ClassSelectionError("SELECTION_CONFLICT", "Several people were choosing classes at once. Please save again.");
      }
      await pauseBeforeRetry(attempt);
    }
  }
}

/**
 * What the honors step of a club registration needs before anything is
 * saved (#618): every active class with its site and live seats. The screen
 * narrows it to the site the club picks with `offeringsAtLocation`; the
 * server narrows it again on save (`setClassSelections`), so this is guidance.
 */
export async function getRegistrationHonorsCatalog(
  organizationId: string | null,
  eventId: string,
  /**
   * The site, when the server already knows it (a single-site event, or none):
   * only that site's classes, and those with no site, are sent. Left out, every
   * site's classes are sent and the screen narrows them once a site is picked.
   */
  knownLocationId?: string | null,
) {
  const prisma = getPrisma();
  const [offerings, counts, sessions] = await Promise.all([
    loadOfferings(prisma, eventId),
    // A group not yet registered holds no seats, so it has no club count (#650).
    seatCounts(prisma, eventId, organizationId ? { kind: "club", organizationId } : null, new Date()),
    prisma.honorSession.findMany({
      where: { eventId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { name: "asc" }],
      select: { id: true, name: true, locationId: true, sortOrder: true, createdAt: true },
    }),
  ]);
  const visible = (siteId: string | null) => knownLocationId === undefined || sessionVisibleAtLocation(siteId, knownLocationId);
  // The club's roster levels and completed prerequisite honors, so the registration step can show what a class asks of
  // each person (#832). Only when some class asks anything; the server checks again when the picks are saved.
  const prerequisiteHonorIds = [...new Set(offerings.filter((offering) => offering.isActive).flatMap((offering) => offering.prerequisiteHonors.map((honor) => honor.id)))];
  const anyRequirement = offerings.some((offering) => offering.isActive && hasClassRequirements(offering));
  const memberRequirements: Record<string, { classLevel: ClubClassLevel | null; completedHonorIds: string[] }> = {};
  if (organizationId && anyRequirement) {
    const rosterIds = (await prisma.clubRosterMember.findMany({ where: { organizationId, status: "ACTIVE" }, select: { id: true } })).map((member) => member.id);
    for (const [memberId, value] of await loadMemberRequirements(prisma, rosterIds, prerequisiteHonorIds)) memberRequirements[memberId] = value;
  }
  return {
    memberRequirements,
    sessions: sessions.filter((session) => visible(session.locationId)),
    offerings: offerings
      .filter((offering) => offering.isActive && visible(offering.siteId))
      .map((offering) => ({
        ...offering,
        seatsTaken: (counts.taken.get(offering.id) ?? 0) + (counts.reserved.get(offering.id) ?? 0),
        clubSeatsTaken: counts.clubTaken.get(offering.id) ?? 0,
      })),
  };
}

/**
 * The class picker's workspace, or null while the club has no seated
 * registration (none yet, waitlisted, or cancelled), so a page can call it for
 * any registration without crashing (#618).
 */
export async function getClassSelectionWorkspaceIfRegistered(organizationId: string, eventId: string, now = new Date()) {
  try {
    return await getClassSelectionWorkspace(organizationId, eventId, now);
  } catch (error) {
    if (error instanceof ClassSelectionError && error.code === "NOT_REGISTERED") return null;
    throw error;
  }
}

export type RegistrationHonorsCatalog = Awaited<ReturnType<typeof getRegistrationHonorsCatalog>>;

/** The registration as the event form's picks refer to it, or a refusal when there is none. */
async function mapRegistrationPicks(owner: SeatOwner, eventId: string, picks: Record<string, string[]>, confirmations: Record<string, string[]> = {}) {
  const select = { registrationId: true, registration: { select: { attendees: { orderBy: { position: "asc" as const }, select: { id: true, profileSnapshot: true } } } } };
  const found = owner.kind === "club"
    ? await getPrisma().clubEventRegistration.findUnique({ where: { eventId_organizationId_teamKey: { eventId, organizationId: owner.organizationId, teamKey: "" } }, select })
    : await getPrisma().groupEventRegistration.findFirst({ where: { registrationId: owner.registrationId, eventId }, select: { ...select, billingPersonId: true } });
  if (!found) throw new ClassSelectionError("NOT_REGISTERED", `Register your ${owner.kind} for this event before choosing classes.`);
  const attendees = found.registration.attendees.map((attendee) => {
    const snapshot = attendee.profileSnapshot as Snapshot & { clubGuestId?: string; groupAttendeeId?: string };
    return { id: attendee.id, firstName: snapshot.firstName ?? "", lastName: snapshot.lastName ?? "", clubRosterMemberId: snapshot.clubRosterMemberId ?? null, clubGuestId: snapshot.clubGuestId ?? null, groupAttendeeId: snapshot.groupAttendeeId ?? null };
  });
  return {
    registrationId: found.registrationId,
    billingPersonId: (found as { billingPersonId?: string }).billingPersonId ?? null,
    attendees,
    ...picksByAttendeeId(picks, attendees),
    confirmations: picksByAttendeeId(confirmations, attendees).mapped,
  };
}

const unknownPersonMessage = (owner: SeatOwner) => `Someone you picked classes for isn't on your ${owner.kind}'s registration.`;
/** Where the registrant chooses again: a club's event page, or a group contact's own registration page. */
const chooseAgainAt = (owner: SeatOwner) => (owner.kind === "club" ? "under Classes below" : "from your registration page");

/**
 * Saves the classes picked while registering, right after the registration commits. The picks arrive keyed by the event
 * form's client ids; they are mapped to the saved attendees and saved under the same seat locks, per-owner limits, site,
 * age and one-per-session rules as every other save, except that a pick that does not fit is left out and reported while
 * the rest are saved. Returns how many classes were saved, and what was not.
 */
async function saveOwnerRegistrationPicks(
  owner: SeatOwner,
  eventId: string,
  actor: ClassSelectionActor | null,
  picks: Record<string, string[]>,
  now: Date,
  confirmations: Record<string, string[]> = {},
): Promise<{ saved: number; error?: string }> {
  if (Object.values(picks).every((ids) => ids.length === 0)) return { saved: 0 };
  const { mapped, unknown, billingPersonId, confirmations: mappedConfirmations } = await mapRegistrationPicks(owner, eventId, picks, confirmations);
  const skipped: SkippedPick[] = [];
  // A group has no account: its contact, named on the registration, is who is recorded.
  await setOwnerClassSelections(owner, eventId, actor ?? { groupContactPersonId: billingPersonId! }, mapped, now, { confirmations: mappedConfirmations }, undefined, skipped);
  const saved = Object.values(mapped).reduce((total, ids) => total + ids.length, 0) - skipped.length;
  const problems = [...skipped.map((pick) => pick.message), ...(unknown.length > 0 ? [unknownPersonMessage(owner)] : [])];
  if (problems.length === 0) return { saved };
  return { saved, error: `Your registration is saved, but not every class was. Not saved: ${problems.join(" ")} Choose again ${chooseAgainAt(owner)}.` };
}

/**
 * For a repeat of an earlier submission, which saves nothing: says which of the
 * requested picks are not on the registration now, or null when all of them are.
 */
async function checkOwnerRegistrationPicks(owner: SeatOwner, eventId: string, picks: Record<string, string[]>) {
  if (Object.values(picks).every((ids) => ids.length === 0)) return null;
  const prisma = getPrisma();
  const { registrationId, attendees, mapped, unknown } = await mapRegistrationPicks(owner, eventId, picks);
  const enrollments = await prisma.honorEnrollment.findMany({ where: { registrationId }, select: { registrationAttendeeId: true, offeringId: true } });
  const held = new Set(enrollments.map((row) => `${row.registrationAttendeeId}:${row.offeringId}`));
  const requested = Object.entries(mapped).flatMap(([attendeeId, ids]) => ids.map((offeringId) => ({ attendeeId, offeringId })));
  const missing = requested.filter((pick) => !held.has(`${pick.attendeeId}:${pick.offeringId}`));
  if (missing.length === 0 && unknown.length === 0) return null;
  const classNames = new Map((await loadOfferings(prisma, eventId)).map((offering) => [offering.id, offering.honorName]));
  const people = new Map(attendees.map((attendee) => [attendee.id, attendee]));
  const problems = [
    ...missing.map((pick) => `${formatPersonName(people.get(pick.attendeeId)!)}, ${classNames.get(pick.offeringId) ?? "a class"}.`),
    ...(unknown.length > 0 ? [unknownPersonMessage(owner)] : []),
  ];
  return { saved: requested.length - missing.length, error: `Your registration is saved. These classes you picked aren't on it now: ${problems.join(" ")} You can check them ${chooseAgainAt(owner)}.` };
}

/** A club's registration-time save (#618). */
export async function saveRegistrationHonorPicks(
  organizationId: string,
  eventId: string,
  actor: ClassSelectionActor,
  picks: Record<string, string[]>,
  now = new Date(),
  /** Classes the director confirmed the person meets, keyed like `picks` (#832). Staff overrides aren't taken at registration. */
  confirmations: Record<string, string[]> = {},
) {
  return saveOwnerRegistrationPicks({ kind: "club", organizationId }, eventId, actor, picks, now, confirmations);
}

export async function checkRegistrationHonorPicks(organizationId: string, eventId: string, picks: Record<string, string[]>) {
  return checkOwnerRegistrationPicks({ kind: "club", organizationId }, eventId, picks);
}

/** A "Group" registration's registration-time save (#650): the same save and report, with no one to confirm a requirement. */
export async function saveGroupRegistrationHonorPicks(registrationId: string, eventId: string, picks: Record<string, string[]>, now = new Date()) {
  return saveOwnerRegistrationPicks({ kind: "group", registrationId }, eventId, null, picks, now);
}

export async function checkGroupRegistrationHonorPicks(registrationId: string, eventId: string, picks: Record<string, string[]>) {
  return checkOwnerRegistrationPicks({ kind: "group", registrationId }, eventId, picks);
}
