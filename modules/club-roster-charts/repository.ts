import "server-only";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import {
  CLUB_ROSTER_CHARTS_FEATURE_KEY,
  attendanceByMonth,
  birthdaysInMonth,
  canSeeRosterBirthdays,
  canSeeRosterCharts,
  countByAgeBand,
  countByClassLevel,
  countByMemberType,
  countBySchoolGrade,
  completionsByMonth,
  rangeUpToToday,
  currentHonorCompletionDates,
  conferenceMonthOf,
  conferenceToday,
  type AttendanceMonth,
  type Birthday,
  type CompletionMonth,
  type CountRow,
} from "@/modules/club-roster-charts/domain";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearDateBounds } from "@/modules/club-meeting-notes/domain";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Roster charts and birthdays (#1704): aggregate counts for the club's active roster this club year. The callers (the
 * page) have already checked the club role; every function here also needs the feature switched on. Sealed birth dates
 * are opened only here, only for a viewer whose club role already sees birth dates, and only to count age groups and to
 * list month and day. Nothing here writes, and no birth date or age leaves this file.
 */

/** Who is looking: an attendee account, or staff acting as the club's director (#442). */
export type RosterChartsActor = { accountId: string } | { userId: string; actAsId?: string };

async function auditBirthdaysViewed(organizationId: string, clubYear: string, month: number, shown: number, actor: RosterChartsActor) {
  await writeAuditLog({
    ...("userId" in actor ? { actorUserId: actor.userId } : {}),
    action: "CLUB_ROSTER_BIRTHDAYS_VIEWED",
    entityType: "Organization",
    entityId: organizationId,
    summary: "Showed the birthdays page on a club's roster charts.",
    metadata: {
      organizationId,
      clubYear,
      month,
      count: shown,
      ...("accountId" in actor
        ? { actorAttendeeAccountId: actor.accountId }
        : actor.actAsId ? { actAsId: actor.actAsId } : { viewedAsStaff: true }),
    },
  });
}

export type RosterChartsView = {
  clubYear: string;
  peopleCount: number;
  byClassLevel: CountRow[];
  bySchoolGrade: CountRow[];
  byMemberType: CountRow[];
  attendance: AttendanceMonth[];
  /** Honors and classes completed by the current roster this club year, by month. Counts only, no names. */
  honorsCompleted: CompletionMonth[];
  classesCompleted: CompletionMonth[];
  /** Age groups for an Area Coordinator (ages only, no birthdays): null for every club role, who get them in `birthdayView`. */
  areaAgeView: { ageBands: CountRow[]; locked: boolean } | null;
  /** Null for a viewer who does not see birth dates (registrar): the page then has no age or birthday section at all. */
  birthdayView: { month: number; ageBands: CountRow[]; birthdays: Birthday[]; locked: boolean } | null;
};

