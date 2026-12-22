import type { CSSProperties } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { EmptyState } from "@/components/empty-state";
import { PrintReportButton } from "@/components/print-report-button";
import { attendeesWhoCheckIn } from "@/modules/checkin/arrival-view";
import { buildBadgeLabels } from "@/modules/checkin/badge-labels";
import { buildNameLabel, nameLabelPrintPageRule } from "@/modules/checkin/name-label";
import { findAttendeeRegistrationId } from "@/modules/checkin/name-label-repository";
import { activeRegistrationStatuses } from "@/modules/events/lifecycle";
import { resolveEventContext } from "@/modules/events/selection";
import { listRegistrations } from "@/modules/registrations/repository";
import styles from "./name-label.module.css";

export const metadata: Metadata = {
  title: "Print name label",
  robots: { index: false, follow: false, nocache: true },
};

/**
 * One name label for a label printer (#894), opened from the check-in desk or a
 * scanner result. The same permission as the Avery badge page, checked here on
 * the server. It only reads: printing it checks no one in and records no
 * payment, so a print that was cancelled or failed is simply printed again.
 */
export default async function NameLabelPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; attendee?: string }>;
}) {
  const query = await searchParams;
  const { event, permissions } = await resolveEventContext(query.event);
  if (!permissions.includes("MANAGE_CHECK_IN")) {
    return (
      <AccessRestricted
        title="Name label printing is restricted"
        detail="Only event administrators and check-in staff can print attendee name labels."
        whoToAsk="your event administrator"
      />
    );
  }

  const registrationId = query.attendee
    ? await findAttendeeRegistrationId(event.id, query.attendee)
    : null;
  // Only an active registration's attendee who checks in, the same roster as the Avery badges.
  const registrations = registrationId
    ? attendeesWhoCheckIn(await listRegistrations(event.id, {
      statuses: activeRegistrationStatuses,
      registrationIds: [registrationId],
    }))
    : [];
  const label = query.attendee
    ? buildNameLabel(buildBadgeLabels(registrations), query.attendee, event.name)
    : null;
  const backHref = `/check-in?event=${encodeURIComponent(event.id)}`;

  return (
    <section className="page-stack badge-print-page">
      <style>{nameLabelPrintPageRule}</style>
      <div className="page-intro badge-print-intro">
        <div>
          <p className="eyebrow">Check-in</p>
          <h2>Print name label</h2>
          <p>
            One label for one person, for a Brother QL-820NWB with a DK-1202
            roll (62 mm × 100 mm), printed from this browser.
          </p>
        </div>
        <div className="intro-actions badge-print-actions">
          <Link className="secondary-button" href={backHref}>Back to check-in</Link>
          {label && <PrintReportButton label="Print name label" primary />}
        </div>
      </div>

      {label ? (
        <>
          <div className="panel badge-print-controls">
            <ul className={styles.notes}>
              <li>Choose the printer, then the 62 mm × 100 mm (DK-1202) paper size, Scale 100%, no headers or footers.</li>
              <li>Printing a label does not check anyone in or change the registration. If the print was cancelled or did not come out, press Print again.</li>
              <li>The label shows only the name, the attendee type and the event.</li>
            </ul>
          </div>
          <div className="badge-sheet-stack">
            <article aria-label={`Name label for ${label.firstName} ${label.lastName}`} className={styles.label}>
              <span className={styles.event}>{label.eventName}</span>
              <div className={styles.names}>
                <strong
                  className={styles.first}
                  style={{ "--name-chars": Math.max(1, Array.from(label.firstName).length) } as CSSProperties}
                  translate="no"
                >
                  {label.firstName}
                </strong>
                <strong
                  className={styles.last}
                  style={{ "--name-chars": Math.max(1, Array.from(label.lastName).length) } as CSSProperties}
                  translate="no"
                >
                  {label.lastName}
                </strong>
              </div>
              <span className={styles.type}>{label.attendeeTypeLabel}</span>
            </article>
          </div>
        </>
      ) : (
        <EmptyState
          className="empty-state panel"
          headingLevel={3}
          hint="Open this page from a person on the check-in desk or from a scanner result."
          title="No name label to print"
        >
          That person was not found on an active registration for this event.
        </EmptyState>
      )}
    </section>
  );
}
