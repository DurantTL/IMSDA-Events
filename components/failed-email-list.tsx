import Link from "next/link";
import { MailWarning } from "lucide-react";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { SesBlockListLink } from "@/components/ses-block-list-link";
import { suppressionLabel } from "@/modules/communications/suppression-labels";
import type { FailedEmailList as FailedEmailListData } from "@/modules/communications/failed-email-model";
import styles from "./failed-email-list.module.css";

/**
 * System management > Email > Failed email: the messages the home card, the System health card and the Email health
 * count describe, one row each. It is built from the same rule as those counts, so the number you clicked is the number
 * of messages here (unless the list is capped, which it says).
 */
export function FailedEmailList({ list, sesBlockListUrl = null }: { list: FailedEmailListData | null; sesBlockListUrl?: string | null }) {
  return (
    <>
      <h3 id="failed-email"><MailWarning aria-hidden="true" size={16} /> Failed, bounced or spam-marked email</h3>
      {list === null ? (
        <p className="inline-notice error" role="status">The failed email list could not be read just now. This is not zero. Reload to try again.</p>
      ) : list.total === 0 ? (
        <p className="quiet-copy" data-health="no-failed-email">No email failed, bounced or was marked as spam in the last {list.windowDays} days (messages sent again successfully, cleared addresses and test addresses are not listed).</p>
      ) : (
        <>
          <p className="quiet-copy" data-health="failed-email-count">
            {list.total} {list.total === 1 ? "message" : "messages"} in the last {list.windowDays} days, newest first. Messages sent again successfully, addresses since re-enabled and test addresses are not listed.
            {list.total > list.rows.length ? ` The newest ${list.rows.length} are shown.` : ""}
          </p>
          <ul aria-labelledby="failed-email" className={styles.list}>
            {list.rows.map((row) => (
              <li className={styles.item} data-failed-email={row.id} key={row.id}>
                <div className={styles.head}>
                  <span className={styles.recipient} translate="no">{row.recipientEmail}</span>
                  <span className="status-chip">{row.statusLabel}</span>
                  <span className={styles.when}>{formatInConferenceTime(new Date(row.at), { dateStyle: "medium", timeStyle: "short" })}</span>
                </div>
                <p className={styles.reason}>{row.reason}</p>
                <dl className={styles.facts}>
                  <dt>Subject</dt><dd>{row.subject}</dd>
                  <dt>Kind of email</dt><dd>{row.messageType}</dd>
                  <dt>Event</dt><dd>{row.eventName ?? "Not tied to an event (an account email such as a sign-in code, a test or a club message)"}</dd>
                  {row.clubName && <><dt>Club</dt><dd>{row.clubName}</dd></>}
                  {row.recipientName && <><dt>Recipient</dt><dd>{row.recipientName}</dd></>}
                  {row.provider && <><dt>Sent through</dt><dd>{row.provider === "SES" ? "Amazon SES" : row.provider === "RESEND" ? "Resend" : row.provider}</dd></>}
                  {row.suppression && <><dt>Address</dt><dd>{suppressionLabel(row.suppression)} (reload after re-enabling)</dd></>}
                </dl>
                <div className={styles.actions}>
                  {row.deliveryLogHref && <Link className="secondary-button" href={row.deliveryLogHref}>Open in the event&apos;s delivery log to send again</Link>}
                  {sesBlockListUrl && row.suppression && row.provider === "SES" && <SesBlockListLink href={sesBlockListUrl} />}
                  {row.suppression && <a className="secondary-button" href="#email-not-sending">Re-enable this address</a>}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
