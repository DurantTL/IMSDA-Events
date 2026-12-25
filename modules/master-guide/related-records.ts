import "server-only";

import { getPrisma } from "@/lib/prisma";
import type { ClubComplianceState } from "@/modules/background-checks/display";
import { clubPortalComplianceStatuses } from "@/modules/background-checks/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { canManageMasterGuide } from "@/modules/master-guide/domain";
import { masterGuideAvailable } from "@/modules/master-guide/repository";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";
import { STAFF_TRAINING_ATTENDEE_TYPES } from "@/modules/staff-training/domain";
import { loadStaffTraining } from "@/modules/staff-training/repository";

/**
 * Records already on file about one Master Guide candidate (#1698), read-only and for the club's director and deputy only.
 * Nothing is stored, ticked or judged here. Each part repeats the gate of the page it comes from:
 *  - screening: the roster's own Sterling Volunteers status (`clubPortalComplianceStatuses`), status only, never a note;
 *  - training: the club's staff training records (#1697), only while that feature is on.
 */

export type CandidateRelatedRecords = {
  /** "NOT_ADULT": not an adult or staff member on this year's roster, so the roster shows no status either. */
  screening: ClubComplianceState | "NOT_ADULT" | null;
  /** Null when the club has not switched staff training records on; "NOT_ADULT" as above, since records are kept only for adults and staff. */
  training: { id: string; label: string; completedOn: string; expiresOn: string | null }[] | "NOT_ADULT" | null;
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
  const [member, statuses, training] = await Promise.all([
    prisma.clubRosterMember.findFirst({
      where: { organizationId, personId, clubYear, status: "ACTIVE", attendeeType: { in: [...STAFF_TRAINING_ATTENDEE_TYPES] } },
      select: { id: true },
    }),
    clubPortalComplianceStatuses(organizationId, clubYear, capabilities),
    loadStaffTraining(organizationId, capabilities, now),
  ]);

  return {
    screening: !member ? "NOT_ADULT" : statuses?.[member.id]?.state ?? null,
    training: !training
      ? null
      : !member
        ? "NOT_ADULT"
        : (training.people.find((person) => person.personId === personId)?.records ?? [])
          .map((record) => ({ id: record.id, label: record.label, completedOn: record.completedOn, expiresOn: record.expiresOn ?? null })),
  };
}
