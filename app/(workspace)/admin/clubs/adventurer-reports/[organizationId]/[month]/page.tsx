import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { viewSubmittedAdventurerReport } from "@/modules/adventurer-reports/repository";
import { isReportMonth, reportMonthLabel } from "@/modules/club-reports/domain";
import { labelAnswers } from "@/modules/information-forms/responses";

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
  return (
    <section className="page-stack">
      <AdminPageHeader
        path={`/admin/clubs/adventurer-reports/${organizationId}/${month}`}
        back={{ href: "/admin/clubs/adventurer-reports", label: "Back to Adventurer monthly report" }}
      />
      <div className="page-intro"><div><p className="eyebrow">{`Adventurer report · ${reportMonthLabel(month)}`}</p><h2 translate="no">{report.clubName}</h2></div></div>
      <dl className="public-manage-card">
        {labelAnswers(report.definition, report.answers).map((answer) => (
          <div key={answer.key}>
            <dt><strong>{answer.label}</strong></dt>
            <dd translate="no">{Array.isArray(answer.value) ? answer.value.join(", ") : String(answer.value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
