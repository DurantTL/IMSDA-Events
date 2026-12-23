import type { Metadata } from "next";
import { BackLink } from "@/components/back-link";
import { ClubRosterWorkspace } from "@/components/club-roster-workspace";
import { NextYearRosterOffer } from "@/components/club-next-year-offer";
import { ClubTransfersPanel, RequestTransferButton } from "@/components/club-transfers-panel";
import { clubPortalComplianceStatuses } from "@/modules/background-checks/repository";
import { COMPLIANCE_FILTER_VALUES, type ComplianceFilterValue } from "@/modules/background-checks/domain";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { rosterSchoolDetailsVisible } from "@/modules/club-rosters/school-details-access";
import { registrationReturnTo } from "@/modules/club-registrations/roster-return";
import { getCarryForwardOffer } from "@/modules/club-rosters/carry-forward";
import { carryForwardOversightOpen } from "@/modules/club-rosters/carry-forward-domain";
import { rosterYearView } from "@/modules/club-rosters/domain";
import { rosterContactsForAccess, rosterGuardiansForAccess, rosterParentsForAccess } from "@/modules/club-rosters/guardians-access";
import { ROSTER_DETAILS_NEEDED_FILTER, rosterSectionsStartClosed } from "@/modules/club-rosters/roster-view";
import { rosterUnitOptions } from "@/modules/club-units/repository";
import { validUnitFilter } from "@/modules/club-units/domain";
import { listRoster } from "@/modules/club-rosters/repository";
import { isGuestClub, listTransferClubOptions } from "@/modules/club-transfers/repository";
import { personIdsMovedToOtherClubs } from "@/modules/earned-awards/order-source";
import { rosterChartsAvailable } from "@/modules/club-roster-charts/repository";
import { rosterHealthAvailable } from "@/modules/club-features/roster-health";
import { staffTrainingAvailable } from "@/modules/staff-training/repository";
import { requireHealthViewerForClub } from "@/modules/health-records/access";
import { healthRecordsEnabled } from "@/modules/health-records/flag";
import { HealthRecordError } from "@/modules/health-records/errors";
import { healthEntryStatusesForMembers, healthRecordFlagsForRoster, healthSummariesForMembers } from "@/modules/health-records/repository";
import { clubTltDetailsVisible, listClubTltDetails } from "@/modules/tlt-directory/club-view";
import { YouthAccountPanel } from "@/components/youth-account-panel";
import { siteBaseUrl } from "@/modules/calendar/subscribe";
import { getYouthAccountPanel } from "@/modules/youth-accounts/director";
import { clubAccessClosed } from "@/components/club-access-closed";
import { clubMemberPhotosEnabled } from "@/modules/profile-photos/member-photos";
import { rosterRowsOfferingPhoto } from "@/modules/profile-photos/member-photo-viewing";

export const metadata: Metadata = { title: "Roster" };
export const dynamic = "force-dynamic";

function complianceFilterFrom(value: string | undefined): ComplianceFilterValue | null {
  return COMPLIANCE_FILTER_VALUES.find((allowed) => allowed === value) ?? null;
}

