import type { Metadata } from "next";
import { AdventurerReportForm } from "@/components/adventurer-report-form";
import { getAdventurerReview, returnedAdventurerMonths } from "@/modules/adventurer-reports/area-review";
import { getAdventurerReportSetting } from "@/modules/adventurer-reports/coverage";
import { adventurerReportDefinition } from "@/modules/adventurer-reports/definition";
import { ADVENTURER_REPORTS_OFF, adventurerReviewOn, adventurerStatusText, reportKindFor } from "@/modules/adventurer-reports/domain";
import { listAdventurerReportsForClubYear } from "@/modules/adventurer-reports/repository";
import { ClubEventPointsList } from "@/components/club-event-points";
import { ClubSetupHelp } from "@/components/role-setup-help";
import Link from "next/link";
import { ArrowRight, CheckCircle2, CircleAlert, Clock3 } from "lucide-react";
import { PortalContextualHelp } from "@/components/contextual-help-slot";
import { ClubMeetingNotes } from "@/components/club-meeting-notes";
import { ClubReportForm } from "@/components/club-report-form";
import { attendanceMonthExportHref, defaultMeetingDate, recordsMonth } from "@/modules/club-meeting-notes/domain";
import { listAttendanceRoster, listClubMeetingNotes, monthlyNotesSummary } from "@/modules/club-meeting-notes/repository";
import {
  ON_TIME_POINTS,
  YEARLY_REGISTRATION_POINTS,
  formatDueDate,
  isLockedForClub,
  onTimePoints,
  reportDueDate,
  reportableMonths,
  reportMonthLabel,
  yearToDate,
} from "@/modules/club-reports/domain";
import { getItemDecisionsForRecord, returnedReportMonths } from "@/modules/club-reports/area-review";
import { mayChangeAfterReturn } from "@/modules/club-reports/area-review-domain";
import { getClubReport, getClubReportYear, reportPrefill } from "@/modules/club-reports/repository";
import {
  formatReportYearDueDate,
  isPastDue,
  reportYearSpanLabel,
  reportYearDueBeforeJoined,
  reportableReportYears,
} from "@/modules/club-reports/year-end-domain";
import { listYearEndReportsForClub } from "@/modules/club-reports/year-end-repository";
import { getClubRoleAccessForPage, getRosterAccessState } from "@/modules/club-rosters/access";
import { scoreCountsByMeeting } from "@/modules/club-unit-scoring/repository";
import { clubYearChoices, clubYearFor } from "@/modules/club-rosters/domain";
import { clubMemberNoun } from "@/modules/organizations/club-kind";
import { clubAccessClosed } from "@/components/club-access-closed";

export const metadata: Metadata = { title: "Monthly Records" };
export const dynamic = "force-dynamic";

/**
 * Monthly Records (#653): one page per month for the club year. The month's
 * meeting notes (with the optional attendance check-off) sit on top, then that
 * month's report, prefilled from the meetings as before (#426). The report's
 * submit and lock rules are the report route's and are unchanged (#640).
 */
