import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { MonthlyRecordReminderDesign } from "@/components/monthly-record-reminder-design";
import { SetupHelpPanel } from "@/components/setup-help";
import { systemSetupFor } from "@/modules/setup-help/system-setup-steps";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { getReminderDesign } from "@/modules/club-reports/monthly-reminder-design";
import { REMINDER_DESIGN_TITLES, REMINDER_PLACEHOLDERS, isReminderDesignSlug } from "@/modules/club-reports/monthly-reminder-design-domain";
import { isAccountEmailConfigured } from "@/modules/communications/account-email";
import styles from "@/components/monthly-record-reminders.module.css";

export const metadata: Metadata = { title: "Design a Monthly Record reminder", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** The block design of one automatic Monthly Record reminder (#2190). Clubs Administrators and system administrators. */
export default async function ReminderDesignPage({ params }: { params: Promise<{ kind: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const { kind } = await params;
  if (!isReminderDesignSlug(kind)) notFound();
  const design = await getReminderDesign(kind);
  const emailReady = isAccountEmailConfigured();

  return (
    <>
      <AdminPageHeader path={`/admin/clubs/reports/reminder-design/${kind}`} back={{ href: "/admin/clubs/reports#monthly-record-reminders", label: "Back to Monthly Record reminders" }} />
      <div className="page-stack">
        <h2 className={styles.heading}>{REMINDER_DESIGN_TITLES[kind]}</h2>
        <details className={styles.words}>
          <summary>Words you can use in this email</summary>
          <p className={styles.note}>Type one exactly as written and it is filled in for each person. The email must link to <code>{"{{record_link}}"}</code>. Do not type a Pathfinder&apos;s or any child&apos;s name.</p>
          <ul>
            {REMINDER_PLACEHOLDERS.map((placeholder) => (
              <li key={placeholder.name}><code translate="no">{`{{${placeholder.name}}}`}</code>: {placeholder.means}</li>
            ))}
          </ul>
        </details>
        {!emailReady && (user.globalRole === "SYSTEM_ADMIN" ? (
          <div>
            <p className={styles.problem}>Email isn&apos;t set up, so a test can&apos;t be sent.</p>
            <SetupHelpPanel context="account email" setup={systemSetupFor("account-email")} />
          </div>
        ) : (
          <p className={styles.problem}>Email isn&apos;t set up, so a test can&apos;t be sent. Ask a system administrator to set it up.</p>
        ))}
        <MonthlyRecordReminderDesign
          canTestSend={emailReady}
          initial={{ subject: design.subject, preheader: design.preheader, document: design.document, updatedAt: design.updatedAt }}
          ownAddress={user.email}
          publishedLabel={design.publishedAt ? formatInConferenceTime(design.publishedAt, { dateStyle: "medium", timeStyle: "short" }) : null}
          slug={kind}
          stored={design.stored}
          title={REMINDER_DESIGN_TITLES[kind]}
        />
      </div>
    </>
  );
}
