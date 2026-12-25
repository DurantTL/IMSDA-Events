import "server-only";

import { getPrisma } from "@/lib/prisma";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import type { ClubComplianceState } from "@/modules/background-checks/display";
import { clubPortalComplianceStatuses } from "@/modules/background-checks/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { canManageMasterGuide } from "@/modules/master-guide/domain";
import { masterGuideAvailable } from "@/modules/master-guide/repository";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";
import { staffTrainingApplies } from "@/modules/staff-training/domain";
import { loadStaffTraining } from "@/modules/staff-training/repository";

/**
 * Records already on file about one Master Guide candidate (#1698), read-only and for the club's director and deputy only.
 * Nothing is stored, ticked or judged here. Each part repeats the gate of the page it comes from:
 *  - screening: the roster's own Sterling Volunteers status (`clubPortalComplianceStatuses`), status only, never a note;
 *  - training: the club's staff training records (#1697), only while that feature is on;
 *  - honor classes: classes at events that have ended where this person was listed as an instructor.
 */

export type CandidateRelatedRecords = {
  /** "NOT_ADULT": not an adult or staff member on this year's roster, so the roster shows no status either. */
  screening: ClubComplianceState | "NOT_ADULT" | null;
  /** Null when the club has not switched staff training records on. */
  training: { id: string; label: string; completedOn: string; expiresOn: string | null }[] | null;
  honorClasses: { eventName: string; honorName: string; eventEndedOn: string }[];
};

export async function loadCandidateRelatedRecords(
  organizationId: string,
  candidateId: string,
  capabilities: ClubCapabilities,
  now = new Date(),
): Promise<CandidateRelatedRecords | null> {
  if (!canManageMasterGuide(capabilities) || !(await masterGuideAvailable(organizationId))) return null;
  const prisma = getPrisma();
  const candidate = await prisma.masterGuideCandidate.findFirst({ where: { id: candidateId, organizationId }, select: { personId: true } });
  if (!candidate) return null;
  const { personId } = candidate;
  const clubYear = clubYearFor(now);
  const [member, statuses, training, instructing] = await Promise.all([
    prisma.clubRosterMember.findFirst({
      where: { organizationId, personId, clubYear, status: "ACTIVE" },
      select: { id: true, attendeeType: true },
    }),
    clubPortalComplianceStatuses(organizationId, clubYear, capabilities),
    loadStaffTraining(organizationId, capabilities, now),
    prisma.honorInstructor.findMany({
      where: { personId, revokedAt: null, event: { endsAt: { lt: now } } },
      select: {
        event: { select: { name: true, endsAt: true, timezone: true } },
        classes: { where: { offering: { isActive: true } }, select: { offering: { select: { honors: { select: { honor: { select: { name: true } } } } } } } },
      },
    }),
  ]);

  // The same name at the same event (two sessions of one class) is one line.
  const honorClasses = new Map<string, CandidateRelatedRecords["honorClasses"][number]>();
  for (const row of instructing) {
    const eventEndedOn = calendarDateInEventTimeZone(row.event.endsAt, row.event.timezone);
    for (const taught of row.classes) {
      for (const { honor } of taught.offering.honors) {
        honorClasses.set(`${eventEndedOn} ${row.event.name} ${honor.name}`, { eventName: row.event.name, honorName: honor.name, eventEndedOn });
      }
    }
  }

  return {
    screening: !member || !staffTrainingApplies(member.attendeeType) ? "NOT_ADULT" : statuses?.[member.id]?.state ?? null,
    training: training
      ? (training.people.find((person) => person.personId === personId)?.records ?? [])
        .map((record) => ({ id: record.id, label: record.label, completedOn: record.completedOn, expiresOn: record.expiresOn ?? null }))
      : null,
    honorClasses: [...honorClasses.values()].sort((a, b) => b.eventEndedOn.localeCompare(a.eventEndedOn) || a.honorName.localeCompare(b.honorName)),
  };
}
