import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CircleAlert } from "lucide-react";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getCurrentSession } from "@/modules/access/current-session";
import { logError } from "@/lib/logger";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { problemReportStatusLabel, supportKindText, supportTeamText } from "@/modules/support/problem-report-domain";
import { countOpenProblemReports, listProblemReports } from "@/modules/support/problem-reports";
import { ProblemReportsStatusProvider } from "@/components/problem-reports-status";
import { EmptyState } from "@/components/empty-state";
import { ProblemReportResolveButton } from "@/components/problem-report-resolve-button";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { SupportReplyForm } from "@/components/support-reply-form";
import { SupportThread } from "@/components/support-thread";
import { SupportTeamPicker } from "@/components/support-team-picker";
import { supportScopeFor } from "@/modules/support/support-access";
import systemStyles from "../system-admin.module.css";
import styles from "./problem-reports.module.css";

export const metadata: Metadata = { title: "Support requests" };

const stamp = (date: Date) => formatInConferenceTime(date, { dateStyle: "medium", timeStyle: "short" });

/** Problems people sent from the Forms help popup (#1483), open ones first. A system administrator sees all; the youth director and Clubs Administrator see theirs. */
export default async function ProblemReportsPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  // The youth director and Clubs Administrator get only the requests sent to them.
  const scope = user.globalRole !== "SYSTEM_ADMIN" ? await supportScopeFor(user) : "all";
  if (!scope) redirect("/no-access?from=system");

  let reports: Awaited<ReturnType<typeof listProblemReports>> | null = null;
  try {
    reports = await listProblemReports(scope);
  } catch (error) {
    logError("Problem reports page could not load the list", error);
  }
  // The full count, not the count of the 200 rows the list shows.
  let open: number | null = null;
  try {
    open = await countOpenProblemReports(scope);
  } catch (error) {
    logError("Problem reports page could not count open reports", error);
  }

  return (
    <section className={`page-stack ${systemStyles.workspace}`}>
      <AdminSectionHeaderFor eyebrow={scope === "all" ? undefined : "Help"} path="/admin/problem-reports" section="system" />
      <ProblemReportsStatusProvider>
      <section className="panel" aria-labelledby="problem-reports-heading">
        <div className={systemStyles.sectionHeading}>
          <div>
            <p className="eyebrow">Help</p>
            <h2 id="problem-reports-heading" tabIndex={-1}>Support requests</h2>
            <p>{scope === "all" ? "Questions, problems and feature ideas people sent." : "Questions, problems and feature ideas that are for you."} A reply is emailed to the sender when we have an address. Mark a request completed once it is dealt with.</p>
          </div>
          <span>{open === null ? "Unavailable" : open === 0 ? "Nothing open" : `${open} open`}</span>
        </div>
        {reports === null ? (
          <p className={systemStyles.unavailable} role="status"><CircleAlert aria-hidden="true" size={16} /><span><strong>Unavailable.</strong> The requests could not be read just now. This is not zero. Reload to try again.</span></p>
        ) : reports.length === 0 ? (
          scope === "all" ? (
          <EmptyState actionClass="secondary-button" action={{ label: "Open the System report", href: "/admin/system-report" }} canCreate className="empty-state" headingLevel={3} announce={false} title="No support requests yet">Requests appear here when someone sends one from the Help popup or the Support page. Until then, the System report shows how the site is doing.</EmptyState>
        ) : (
          <EmptyState actionClass="secondary-button" action={{ label: "Open Help", href: "/help" }} canCreate className="empty-state" headingLevel={3} announce={false} title="No requests for you yet">Requests appear here when someone sends one for you.</EmptyState>
        )
        ) : (
          <ul className={styles.list} id="problem-report-list">
            {reports.map((report) => (
              <li className={styles.item} key={report.id}>
                <div className={styles.head}>
                  <span className={styles.reference} translate="no">{report.reference}</span>
                  <span>{supportKindText[report.kind].label}</span>
                  <span>For: {supportTeamText[report.team].label}</span>
                  <span className="status-chip">{problemReportStatusLabel[report.status]}</span>
                  <span className={styles.when}>Sent {stamp(report.createdAt)}{report.resolvedAt ? `, completed ${stamp(report.resolvedAt)}` : ""}</span>
                </div>
                <p className={styles.message}>{report.message}</p>
                <dl className={styles.facts}>
                  <dt>Email</dt><dd translate="no">{report.email ?? (report.signedIn ? "Not given (a reply goes to their sign-in address)" : "Not given")}</dd>
                  {scope === "all" && (report.details ? (
                    <>
                      {report.details.path && <><dt>Page</dt><dd translate="no">{report.details.path}</dd></>}
                      {report.details.userAgent && <><dt>Browser</dt><dd translate="no">{report.details.userAgent}</dd></>}
                      {report.details.viewport && <><dt>Window</dt><dd>{report.details.viewport}</dd></>}
                      {report.details.language && <><dt>Language</dt><dd translate="no">{report.details.language}</dd></>}
                      <dt>Translation</dt><dd>{report.details.translation === "on" ? "On" : "Not detected"}</dd>
                      <dt>Security check</dt><dd>{report.details.securityCheckBlocked ? "Did not load" : "No problem seen"}</dd>
                      <dt>Card form</dt><dd>{report.details.squareBlocked ? "Did not load" : "No problem seen"}</dd>
                      {report.details.errorIds && report.details.errorIds.length > 0 && <><dt>Error ids</dt><dd translate="no">{report.details.errorIds.join(", ")}</dd></>}
                      {typeof report.appVersion === "string" && <><dt>Version</dt><dd translate="no">{report.appVersion}</dd></>}
                    </>
                  ) : (
                    <><dt>Details</dt><dd>Not included</dd></>
                  ))}
                </dl>
                {scope === "all" && <SupportTeamPicker id={report.id} reference={report.reference} team={report.team} />}
                <SupportThread replies={report.replies} viewer="team" />
                {report.team === "YOUTH" && <p className="field-help">If the sender is under 18, a parent or their club director gets a copy of your reply. You can choose a different adult.</p>}
                <SupportReplyForm id={report.id} open={report.status === "OPEN"} reference={report.reference} team youth={report.team === "YOUTH"} copyTo={report.copyTo} />
                {report.status === "OPEN" && <div><ProblemReportResolveButton id={report.id} reference={report.reference} /></div>}
              </li>
            ))}
          </ul>
        )}
      </section>
      </ProblemReportsStatusProvider>
    </section>
  );
}
