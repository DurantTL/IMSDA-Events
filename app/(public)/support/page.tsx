import type { Metadata } from "next";
import Link from "next/link";
import { PublicSiteBar } from "@/components/public-site-bar";
import { SupportRequestForm } from "@/components/problem-report-form";
import { ProblemReportsStatusProvider } from "@/components/problem-reports-status";
import { SupportReplyForm } from "@/components/support-reply-form";
import { SupportThread } from "@/components/support-thread";
import { logError } from "@/lib/logger";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { problemReportStatusLabel, supportKindText } from "@/modules/support/problem-report-domain";
import { listOwnSupportRequests } from "@/modules/support/problem-reports";
import { loadSupportViewer } from "@/modules/support/support-viewer";
import styles from "./support.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Support", robots: { index: false, follow: false, nocache: true } };

/**
 * Ask a question, report a problem or suggest a feature. Anyone may send one. A signed-in person also sees their own
 * requests, matched by account only, with the team's replies.
 */
export default async function SupportPage() {
  const viewer = await loadSupportViewer();
  const signedIn = Boolean(viewer.userId || viewer.accountId);
  let requests: Awaited<ReturnType<typeof listOwnSupportRequests>> | null = null;
  try {
    requests = await listOwnSupportRequests(viewer);
  } catch (error) {
    logError("The Support page could not load the person's requests", error);
  }

  return (
    <>
      <PublicSiteBar />
      <main className={styles.page}>
        <header>
          <h1>Support</h1>
          <p>Ask a question, report a problem or suggest a feature. Our team reads every one.</p>
        </header>
        <section className={`panel ${styles.panel}`} aria-labelledby="support-send-heading">
          <h2 id="support-send-heading">Send us a message</h2>
          <SupportRequestForm />
        </section>
        <section className={`panel ${styles.panel}`} aria-labelledby="support-mine-heading">
          <h2 id="support-mine-heading">What you have sent</h2>
          {!signedIn ? (
            <p>
              <Link href={viewer.stepPending ? "/account/two-step" : "/account/sign-in"}>{viewer.stepPending ? "Finish signing in" : "Sign in"}</Link> to see what you have sent and our replies. You can send a message without signing in; give an email and we will reply there.
            </p>
          ) : requests === null ? (
            <p role="status"><strong>Unavailable.</strong> Your requests could not be read just now. Reload to try again.</p>
          ) : requests.length === 0 ? (
            <p>Nothing yet. What you send while signed in is listed here.</p>
          ) : (
            <ProblemReportsStatusProvider>
              <ul className={styles.list}>
                {requests.map((request) => (
                  <li className={styles.item} key={request.id}>
                    <div className={styles.head}>
                      <strong translate="no">{request.reference}</strong>
                      <span>{supportKindText[request.kind].label}</span>
                      <span className="status-chip">{problemReportStatusLabel[request.status]}</span>
                      <span className={styles.when}>Sent {formatInConferenceTime(request.createdAt, { dateStyle: "medium", timeStyle: "short" })}</span>
                    </div>
                    <p className={styles.message}>{request.message}</p>
                    <SupportThread replies={request.replies} viewer="sender" />
                    <SupportReplyForm id={request.id} open={request.status === "OPEN"} reference={request.reference} team={false} />
                  </li>
                ))}
              </ul>
            </ProblemReportsStatusProvider>
          )}
        </section>
      </main>
    </>
  );
}