export default async function ClubRecordsPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ month?: string | string[] }>;
}) {
  const [{ organizationId }, { month: monthParam }] = await Promise.all([params, searchParams]);
  const access = await getClubRoleAccessForPage(organizationId);
  if (access.state !== "OK") return clubAccessClosed(access);
  if (!access.capabilities.submitReports) {
    return (
      <>
        <p className="public-manage-empty">Monthly Records are kept by the club&apos;s director, deputy, or reporter.</p>
        <ClubSetupHelp base={`/account/clubs/${organizationId}`} context="Monthly Records" id="records-role" />
      </>
    );
  }
  const now = new Date();
  const month = recordsMonth(monthParam, now);
  const clubYear = clubYearFor(new Date(`${month}-15T12:00:00Z`));

  // The check-off lists roster names, so it needs the roster's own gate (MFA and an open unlock), not just the report role.
  const attendanceAvailable = (await getRosterAccessState(organizationId, now)).state === "OPEN";
  const [notes, roster, report, rosterPrefill, notesPrefill, reportYear, areaReview, returnedMonths] = await Promise.all([
    listClubMeetingNotes(organizationId, month),
    attendanceAvailable ? listAttendanceRoster(organizationId, clubYear) : Promise.resolve([]),
    getClubReport(organizationId, month),
    reportPrefill(organizationId, now),
    monthlyNotesSummary(organizationId, month),
    getClubReportYear(organizationId, clubYear),
    getItemDecisionsForRecord(organizationId, month),
    returnedReportMonths(organizationId, clubYear),
  ]);
  const scoreCounts = await scoreCountsByMeeting(organizationId, notes.map((note) => note.id));
  const reportsByMonth = new Map(reportYear.reports.map((entry) => [entry.reportMonth, entry]));
  // A club made this month is not behind on earlier ones (#1410). A month the club did file anyway stays listed.
  // Any month with a report, a draft included, stays listed whatever the join day (the staff overview does the same).
  const joinedOn = reportYear.joinedOn;
  const submittedReports = reportYear.reports.filter((entry) => entry.status === "SUBMITTED");
  // An Adventurer club's own monthly report, only while the conference has it switched on.
  const adventurerClub = access.club.clubKind === "ADVENTURER";
  const adventurerSetting = adventurerClub ? await getAdventurerReportSetting() : ADVENTURER_REPORTS_OFF;
  const adventurerReports = adventurerSetting.enabled ? await listAdventurerReportsForClubYear(organizationId, clubYear) : [];
  const adventurerByMonth = new Map(adventurerReports.map((entry) => [entry.reportMonth, entry]));
  const switcherMonths = reportableMonths(clubYear, now, { joinedOn, keep: new Set([...reportsByMonth.keys(), ...adventurerByMonth.keys()]) });
  const usesAdventurerReport = (candidate: string) => reportKindFor({
    setting: adventurerSetting,
    clubKind: access.club.clubKind,
    reportMonth: candidate,
    hasPathfinderRecord: reportsByMonth.has(candidate),
    hasAdventurerReport: adventurerByMonth.has(candidate),
  }) === "ADVENTURER";
  const adventurerMonth = usesAdventurerReport(month);
  const adventurerReport = adventurerByMonth.get(month);
  const adventurerReviewing = adventurerReviewOn(adventurerSetting);
  const adventurerReturned = adventurerReviewing ? await returnedAdventurerMonths(organizationId, clubYear) : new Set<string>();
  const adventurerReview = adventurerReviewing && adventurerMonth ? await getAdventurerReview(organizationId, month) : null;
  const submittedCount = submittedReports.length + adventurerReports.filter((entry) => entry.status === "SUBMITTED").length;
  // The export only serves the previous, current and next club year.
  const exportable = clubYearChoices(now).includes(clubYear);
  const due = reportDueDate(month);
  // The one exception to the due-date lock (#1701): the switch is on and the coordinator returned an item.
  const reopenable = mayChangeAfterReturn(areaReview.switchOn, areaReview.decisions);
  const locked = isLockedForClub(month, now) && !reopenable;
  // A brand new report prefills from meeting notes when there are any; a saved draft or
  // submitted report is never overwritten here; "Refresh from meeting notes" does that instead.
  const prefill = {
    ...rosterPrefill,
    averageAttendance: notesPrefill?.averageAttendance ?? null,
    pathfinderCount: notesPrefill?.pathfinderCount ?? rosterPrefill.pathfinderCount,
    tltCount: notesPrefill?.tltCount ?? rosterPrefill.tltCount,
    staffCount: notesPrefill?.staffCount ?? rosterPrefill.staffCount,
    honors: notesPrefill?.honors ?? [],
  };
  const apiBase = `/api/attendee/clubs/${encodeURIComponent(organizationId)}`;
  const recordsBase = `/account/clubs/${organizationId}/records`;
  const yearEndYears = reportableReportYears(now);
  const yearEndReports = await listYearEndReportsForClub(organizationId, yearEndYears);
  const dueYearEndYears = yearEndYears.filter((year) =>
    yearEndReports.has(year) || !joinedOn || !reportYearDueBeforeJoined(year, joinedOn));

  return (
    <>
      <PortalContextualHelp guideId="director-monthly-record" />
      <div className="club-home-stats">
        <div className="club-home-stat">
          <CheckCircle2 size={20} aria-hidden="true" />
          <strong>{yearToDate(submittedReports, reportYear.registrationOnTime, reportYear.eventPoints.total).toLocaleString("en-US")}</strong>
          <span>points this club year ({clubYear})</span>
        </div>
        <div className="club-home-stat">
          <Clock3 size={20} aria-hidden="true" />
          <strong>{submittedCount}</strong>
          <span>{submittedCount === 1 ? "report submitted" : "reports submitted"}</span>
        </div>
        <div className="club-home-stat">
          <CheckCircle2 size={20} aria-hidden="true" />
          <strong>{reportYear.registrationOnTime ? YEARLY_REGISTRATION_POINTS.toLocaleString("en-US") : 0}</strong>
          <span>yearly registration points</span>
        </div>
      </div>
      <ClubEventPointsList clubYear={clubYear} eventPoints={reportYear.eventPoints} />

      <nav aria-label={`Months of the ${clubYear} club year`} className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">
            {!adventurerMonth ? "Reports are due the 10th of the next month"
              : adventurerSetting.dueDay === null ? "Adventurer monthly report" : `Adventurer reports are due day ${adventurerSetting.dueDay} of the next month`}
          </p>
          <h2>Monthly Records</h2>
        </div>
        {switcherMonths.length === 0 && <><p className="public-manage-empty">Not due for this club yet.</p><ClubSetupHelp base={`/account/clubs/${organizationId}`} context="Monthly Records" id="records-not-due" /></>}
        <ul className="public-manage-club-list">
          {[...switcherMonths].reverse().map((candidate) => {
            if (usesAdventurerReport(candidate)) {
              const own = adventurerByMonth.get(candidate);
              return (
                <li key={candidate}>
                  {own?.status === "SUBMITTED" ? <CheckCircle2 size={17} aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
                  <span>
                    <strong>{reportMonthLabel(candidate)}</strong>
                    <small>{adventurerStatusText(candidate, own, adventurerSetting.dueDay, now)}{adventurerReturned.has(candidate) ? " · returned" : ""}</small>
                  </span>
                  {candidate === month
                    ? <span aria-current="page" className="count-badge">Viewing</span>
                    : (
                      <Link aria-label={`Open ${reportMonthLabel(candidate)}`} className="secondary-button club-event-action" href={`${recordsBase}?month=${candidate}`} scroll={false}>
                        Open <ArrowRight size={14} aria-hidden="true" />
                      </Link>
                    )}
                </li>
              );
            }
            const filed = reportsByMonth.get(candidate);
            const submitted = filed?.status === "SUBMITTED";
            const candidateDue = formatDueDate(reportDueDate(candidate));
            const candidateLocked = isLockedForClub(candidate, now);
            // A returned item (switch on, #1701) reopens the month for the club after the due date.
            const returned = returnedMonths.has(candidate);
            // A draft never locks; only a submitted report closes.
            const closed = candidateLocked && submitted && !returned;
            return (
              <li key={candidate}>
                {submitted ? <CheckCircle2 size={17} aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
                <span>
                  <strong>{reportMonthLabel(candidate)}</strong>
                  <small>
                    {filed
                      ? `${filed.status === "DRAFT" ? "Draft" : `${filed.totalPoints} points${filed.onTimePoints ? "" : " · late"}`}${closed ? " · closed" : returned ? " · returned" : candidateLocked ? ` · was due ${candidateDue}` : ` · editable until ${candidateDue}`}`
                      : candidateLocked ? `Missing · was due ${candidateDue}` : `Due ${candidateDue}`}
                  </small>
                </span>
                {candidate === month
                  ? <span aria-current="page" className="count-badge">Viewing</span>
                  : (
                    <Link aria-label={`${closed ? "View" : "Open"} ${reportMonthLabel(candidate)}`} className="secondary-button club-event-action" href={`${recordsBase}?month=${candidate}`} scroll={false}>
                      {closed ? "View" : "Open"} <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  )}
              </li>
            );
          })}
        </ul>
      </nav>

      <ClubMeetingNotes
        clubKind={access.club.clubKind}
        attendanceAvailable={attendanceAvailable}
        exportHref={exportable ? `${apiBase}/exports/attendance?year=${encodeURIComponent(clubYear)}` : null}
        exportMonthHref={exportable ? attendanceMonthExportHref(apiBase, clubYear, month) : null}
        initialNotes={notes}
        key={month}
        month={month}
        monthLabel={reportMonthLabel(month)}
        newMeetingDate={defaultMeetingDate(month, now)}
        organizationId={organizationId}
        roster={roster}
        rosterClubYear={clubYear}
        scoreCounts={scoreCounts}
      />

      {adventurerMonth ? (
        <section className="page-stack" aria-labelledby="adventurer-report-heading">
          <div className="public-manage-card">
            <p className="public-registration-eyebrow">{adventurerStatusText(month, adventurerReport, adventurerSetting.dueDay, now)}</p>
            <h2 id="adventurer-report-heading">{reportMonthLabel(month)} Adventurer report</h2>
          </div>
          {adventurerReview?.outcome === "RETURNED" && (
            <div className="inline-notice" role="status">
              <p>Your Area Coordinator returned this report. Change it and submit again.</p>
              <p translate="no">{adventurerReview.note}</p>
            </div>
          )}
          <AdventurerReportForm
            definition={adventurerReportDefinition()}
            endpoint={`${apiBase}/adventurer-reports/${month}`}
            initial={adventurerReport ?? null}
            key={month}
            monthLabel={reportMonthLabel(month)}
          />
        </section>
      ) : (
        <ClubReportForm
          allowDraft
          asDialog
          clubKind={access.club.clubKind}
          dueLabel={formatDueDate(due)}
          endpoint={`${apiBase}/reports/${month}`}
          expectedOnTime={report?.firstSubmittedAt ? onTimePoints(month, new Date(report.firstSubmittedAt)) : locked ? 0 : ON_TIME_POINTS}
          initial={report}
          itemDecisions={areaReview.switchOn ? areaReview.decisions : undefined}
          key={`${month}:${report?.updatedAt ?? "new"}`}
          monthLabel={reportMonthLabel(month)}
          notesPrefill={notesPrefill}
          prefill={prefill}
          readOnly={Boolean(report?.firstSubmittedAt) && locked}
          returnedOnly={Boolean(report?.firstSubmittedAt) && reopenable && isLockedForClub(month, now)
            ? areaReview.decisions.filter((decision) => decision.outcome === "RETURNED").map((decision) => decision.itemKey)
            : undefined}
          showReturnedNotice
          reopenEndpoint={`${apiBase}/reports/${month}/reopen`}
        />
      )}

      <section className="public-manage-card" aria-labelledby="club-year-end-heading">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">Due April 1, pre-filled from your roster, honors, and classes</p>
          <h2 id="club-year-end-heading">Year-End Report</h2>
        </div>
        {dueYearEndYears.length === 0 && <><p className="public-manage-empty">Not due for this club yet.</p><ClubSetupHelp base={`/account/clubs/${organizationId}`} context="the Year-End Report" id="records-not-due" /></>}
        <ul className="public-manage-club-list">
          {dueYearEndYears.map((year) => {
            const yearEnd = yearEndReports.get(year);
            const submitted = yearEnd?.status === "SUBMITTED";
            const yearEndDue = formatReportYearDueDate(year);
            return (
              <li key={year}>
                {submitted ? <CheckCircle2 size={17} aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
                <span>
                  <strong>{clubMemberNoun(access.club.clubKind)} year {year}</strong>
                  <small>
                    {reportYearSpanLabel(year)} ·{" "}
                    {submitted
                      ? `Submitted${yearEnd.late ? " late" : ""} · closed`
                      : yearEnd
                        ? `Draft · ${isPastDue(year, now) ? `was due ${yearEndDue}` : `due ${yearEndDue}`}`
                        : isPastDue(year, now) ? `Not filed · was due ${yearEndDue}` : `Due ${yearEndDue}`}
                  </small>
                </span>
                <Link className={`${yearEnd ? "secondary-button" : "primary-button"} club-event-action`} href={`/account/clubs/${organizationId}/reports/year-end/${year}`}>
                  {submitted ? "View report" : "Open report"} <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
