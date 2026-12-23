import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { AdventurerReportSettings } from "@/components/adventurer-report-settings";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getAdventurerReportSetting } from "@/modules/adventurer-reports/coverage";
import { listSubmittedAdventurerReports } from "@/modules/adventurer-reports/repository";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { calendarDateIn } from "@/modules/calendar/domain";
import { reportMonthLabel } from "@/modules/club-reports/domain";

export const metadata: Metadata = { title: "Adventurer monthly report" };
export const dynamic = "force-dynamic";

/** The current month and the eleven after it. */
function upcomingMonths(now: Date) {
  const [year, month] = calendarDateIn(now).slice(0, 7).split("-").map(Number) as [number, number];
  return Array.from({ length: 12 }, (_, index) => {
    const total = year * 12 + (month - 1) + index;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  });
}

export default async function AdventurerReportsAdminPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const [setting, reports] = await Promise.all([getAdventurerReportSetting(), listSubmittedAdventurerReports()]);
  const upcoming = upcomingMonths(new Date());
  const months = setting.startMonth && !upcoming.includes(setting.startMonth) ? [setting.startMonth, ...upcoming] : upcoming;
  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/clubs/adventurer-reports" />
      <div className="page-intro">
        <div>
          <p className="eyebrow">Clubs</p>
          <p>Adventurer clubs can file their own monthly report in place of the Monthly Record. It is off until you turn it on.</p>
        </div>
      </div>
      <AdventurerReportSettings initial={setting} months={months.map((value) => ({ value, label: reportMonthLabel(value) }))} />
      <section className="public-manage-card" aria-labelledby="adventurer-submitted-heading">
        <h2 id="adventurer-submitted-heading">Submitted reports</h2>
        {reports.length === 0 ? <p className="public-manage-empty">No Adventurer reports have been submitted yet. Turn the report on above; a report shows here after an Adventurer club director submits it.</p> : (
          <ul className="public-manage-club-list">
            {reports.map((report) => (
              <li key={report.id}>
                <span>
                  <strong translate="no">{report.organization.name}</strong>
                  <small>
                    {reportMonthLabel(report.reportMonth)}
                    {report.totalPoints === null ? "" : ` · ${report.totalPoints} points`}
                    {report.firstSubmittedAt ? ` · submitted ${formatInConferenceTime(report.firstSubmittedAt, { month: "short", day: "numeric", year: "numeric" })}` : ""}
                  </small>
                </span>
                <Link
                  aria-label={`View ${report.organization.name}, ${reportMonthLabel(report.reportMonth)}`}
                  className="secondary-button club-event-action"
                  href={`/admin/clubs/adventurer-reports/${encodeURIComponent(report.organizationId)}/${report.reportMonth}`}
                >
                  View
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
