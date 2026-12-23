import Link from "next/link";
import { CoordinatorSetupHelp } from "@/components/role-setup-help";
import { CalendarDays, CheckCircle2, FileText, UserCog } from "lucide-react";
import { ClubRosterWorkspace } from "@/components/club-roster-workspace";
import { ClubYearHomeCard, ClubYearTiles } from "@/components/club-year-tiles";
import { clubComplianceReminderCounts, clubRosterComplianceStatuses } from "@/modules/background-checks/repository";
import { ClubRegisterByLines } from "@/components/club-register-by-lines";
import { closesSuffix } from "@/modules/club-registrations/register-by";
import { clubRegistrationWord } from "@/modules/registrations/status-words";
import { listClubEvents } from "@/modules/club-registrations/repository";
import { adventurerMonths, adventurerStatusText } from "@/modules/adventurer-reports/domain";
import { monthlyReportProgress, reportMonthLabel, reportableMonths, yearToDate } from "@/modules/club-reports/domain";
import { getClubReportYear } from "@/modules/club-reports/repository";
import { clubYearChoices, clubYearFor, rosterYearSummary } from "@/modules/club-rosters/domain";
import { listRoster } from "@/modules/club-rosters/repository";
import { honorYearSummary } from "@/modules/honors/member-honor-domain";
import { listClubHonorsPage } from "@/modules/honors/member-honor-repository";
import { clubDirectorRoleLabels } from "@/modules/organizations/director-grants-domain";
import { getClubKind } from "@/modules/organizations/club-profile-repository";
import { listClubTeam } from "@/modules/organizations/director-grants-repository";

/**
 * A club as its director sees it, view only (#386, #387): admins, this year's
 * roster, events, and monthly reports. Staff may show birth dates (audited);
 * Area Coordinators see ages only, so they get no birth-date endpoint.
 * Callers check access before rendering this.
 */
