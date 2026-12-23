import type { Metadata } from "next";
import { CoordinatorSetupHelp } from "@/components/role-setup-help";
import { notFound } from "next/navigation";
import { AdventurerReportReview } from "@/components/adventurer-report-review";
import { AdventurerReportAnswers, AdventurerReviewResult } from "@/components/adventurer-report-view";
import { ClubReportForm } from "@/components/club-report-form";
import { getPrisma } from "@/lib/prisma";
import { getAdventurerReview, isAdventurerAreaReviewOn } from "@/modules/adventurer-reports/area-review";
import { getAdventurerReport, monthlyReportKindFor } from "@/modules/adventurer-reports/repository";
import { formatDueDate, noSubmittedReportMessage, isReportMonth, reportDueDate, reportMonthLabel } from "@/modules/club-reports/domain";
import { getClubReport, reportPrefill } from "@/modules/club-reports/repository";
import { getItemDecisionsForRecord } from "@/modules/club-reports/area-review";
import { currentAreaCoordinator, currentAreaCoordinatorMaySeeClub } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Monthly Record", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** A club's submitted monthly report, view only, for an Area Coordinator (#387). */
export default async function AreaClubReportPage({ params }: { params: Promise<{ organizationId: string; month: string }> }) {
  const { organizationId, month } = await params;
  if (!(await currentAreaCoordinatorMaySeeClub(organizationId))) notFound();
  if (!isReportMonth(month)) notFound();
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { type: true, name: true, isActive: true, clubKind: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) notFound();
  if ((await monthlyReportKindFor(organizationId, club.clubKind, month)) === "ADVENTURER") {
    return <AreaAdventurerReport month={month} organizationId={organizationId} />;
  }
  const report = await getClubReport(organizationId, month);
  if (!report || report.status !== "SUBMITTED") {
    // A real club and month with nothing filed yet (a draft counts as not filed) is not a missing page (#703).
    return (
      <>
        <p className="public-manage-empty" role="status">{noSubmittedReportMessage(month)}</p>
        <CoordinatorSetupHelp context="this Monthly Record" id="club-no-report" />
      </>
    );
  }
  const rosterPrefill = await reportPrefill(organizationId, new Date());
  const prefill = { ...rosterPrefill, averageAttendance: null, honors: [] };
  // Item-by-item review (#1701): only while the conference switch is on for this record's year. Controls are for a real
  // coordinator (checked here and again in the route); staff acting as one see the decisions and nothing to press.
  const { switchOn, decisions } = await getItemDecisionsForRecord(organizationId, month);
  const coordinator = switchOn ? await currentAreaCoordinator() : null;

  return (
    <ClubReportForm
        areaReviewTarget={coordinator ? { organizationId, month, version: report.updatedAt } : undefined}
        itemDecisions={switchOn ? decisions : undefined}
        clubKind={club.clubKind}
      dueLabel={formatDueDate(reportDueDate(month))}
      endpoint="/api/attendee/area-report-read-only"
      expectedOnTime={0}
      initial={report}
      monthLabel={reportMonthLabel(month)}
      prefill={prefill}
      readOnly
      readOnlyNote={coordinator ? "The club files and changes its own reports. You can mark each item OK or return it with a note." : "View only. The club files and changes its own reports."}
    />
  );
}

/** A submitted Adventurer report for a coordinator. Review controls only for a real coordinator, while review is on. */
async function AreaAdventurerReport({ organizationId, month }: { organizationId: string; month: string }) {
  const report = await getAdventurerReport(organizationId, month);
  if (!report || report.status !== "SUBMITTED") {
    return (
      <>
        <p className="public-manage-empty" role="status">{noSubmittedReportMessage(month)}</p>
        <CoordinatorSetupHelp context="this Adventurer report" id="club-no-report" />
      </>
    );
  }
  const reviewOn = await isAdventurerAreaReviewOn();
  const coordinator = reviewOn ? await currentAreaCoordinator() : null;
  const review = reviewOn ? await getAdventurerReview(organizationId, month) : null;
  return (
    <div className="page-stack">
      <h2>{reportMonthLabel(month)} Adventurer report</h2>
      <p>{coordinator ? "The club files and changes its own reports. You can mark this one OK or return it with a note." : "View only. The club files and changes its own reports."}</p>
      {review && <AdventurerReviewResult review={review} />}
      <AdventurerReportAnswers answers={report.answers} definition={report.definition} />
      {coordinator && (
        <AdventurerReportReview current={review} key={report.updatedAt} month={month} organizationId={organizationId} reviewedAt={report.reviewedAt} version={report.updatedAt} />
      )}
    </div>
  );
}
