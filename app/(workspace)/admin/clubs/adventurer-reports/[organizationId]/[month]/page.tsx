import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { AdventurerReportAnswers, AdventurerReviewResult } from "@/components/adventurer-report-view";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getAdventurerReview, isAdventurerAreaReviewOn } from "@/modules/adventurer-reports/area-review";
import { viewSubmittedAdventurerReport } from "@/modules/adventurer-reports/repository";
import { isReportMonth, reportMonthLabel } from "@/modules/club-reports/domain";

export const metadata: Metadata = { title: "Adventurer report", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** One submitted Adventurer report, read only. */
export default async function AdventurerReportViewPage({ params }: { params: Promise<{ organizationId: string; month: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const { organizationId, month } = await params;
  if (!isReportMonth(month)) notFound();
  const report = await viewSubmittedAdventurerReport(organizationId, month, user.id);
  if (!report) notFound();
  const reviewOn = await isAdventurerAreaReviewOn();
  const review = reviewOn ? await getAdventurerReview(organizationId, month, { includeReviewer: true }) : null;
  return (
    <section className="page-stack">
      <AdminPageHeader
        path={`/admin/clubs/adventurer-reports/${organizationId}/${month}`}
        back={{ href: "/admin/clubs/adventurer-reports", label: "Back to Adventurer monthly report" }}
      />
      <div className="page-intro"><div><p className="eyebrow">{`Adventurer report · ${reportMonthLabel(month)}`}</p><h2 translate="no">{report.clubName}</h2></div></div>
      {review
        ? <AdventurerReviewResult review={review} />
        : reviewOn && <p className="public-manage-empty" role="status">Waiting for Area Coordinator review.</p>}
      <AdventurerReportAnswers answers={report.answers} definition={report.definition} />
    </section>
  );
}