export async function ClubOverview({
  organizationId,
  birthDatesEndpoint,
  reportHref,
  adventurerReportHref,
  reportsEditable,
  backgroundChecks,
  complianceCounts,
  honorsHref,
  staffHonorsHref,
  rosterYear,
  portalView = false,
  headingLevel = 2,
  schoolDetails = false,
}: {
  organizationId: string;
  /**
   * The club year the roster section shows (#541), from the staff page's
   * year choice. Defaults to the current year. Another year is read-only and
   * never offers birth dates, since the reveal route covers the current year.
   */
  rosterYear?: string;
  /** Rendered in the account portal (not the staff admin pages), so empty states can point to the conference office. */
  portalView?: boolean;
  /**
   * Show each Pathfinder's school type and church membership, view only (#1668, #1758): on the staff club page (system
   * administrators and Clubs Administrators) and an Area Coordinator's club page. Event managers never get either value,
   * because the roster is loaded without them.
   */
  schoolDetails?: boolean;
  /** Heading level of the summary tiles (see ClubYearTiles): 3 when the page has its own h2 above. */
  headingLevel?: 2 | 3;
  birthDatesEndpoint?: string;
  reportHref: (month: string) => string;
  /** A submitted Adventurer report, for an Area Coordinator or Clubs Administration; omitted elsewhere. */
  adventurerReportHref?: (month: string) => string;
  /** Staff can open and file a month with no report yet; others only view. */
  reportsEditable: boolean;
  /**
   * Show each adult's Sterling Volunteers status (#427). Omitted for callers who
   * aren't allowed to see it at all (event managers). `includeNotes` is true only
   * for the viewers `notes-access.ts` allows: staff, and an Area Coordinator for a
   * club in their scope (#443). A club director never gets the note.
   */
  backgroundChecks?: { includeNotes: boolean };
  /**
   * Counts only, no names or notes (#479): for a viewer who isn't allowed the
   * full `backgroundChecks` column but should still see whether the club has
   * anything outstanding. Ignored when `backgroundChecks`
   * is set, since that caller already gets the fuller per-member view.
   */
  complianceCounts?: boolean;
  /**
   * The club's own Honors page, for a caller with one (an Area Coordinator,
   * #486). Staff pass `staffHonorsHref` instead; an event manager has no Honors
   * page here, so the Honors tile has no link (#819).
   */
  honorsHref?: string;
  /** The conference staff's Honors page for this club: the roster's Honors button links there (#819). */
  staffHonorsHref?: string;
}) {
  const now = new Date();
  const clubYear = clubYearFor(now);
  const shownRosterYear = rosterYear ?? clubYear;
  const otherYear = shownRosterYear !== clubYear;
  const [team, members, events, reportYear, compliance, reminderCounts, honorRows, clubKind] = await Promise.all([
    listClubTeam(organizationId, now),
    listRoster(organizationId, shownRosterYear, now, { includeSchoolDetails: schoolDetails }),
    listClubEvents(organizationId, now),
    getClubReportYear(organizationId, clubYear),
    backgroundChecks ? clubRosterComplianceStatuses(organizationId, shownRosterYear, backgroundChecks) : null,
    // Counts only, no names (#479): shown even to a viewer who never gets `backgroundChecks`.
    !backgroundChecks && complianceCounts ? clubComplianceReminderCounts(organizationId, shownRosterYear) : null,
    listClubHonorsPage(organizationId, shownRosterYear),
    getClubKind(organizationId),
  ]);
  const honors = honorYearSummary(honorRows, shownRosterYear);
  // The staff link carries a non-current roster year, so the Honors page opens on the same year (#819), but only one
  // that page and its reload route accept (previous, current, next). An older directory year gets no Honors link, so its
  // counts never lead to another year's list (#1304).
  const staffHonorsHrefForYear = !staffHonorsHref || !otherYear
    ? staffHonorsHref
    : clubYearChoices(now).includes(shownRosterYear) ? `${staffHonorsHref}?year=${encodeURIComponent(shownRosterYear)}` : undefined;
  const registered = events.filter((event) => event.registration);
  const open = events.filter((event) => !event.registration && event.available && event.phase === "OPEN");
  // A club's own draft isn't shown here as filed (#426); staff open the report itself to see or edit one.
  // Any month with a report, a draft included, stays listed whatever the join day: the Records page does the same (#1410).
  const submittedReports = reportYear.reports.filter((report) => report.status === "SUBMITTED");
  const reportsByMonth = new Map(submittedReports.map((report) => [report.reportMonth, report]));
  const dueMonths = reportableMonths(clubYear, now, { joinedOn: reportYear.joinedOn, replacedFrom: reportYear.replacedFrom, keep: new Set(reportYear.reports.map((report) => report.reportMonth)) });
  const ownMonths = reportYear.adventurer
    ? adventurerMonths({ clubYear, now, replacedFrom: reportYear.replacedFrom, joinedOn: reportYear.joinedOn, recordMonths: new Set(reportYear.reports.map((report) => report.reportMonth)), coverage: reportYear.adventurer })
    : [];
  const ownReports = new Map((reportYear.adventurer?.reports ?? []).map((report) => [report.reportMonth, report]));
  const months = [...new Set([...dueMonths, ...ownMonths])].sort().reverse();
  const roster = rosterYearSummary(members);
  const complianceTile = compliance
    ? { missing: compliance.missing, notInCompliance: compliance.notInCompliance, expiringSoon: compliance.expiringSoon }
    : reminderCounts;
  const reportProgress = monthlyReportProgress(clubYear, now, new Set(submittedReports.map((report) => report.reportMonth)), reportYear.joinedOn, new Set(reportYear.reports.map((report) => report.reportMonth)), reportYear.replacedFrom);
  // With no Monthly Record month at all, a "0 filed, none missing" tile would claim something that is not true.
  const tileProgress = ownMonths.length > 0 && dueMonths.length === 0 ? null : reportProgress;

  return (
    <>
      {portalView ? (
        <ClubYearHomeCard
          clubYear={clubYear}
          compliance={complianceTile}
          complianceHref="#open-club-roster"
          events={{ open: open.length, registered: registered.length }}
          eventsHref="#open-club-events"
          honors={honors}
          honorsHref={honorsHref ?? staffHonorsHrefForYear}
          reports={tileProgress}
          reportsHref="#open-club-reports"
          roster={roster}
          rosterHref="#open-club-roster"
        />
      ) : (
        <ClubYearTiles
          headingLevel={headingLevel}
          compliance={complianceTile}
          complianceHref="#open-club-roster"
          events={{ open: open.length, registered: registered.length }}
          eventsHref="#open-club-events"
          honors={honors}
          honorsHref={honorsHref ?? staffHonorsHrefForYear}
          reports={tileProgress}
          reportsHref="#open-club-reports"
          roster={roster}
          rosterHref="#open-club-roster"
        />
      )}
      <p className="club-year-tiles-points quiet-copy">
        <FileText size={15} aria-hidden="true" /> {yearToDate(submittedReports, reportYear.registrationOnTime, reportYear.eventPoints.total)} points this club year{reportYear.eventPoints.total > 0 ? `, including ${reportYear.eventPoints.total.toLocaleString("en-US")} from events (${reportYear.eventPoints.awards.map((award) => award.eventName).join(", ")})` : ""}.
      </p>

      <section className="public-manage-card" aria-labelledby="open-club-team">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">Club admins</p>
          <h2 id="open-club-team">Who runs this club</h2>
        </div>
        {team.length === 0 ? (
          <>
            <p className="public-manage-empty"><UserCog size={17} aria-hidden="true" /> No club director is assigned yet.{portalView ? " Contact the conference office to have one added." : ""}</p>
            {portalView && <CoordinatorSetupHelp context="this club" id="club-no-director" />}
          </>
        ) : (
          <ul className="public-manage-club-list">
            {team.map((member) => (
              <li key={member.id}>
                <UserCog size={17} aria-hidden="true" />
                <span>
                  <strong translate="no">{member.displayName}</strong>
                  <small>{clubDirectorRoleLabels[member.role]} · <span translate="no">{member.email}</span></small>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div id="open-club-roster">
        {/* Keyed by year: the year links navigate client-side, and the roster's own state must not carry the last year's people over. */}
        <ClubRosterWorkspace
          key={shownRosterYear}
          clubKind={clubKind}
          birthDatesEndpoint={otherYear ? undefined : birthDatesEndpoint}
          canSeeBirthDates={Boolean(birthDatesEndpoint) && !otherYear}
          clubYear={shownRosterYear}
          complianceStatuses={compliance?.statuses}
          honorsHref={staffHonorsHrefForYear}
          honorsPopup={honorsHref ? { canRecord: false } : undefined}
          // No class history link here (#791): it opens on the club portal's gate, and the id stays off this view.
          initialMembers={members.map((member) => ({ ...member, personId: undefined }))}
          organizationId={organizationId}
          readOnly
          schoolDetails={schoolDetails}
        />
      </div>

      <section className="public-manage-card" aria-labelledby="open-club-events">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">Events</p>
          <h2 id="open-club-events">Upcoming club events</h2>
        </div>
        {events.length === 0 ? (
          <>
            <p className="public-manage-empty"><CalendarDays size={17} aria-hidden="true" /> No upcoming club events are published. Check back when the conference opens registration.</p>
            {portalView && <CoordinatorSetupHelp context="club events" id="events-none" />}
          </>
        ) : (
          <ul className="public-manage-club-list">
            {events.map((event) => (
              <li key={event.id}>
                {event.registration
                  ? <CheckCircle2 size={17} aria-hidden="true" />
                  : <CalendarDays size={17} aria-hidden="true" />}
                <span>
                  <strong>{event.name}</strong>
                  <small>
                    {event.multipleTeams && event.teams.length > 0
                      ? `${event.teams.length} ${event.teams.length === 1 ? "team" : "teams"} registered · ${event.teams.reduce((sum, team) => sum + team.attendeeCount, 0)} going`
                      : event.registration
                      ? `${clubRegistrationWord(event.registration.status)} · ${event.registration.attendeeCount} going · ${event.registration.confirmationCode}`
                      : event.draft
                        ? `Started, not submitted · ${event.draft.selectedCount} picked`
                        : `Not registered${closesSuffix(event)}`}
                  </small>
                  {!event.registration && !event.draft && !(event.multipleTeams && event.teams.length > 0) && <ClubRegisterByLines event={event} />}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="public-manage-card" aria-labelledby="open-club-reports">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{`Club year ${clubYear}`}</p>
          <h2 id="open-club-reports">Monthly Records</h2>
        </div>
        {months.length === 0 ? (
          <>
            <p className="public-manage-empty"><FileText size={17} aria-hidden="true" /> No reports are due yet this club year. Check back when the first month opens.</p>
            {portalView && <CoordinatorSetupHelp context="Monthly Records" id="club-reports-none-due" />}
          </>
        ) : (
          <ul className="public-manage-club-list">
            {months.map((month) => {
              const report = reportsByMonth.get(month);
              if (ownMonths.includes(month)) {
                return (
                  <li key={month}>
                    <FileText size={17} aria-hidden="true" />
                    <span>
                      <strong>{reportMonthLabel(month)}</strong>
                      <small>Adventurer report: {adventurerStatusText(month, ownReports.get(month), reportYear.adventurer!.dueDay, now)}</small>
                    </span>
                    {portalView && reportsEditable && (
                      <Link className="secondary-button club-event-action" href={reportHref(month)}>Open report</Link>
                    )}
                    {adventurerReportHref && ownReports.get(month)?.status === "SUBMITTED" && (
                      <Link className="secondary-button club-event-action" href={adventurerReportHref(month)}>View report</Link>
                    )}
                  </li>
                );
              }
              return (
                <li key={month}>
                  <FileText size={17} aria-hidden="true" />
                  <span>
                    <strong>{reportMonthLabel(month)}</strong>
                    <small>{report ? `Submitted · ${report.totalPoints} points` : "Not submitted"}</small>
                  </span>
                  {(report || reportsEditable) && (
                    <Link className="secondary-button club-event-action" href={reportHref(month)}>
                      {report ? "View report" : "Open report"}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
