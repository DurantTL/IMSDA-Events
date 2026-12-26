import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { hasActiveClubsAdministratorGrant } from "@/modules/access/club-event-access";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import { rosterAgeOn } from "@/modules/club-teachers/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { staffSearchTerms, staffSearchTermsAllowed } from "@/modules/staff-search/domain";

/**
 * Club staff an event administrator can link as an instructor. Adults and staff on this club year's roster only, never
 * youth. A system administrator or Clubs Administrator searches every club; anyone else only the clubs registered for
 * this event. Results carry a name, club and role, never an address or other contact detail.
 */

export type InstructorViewer = { id: string; globalRole?: string | null };
export type InstructorCandidateScope = "ALL_CLUBS" | "EVENT_CLUBS";
export type InstructorCandidate = { memberId: string; name: string; clubName: string; role: string; hasEmail: boolean };
export type InstructorCandidateResult = { scope: InstructorCandidateScope; candidates: InstructorCandidate[]; more: boolean };

const RESULT_LIMIT = 20;

export async function instructorCandidateScope(viewer: InstructorViewer): Promise<InstructorCandidateScope> {
  if (viewer.globalRole === "SYSTEM_ADMIN") return "ALL_CLUBS";
  return (await hasActiveClubsAdministratorGrant(viewer.id)) ? "ALL_CLUBS" : "EVENT_CLUBS";
}

/** The roster rows this viewer may link on this event, as one filter used by both the search and the pick itself. */
function candidateWhere(event: { id: string; startsAt: Date }, scope: InstructorCandidateScope): Prisma.ClubRosterMemberWhereInput {
  const registered: Prisma.OrganizationWhereInput = {
    eventRegistrations: { some: { eventId: event.id, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } } },
  };
  return {
    clubYear: clubYearFor(event.startsAt),
    status: "ACTIVE",
    attendeeType: { in: ["ADULT", "STAFF"] },
    personId: { not: null },
    // "Every club" is the conference's clubs, plus a visiting club only where it registered for this event.
    organization: scope === "ALL_CLUBS" ? { OR: [conferenceClubWhere(), registered] } : registered,
  };
}

const candidateSelect = {
  id: true,
  attendeeType: true,
  role: true,
  personId: true,
  sealedBirthDate: true,
  reportedAge: true,
  organization: { select: { name: true } },
  person: { select: { firstName: true, lastName: true, normalizedEmail: true } },
  contact: { select: { email: true } },
} satisfies Prisma.ClubRosterMemberSelect;

type CandidateRow = Prisma.ClubRosterMemberGetPayload<{ select: typeof candidateSelect }>;

/** The address on the club record: the member's own contact email, else the person's. */
function emailOnFile(row: CandidateRow) {
  return (row.contact?.email || row.person?.normalizedEmail || "").trim().toLowerCase();
}

/**
 * Instructors are adults. A known age under 18 rules anyone out. Staff can be 16, so staff also need a known age
 * (a birth date that can be read, or a reported age); the Adult roster type is 18 or older by its own rule.
 */
function isAdult(row: CandidateRow, eventDate: string) {
  let age: number | null = null;
  try {
    if (!row.sealedBirthDate || !openBirthDateOrLocked(row.sealedBirthDate).locked) age = rosterAgeOn(row, eventDate);
  } catch {
    // A birth date that can't be read at all is an unknown age, never a failed search.
  }
  return age === null ? row.attendeeType === "ADULT" : age >= 18;
}

/**
 * Whether the address on a club record is also someone else's: another roster member's contact email, or the sign-in
 * of an account linked to a different person. Such an address is not used; staff type the instructor's own.
 */
async function sharedAddress(tx: Prisma.TransactionClient, email: string, personId: string) {
  const [contacts, accounts] = await Promise.all([
    tx.clubRosterMemberContact.count({
      // Adults only: a child's row listing a parent's address is expected, not a shared inbox.
      where: { email: { equals: email, mode: "insensitive" }, rosterMember: { attendeeType: { in: ["ADULT", "STAFF"] }, OR: [{ personId: null }, { personId: { not: personId } }] } },
    }),
    tx.attendeeAccount.count({
      where: { email: { equals: email, mode: "insensitive" }, personLink: { is: { personId: { not: personId } } } },
    }),
  ]);
  return contacts + accounts > 0;
}

async function eventForCandidates(client: Prisma.TransactionClient, eventId: string) {
  return client.event.findUnique({ where: { id: eventId }, select: { id: true, startsAt: true, timezone: true } });
}

export async function searchInstructorCandidates(eventId: string, viewer: InstructorViewer, rawQuery: string): Promise<InstructorCandidateResult> {
  const scope = await instructorCandidateScope(viewer);
  const terms = staffSearchTerms(rawQuery.slice(0, 100));
  const prisma = getPrisma();
  const event = await eventForCandidates(prisma, eventId);
  if (!event || !staffSearchTermsAllowed(terms)) return { scope, candidates: [], more: false };
  const rows = await prisma.clubRosterMember.findMany({
    where: {
      AND: [
        candidateWhere(event, scope),
        ...terms.map((term): Prisma.ClubRosterMemberWhereInput => {
          const contains = { contains: term, mode: "insensitive" };
          return { person: { is: { anonymizedAt: null, OR: [{ firstName: contains as Prisma.StringFilter }, { lastName: contains as Prisma.StringFilter }] } } };
        }),
      ],
    },
    orderBy: [{ person: { lastName: "asc" } }, { person: { firstName: "asc" } }, { id: "asc" }],
    take: RESULT_LIMIT + 1,
    select: candidateSelect,
  });
  const eventDate = calendarDateInEventTimeZone(event.startsAt, event.timezone);
  return {
    scope,
    more: rows.length > RESULT_LIMIT,
    candidates: rows.slice(0, RESULT_LIMIT).filter((row) => isAdult(row, eventDate)).map((row) => ({
      memberId: row.id,
      name: formatPersonName({ firstName: row.person?.firstName ?? "", lastName: row.person?.lastName ?? "" }),
      clubName: row.organization.name,
      role: row.role,
      hasEmail: emailOnFile(row) !== "",
    })),
  };
}

/** The picked roster member, checked again against the same rules as the search. Null: not someone this viewer may link. */
export async function loadInstructorCandidate(tx: Prisma.TransactionClient, eventId: string, scope: InstructorCandidateScope, memberId: string) {
  const event = await eventForCandidates(tx, eventId);
  if (!event) return null;
  const row = await tx.clubRosterMember.findFirst({
    where: { AND: [{ id: memberId }, candidateWhere(event, scope), { person: { is: { anonymizedAt: null } } }] },
    select: candidateSelect,
  });
  if (!row?.personId || !row.person || !isAdult(row, calendarDateInEventTimeZone(event.startsAt, event.timezone))) return null;
  const address = emailOnFile(row);
  const shared = address !== "" && await sharedAddress(tx, address, row.personId);
  return {
    person: { id: row.personId, firstName: row.person.firstName, lastName: row.person.lastName },
    emailOnFile: shared ? "" : address,
    sharedEmail: shared,
  };
}