/** Whether this viewer and club may open the charts: the one check the page and its links share. */
export async function rosterChartsAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "roster">): Promise<boolean> {
  if (!canSeeRosterCharts(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_ROSTER_CHARTS_FEATURE_KEY);
}

type Counts = Omit<RosterChartsView, "birthdayView" | "areaAgeView">;

async function loadCounts(organizationId: string, now: Date): Promise<Counts> {
  const prisma = getPrisma();
  const clubYear = clubYearFor(now);
  const range = clubYearDateBounds(clubYear);
  // Completions are counted up to today: one dated in the future is left out, and the charts never run into months to come.
  const completedRange = rangeUpToToday(range, conferenceToday(now));
  const [members, attendanceRows] = await Promise.all([
    prisma.clubRosterMember.findMany({
      where: { organizationId, clubYear, status: "ACTIVE" },
      select: { personId: true, attendeeType: true, classLevel: true, schoolGrade: true },
    }),
    prisma.clubMeetingAttendance.findMany({
      where: {
        meetingNote: { organizationId, meetingDate: { gte: range.from, lte: range.to } },
        rosterMember: { organizationId, clubYear, status: "ACTIVE" },
      },
      select: { present: true, meetingNote: { select: { id: true, meetingDate: true } } },
    }),
  ]);

  const perMeeting = new Map<string, { meetingDate: string; present: number }>();
  for (const row of attendanceRows) {
    const entry = perMeeting.get(row.meetingNote.id) ?? { meetingDate: row.meetingNote.meetingDate, present: 0 };
    if (row.present) entry.present += 1;
    perMeeting.set(row.meetingNote.id, entry);
  }

  // Honors and classes completed by the people on the roster now: dates only, nobody is named. Like the year-end report,
  // only an honor this club recorded counts (its current status still comes from the person's latest entry, by any
  // club); a class completion is the club's own record.
  const personIds = [...new Set(members.flatMap((member) => (member.personId ? [member.personId] : [])))];
  const [honorEntries, classRows] = personIds.length === 0
    ? [[], []]
    : await Promise.all([
        prisma.memberHonorEntry.findMany({
          where: { personId: { in: personIds }, void: null },
          orderBy: { seq: "desc" },
          select: { personId: true, honorId: true, status: true, completionDate: true, organizationId: true },
        }),
        prisma.memberClassCompletion.findMany({
          where: { organizationId, personId: { in: personIds }, completedOn: { gte: completedRange.from, lte: completedRange.to } },
          select: { completedOn: true },
        }),
      ]);

  return {
    clubYear,
    peopleCount: members.length,
    byClassLevel: countByClassLevel(members),
    bySchoolGrade: countBySchoolGrade(members),
    byMemberType: countByMemberType(members),
    attendance: attendanceByMonth([...perMeeting.values()]),
    honorsCompleted: completionsByMonth(currentHonorCompletionDates(honorEntries, organizationId), completedRange),
    classesCompleted: completionsByMonth(classRows.map((row) => row.completedOn), completedRange),
  };
}

export async function loadRosterCharts(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "roster" | "seeBirthDates">,
  options: { month?: number; actor: RosterChartsActor },
  now = new Date(),
): Promise<RosterChartsView | null> {
  if (!(await rosterChartsAvailable(organizationId, capabilities))) return null;
  const prisma = getPrisma();
  const counts = await loadCounts(organizationId, now);
  const { clubYear } = counts;

  let birthdayView: RosterChartsView["birthdayView"] = null;
  if (canSeeRosterBirthdays(capabilities)) {
    const month = options.month ?? conferenceMonthOf(now);
    const withDates = await prisma.clubRosterMember.findMany({
      where: { organizationId, clubYear, status: "ACTIVE" },
      select: { sealedBirthDate: true, person: { select: { firstName: true, lastName: true } } },
    });
    // While the personal-data key is unavailable the birth dates stay locked: no age groups or birthdays are shown.
    let locked = false;
    const opened = withDates.map((member) => {
      let birthDate: string | null = null;
      if (member.sealedBirthDate) {
        const result = openBirthDateOrLocked(member.sealedBirthDate);
        if (result.locked) locked = true;
        else birthDate = result.birthDate;
      }
      return { birthDate, name: member.person ? formatPersonName(member.person) : null };
    });
    birthdayView = {
      locked,
      month,
      ageBands: countByAgeBand(opened.map((person) => person.birthDate), conferenceToday(now)),
      birthdays: birthdaysInMonth(
        opened.flatMap((person) => (person.birthDate && person.name ? [{ name: person.name, birthDate: person.birthDate }] : [])),
        month,
      ),
    };
    // Age groups and month/day together can rebuild a full birth date, so each view that shows birthdays is audited
    // (ADR 0005 Addendum A). The entry holds counts and ids only: no name and no date.
    if (!birthdayView.locked) await auditBirthdaysViewed(organizationId, clubYear, month, birthdayView.birthdays.length, options.actor);
  }

  return { ...counts, areaAgeView: null, birthdayView };
}

/**
 * The read-only view for an Area Coordinator (#1704): the same counts and charts, plus age groups, and never a birth
 * date, a name or the birthdays list. The caller has already checked that the viewer may see this club (an Area
 * Coordinator whose ministries include it, or staff acting as one); the feature must be on, so a club that never
 * switched it on shows nothing. Birth dates are opened only to count age groups, as the coordinator's roster view
 * already shows ages (#387). Nothing is written.
 */
export async function loadAreaRosterCharts(organizationId: string, now = new Date()): Promise<RosterChartsView | null> {
  if (!(await isClubFeatureEnabled(organizationId, CLUB_ROSTER_CHARTS_FEATURE_KEY))) return null;
  const counts = await loadCounts(organizationId, now);
  const dated = await getPrisma().clubRosterMember.findMany({
    where: { organizationId, clubYear: counts.clubYear, status: "ACTIVE" },
    select: { sealedBirthDate: true },
  });
  let locked = false;
  const birthDates = dated.map((member) => {
    if (!member.sealedBirthDate) return null;
    const result = openBirthDateOrLocked(member.sealedBirthDate);
    if (result.locked) { locked = true; return null; }
    return result.birthDate;
  });
  return { ...counts, birthdayView: null, areaAgeView: { locked, ageBands: locked ? [] : countByAgeBand(birthDates, conferenceToday(now)) } };
}