export default async function ClubRosterPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ q?: string | string[]; compliance?: string; filter?: string | string[]; grade?: string | string[]; unit?: string | string[]; year?: string | string[]; returnTo?: string | string[] }>;
}) {
  const [{ organizationId }, { q: qParam, compliance: complianceParam, filter: filterParam, grade: gradeParam, unit: unitParam, year: yearParam, returnTo: returnToParam }] = await Promise.all([params, searchParams]);
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  // The previous or next club year can be opened with ?year= (#541), read-only:
  // every roster write, the birth-date reveal, and transfers work on the
  // current year, so none of them is offered for another year.
  const { clubYear, currentClubYear, readOnly, contactsEditable } = rosterYearView(yearParam);
  // Status only, never the note, and only for a director or deputy: this is the club's own page (#427).
  // Transfers (#489) are the same leader-only capability that manages the club's team.
  // A visiting guest club (#835) takes no part in member transfers.
  const canTransfer = access.capabilities.manageTeam && !readOnly && !(await isGuestClub(organizationId));
  // School type and church membership (#1668): not for a Clubs Administrator acting as director.
  const schoolDetails = rosterSchoolDetailsVisible(access);
  // Optional units (#1690): the filter and each row's unit, only while the club has them on.
  const units = await rosterUnitOptions(organizationId, clubYear);
  const [members, complianceStatuses, clubOptions, guardians, parents, contacts] = await Promise.all([
    // School type and church membership (#1668): this is the club's own roster (director, deputy, registrar).
    listRoster(organizationId, clubYear, new Date(), { includeSchoolDetails: schoolDetails, ...(units ? { includeUnits: true } : {}) }),
    clubPortalComplianceStatuses(organizationId, clubYear, access.capabilities),
    canTransfer ? listTransferClubOptions(organizationId) : Promise.resolve([]),
    // Guardian contacts (#510): the club's director and deputy only, and only on the current and next year, where they can be edited (#959).
    contactsEditable ? rosterGuardiansForAccess(access, organizationId, clubYear) : Promise.resolve(undefined),
    contactsEditable ? rosterParentsForAccess(access, organizationId, clubYear) : Promise.resolve(undefined),
    contactsEditable ? rosterContactsForAccess(access, organizationId, clubYear) : Promise.resolve(undefined),
  ]);
  // No class history link for someone who has moved to another club (#791); the page would 404 for them. One query for the whole roster.
  const movedAway = await personIdsMovedToOtherClubs(organizationId, members.flatMap((member) => (member.personId ? [member.personId] : [])));
  // A unit counts only for an active person in one of this year's units; a leftover link to another year's unit reads as no unit (#1690).
  const unitIds = new Set((units ?? []).map((unit) => unit.id));
  const linkableMembers = members.map((member) => {
    const linked = member.personId && movedAway.has(member.personId) ? { ...member, personId: undefined } : member;
    return units && linked.unitId && !(member.status === "ACTIVE" && unitIds.has(linked.unitId)) ? { ...linked, unitId: null } : linked;
  });
  // The Health tab (#611): only with the feature on, for the current year, and
  // for the club's own director or deputy. Status and a plain flag, never text.
  // A club Registrar (#923) gets an entry link with the status only: no clinical-note flag, nothing to read.
  // Until the one-time privacy acknowledgment is made, the link is shown without a status, so the person can reach the prompt.
  const memberIds = members.map((member) => member.id);
  const healthViewer = healthRecordsEnabled() && !readOnly ? await requireHealthViewerForClub(organizationId).catch(() => null) : null;
  const healthEntryOnly = healthViewer?.kind === "CLUB_REGISTRAR";
  const healthTab = healthViewer
    ? await (async () => {
      if (healthViewer.kind === "CLUB_LEADER") return healthSummariesForMembers(healthViewer, organizationId, memberIds);
      if (healthViewer.kind !== "CLUB_REGISTRAR") return undefined;
      const statuses = await healthEntryStatusesForMembers(healthViewer, organizationId, memberIds);
      return Object.fromEntries(Object.entries(statuses).map(([id, { status }]) => [id, { status, hasHealthNote: false }]));
    })().catch((error: unknown) => (error instanceof HealthRecordError && error.code === "ACKNOWLEDGMENT_REQUIRED"
      ? Object.fromEntries(memberIds.map((id) => [id, { status: "LOCKED" as const, hasHealthNote: false }]))
      : undefined))
    : undefined;
  // Anyone who can see these rows, with no health access, still sees a neutral
  // "Has a health record" marker: one boolean saying a record exists, no text (#611).
  const healthRecordFlags = readOnly ? undefined : await healthRecordFlagsForRoster(organizationId, members.map((member) => member.id)).catch(() => undefined);
  // Photos a director adds for adult members with no account (#1640): the link shows only while the switch is on.
  const photoMemberIds = access.capabilities.manageTeam && !readOnly
    ? await rosterRowsOfferingPhoto(members, await clubMemberPhotosEnabled())
    : [];
  // Each TLT's year and help-area tags, read-only, for this club's own director and deputy only (#1686).
  const tltDetails = clubTltDetailsVisible(access, readOnly)
    ? await listClubTltDetails(organizationId, members.filter((member) => member.isTlt).map((member) => member.id))
    : undefined;
  // TLT youth accounts: director and deputy only, and only while the platform switch is on (null otherwise).
  const youthAccounts = access.capabilities.manageTeam && !readOnly ? await getYouthAccountPanel(organizationId) : null;
  const registrationHref = registrationReturnTo(organizationId, returnToParam);
  const nextYearOffer = access.capabilities.manageTeam && !readOnly && carryForwardOversightOpen(new Date())
    ? await getCarryForwardOffer(organizationId)
    : null;
  // The optional roster health list (#1709): the link is shown exactly when that page would open, with its own check.
  const showRosterHealth = await rosterHealthAvailable(organizationId, access.capabilities);
  // The optional roster charts (#1704): shown exactly when that page would open, so a registrar reaches it from here.
  const showRosterCharts = await rosterChartsAvailable(organizationId, access.capabilities);
  // The optional staff training records (#1697): shown exactly when that page would open.
  const showStaffTraining = await staffTrainingAvailable(organizationId, access.capabilities);
  return (
    <>
      {registrationHref && <BackLink href={registrationHref}>Back to registration</BackLink>}
      <p className="quiet-copy">
        <a href={`/account/clubs/${organizationId}/roster/export`}>Build a roster export</a> for an outside camporee.
      </p>
      {showRosterHealth && (
        <p>
          <a className="secondary-button club-event-action" href={`/account/clubs/${organizationId}/roster-health`}>Open roster health</a>
        </p>
      )}
      {showRosterCharts && (
        <p>
          <a className="secondary-button club-event-action" href={`/account/clubs/${organizationId}/charts`}>Open charts</a>
        </p>
      )}
      {showStaffTraining && (
        <p>
          <a className="secondary-button club-event-action" href={`/account/clubs/${organizationId}/staff-training`}>Open staff training</a>
        </p>
      )}
      {/* From August a director is offered next year's roster (#414); nothing rolls over until they confirm it. */}
      <NextYearRosterOffer offer={nextYearOffer} organizationId={organizationId} />
      {readOnly && (
        <p className="inline-notice" role="status">
          Showing the {clubYear} roster, read-only. {contactsEditable && guardians ? "A director or deputy can still edit emergency contacts, parents or guardians and contact details here. " : ""}
          <a href={`/account/clubs/${organizationId}/roster`}>Back to {currentClubYear}</a> to
          add, edit, or remove people.
        </p>
      )}
      {/* Keyed by year, so a client-side year change never keeps the other year's people in the table. */}
      <ClubRosterWorkspace
        key={clubYear}
        classHistoryBase={`/account/clubs/${organizationId}/class-tracking`}
        canSeeBirthDates={access.capabilities.seeBirthDates && !readOnly}
        clubKind={access.club.clubKind}
        clubYear={clubYear}
        complianceFilter={complianceFilterFrom(complianceParam)}
        // The club Home "Review roster" task links to `?filter=details-needed` and counts with `rosterRowMissingFields` (through `rosterDetailsNeeded`),
        // so the roster opens on the same list that count describes. Any other value shows the whole roster (#1167).
        detailsNeededFirst={filterParam === ROSTER_DETAILS_NEEDED_FILTER}
        initialGrade={(Array.isArray(gradeParam) ? gradeParam[0] : gradeParam) ?? ""}
        initialUnit={units ? validUnitFilter((Array.isArray(unitParam) ? unitParam[0] : unitParam) ?? "", units) : ""}
        initialQuery={(Array.isArray(qParam) ? qParam[0] : qParam)?.trim().slice(0, 80) ?? ""}
        complianceStatuses={complianceStatuses}
        headingActions={canTransfer ? <RequestTransferButton clubOptions={clubOptions} organizationId={organizationId} /> : undefined}
        guardians={guardians}
        parents={parents}
        memberContacts={contacts}
        guardiansOnly={readOnly && contactsEditable}
        healthRecordFlags={healthRecordFlags}
        healthTab={healthTab}
        photoMemberIds={photoMemberIds}
        healthEntryOnly={healthEntryOnly}
        honorsPopup={{ canRecord: !readOnly }}
        initialMembers={linkableMembers}
        organizationId={organizationId}
        readOnly={readOnly}
        sectionsStartClosed={rosterSectionsStartClosed(access.club.role)}
        schoolDetails={schoolDetails}
        tltDetails={tltDetails}
        units={units ?? undefined}
      />
      {youthAccounts && youthAccounts.length > 0 && <YouthAccountPanel organizationId={organizationId} rows={youthAccounts} signUpAddress={`${siteBaseUrl()}/account/youth-join`} />}
      {canTransfer && <ClubTransfersPanel organizationId={organizationId} />}
    </>
  );
}
