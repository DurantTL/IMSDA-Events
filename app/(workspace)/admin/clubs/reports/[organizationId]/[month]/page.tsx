import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ClubReportForm } from "@/components/club-report-form";
import { ClubReportReview } from "@/components/club-report-review";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { monthlyReportKindFor } from "@/modules/adventurer-reports/repository";
import Link from "next/link";
import { clubPageReturnHref } from "@/modules/club-reports/club-page-links";
import { recordBackLink } from "@/modules/club-reports/record-return-domain";
import { getPrisma } from "@/lib/prisma";
import { calendarDateIn } from "@/modules/calendar/domain";
import { ON_TIME_POINTS, formatDueDate, isLockedForClub, isReportMonth, noSubmittedReportMessage, reportDueDate, reportMonthLabel } from "@/modules/club-reports/domain";
import { getClubReport, reportPrefill } from "@/modules/club-reports/repository";
import { getItemDecisionsForRecord } from "@/modules/club-reports/area-review";
import { getClubReportReview } from "@/modules/club-reports/review";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { AdminPageHeader } from "@/components/admin-page-header";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

export const metadata: Metadata = { title: "Club Monthly Record" };
export const dynamic = "force-dynamic";

/**
 * Conference staff open, file, or correct any club's report, even after it
 * closes (#377). Reached from the conference-wide monthly reports grid or
 * from the club's own overview page (#428): the back link returns to
 * whichever sent the visitor here.
 */
export default async function StaffClubReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string; month: string }>;
  searchParams: Promise<{ from?: string }>;
}) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const { organizationId, month } = await params;
  const { from } = await searchParams;
  const now = new Date();
  if (!isReportMonth(month) || month > calendarDateIn(now).slice(0, 7)) notFound();
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { type: true, name: true, clubKind: true } });
  if (!club || club.type !== "CLUB") notFound();
  if ((await monthlyReportKindFor(organizationId, club.clubKind, month)) === "ADVENTURER") {
    // No Pathfinder record can be filed here: this month is the club's Adventurer report.
    return (
      <section className="page-stack">
        <AdminPageHeader path={`/admin/clubs/reports/${organizationId}/${month}`} />
        <div className="page-intro"><div><p className="eyebrow">Monthly Record</p><h2 translate="no">{club.name}</h2></div></div>
        <div className="panel" role="status">
          <p>This club uses the Adventurer monthly report for {reportMonthLabel(month)}. <Link className="text-button" href="/admin/clubs/adventurer-reports">Open Adventurer monthly reports</Link></p>
        </div>
      </section>
    );
  }
  const [report, rosterPrefill, review, areaReview] = await Promise.all([getClubReport(organizationId, month), reportPrefill(organizationId, now), getClubReportReview(organizationId, month), getItemDecisionsForRecord(organizationId, month, { includeReviewer: true })]);
  const prefill = { ...rosterPrefill, averageAttendance: null, honors: [] };
  const clubYear = clubYearFor(new Date(`${month}-15T12:00:00Z`));
  // The back link names its parent and returns to the exact address the record was opened from (#1588).
  // A club page `from` keeps its own nested directory return (#1587); the review list and Monthly Records view use #1588's.
  const clubBack = clubPageReturnHref(from, organizationId);
  const back = clubBack ? { href: clubBack, label: `Back to ${club.name}` } : recordBackLink(from, { organizationId, clubName: club.name, clubYear });
  return (
    <section className="page-stack">
      <AdminPageHeader path={`/admin/clubs/reports/${organizationId}/${month}`} year={clubYear} back={back} />
      <div className="page-intro"><div><p className="eyebrow">Monthly Record</p><h2 translate="no">{club.name}</h2></div></div>
      {report?.status !== "SUBMITTED" && (
        // A real club and month with nothing submitted (a draft counts as not submitted) says so before the form (#1842).
        <div className="panel" data-testid="report-not-submitted" role="status">
          <p><strong>Not submitted yet.</strong> {noSubmittedReportMessage(month)}{report ? " A draft is saved but not submitted." : ""}</p>
        </div>
      )}
      {report?.status === "SUBMITTED" && (
        <section className="panel club-report-review-panel" aria-labelledby="club-report-review-heading">
          <h3 id="club-report-review-heading">Review</h3>
          <p className="field-help" data-testid="report-review-status">
            {review
              ? `Reviewed ${formatInConferenceTime(review.reviewedAt, { month: "short", day: "numeric", year: "numeric" })}${review.reviewedByName ? ` by ${review.reviewedByName}` : ""}.`
              : "Submitted and not reviewed yet. Editing the record below clears the mark."}
          </p>
          <ClubReportReview clubName={club.name} month={month} organizationId={organizationId} reviewed={Boolean(review)} version={report.updatedAt} />
        </section>
      )}
      <ClubReportForm
        clubKind={club.clubKind}
        dueLabel={formatDueDate(reportDueDate(month))}
        endpoint={`/api/admin/club-reports/${encodeURIComponent(organizationId)}/${month}`}
        expectedOnTime={isLockedForClub(month, now) ? 0 : ON_TIME_POINTS}
        initial={report}
        itemDecisions={areaReview.switchOn ? areaReview.decisions : undefined}
        monthLabel={reportMonthLabel(month)}
        prefill={prefill}
        readOnly={false}
        variant="staff"
      />
    </section>
  );
}
