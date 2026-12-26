import { ClearFiltersLink } from "@/components/clear-filters-link";
import { MESSAGE_RETENTION_NOTE } from "@/modules/communications/message-retention-domain";
import { CommunicationFilterFields } from "@/components/communication-filter-fields";
import { ExportLink } from "@/components/export-link";
import { GetFilterForm } from "@/components/get-filter-form";
import { NO_TIMELINE_FILTERS, timelineFilterQuery, type TimelineFilters } from "@/modules/communications/timeline-domain";
import type { PersonCommunications } from "@/modules/system-admin/person-communications";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "@/components/person-communications.module.css";

function shortDate(value: string | null) {
  return value ? formatInConferenceTime(value, { dateStyle: "medium", timeStyle: "short" }) : "Not recorded";
}

/**
 * The "Communication history" section of a person's page (#179), for system administrators only. Closed, it is one
 * plain link; opened, it lists metadata for messages across events and says so. Message text is never shown.
 */
export function PersonCommunicationsSection({
  openHref,
  closeHref,
  communications,
  path,
  exportPath,
  from = "",
  filters = NO_TIMELINE_FILTERS,
}: {
  openHref: string;
  closeHref: string;
  communications: PersonCommunications | null;
  /** The person page's own path, which the filter form returns to. */
  path: string;
  exportPath: string;
  /** The people search this page was opened from, kept through filtering. */
  from?: string;
  filters?: TimelineFilters;
}) {
  const query = timelineFilterQuery(filters);
  return (
    <section aria-labelledby="person-communications-heading" className={styles.section}>
      <h2 id="person-communications-heading">Communication history</h2>
      {communications === null ? (
        <>
          <p className={styles.note}>Emails sent to this person, or about registrations they hold, across all events. Opening it is recorded in the audit log; reloading the same list within 15 minutes is not recorded again. Message text is never shown here. {MESSAGE_RETENTION_NOTE}</p>
          <a className={styles.open} href={openHref}>Show communication history</a>
        </>
      ) : (
        <>
          <p className={styles.note}>
            Across all events. This view is recorded in the audit log. Only details are shown, never message text. {MESSAGE_RETENTION_NOTE}
            {communications.mergedRecordCount > 0 ? ` It includes messages from ${communications.mergedRecordCount === 1 ? "1 merged record" : `${communications.mergedRecordCount} merged records`}.` : ""}
          </p>
          {communications.types.length > 0 || query !== "" ? (
            <GetFilterForm action={`${path}#person-communications-heading`} className={styles.filters}>
              <input type="hidden" name="communications" value="1" />
              {from ? <input type="hidden" name="from" value={from} /> : null}
              <CommunicationFilterFields types={communications.types} values={filters} />
              <div className={styles.actions}>
                <button className="secondary-button" id="person-communications-apply" type="submit">Apply filters</button>
                {query !== "" ? <ClearFiltersLink className={styles.open} focusId="person-communications-apply" href={openHref}>Clear filters</ClearFiltersLink> : null}
                <ExportLink className={styles.open} href={`${exportPath}${query ? `?${query}` : ""}`} />
              </div>
            </GetFilterForm>
          ) : null}
          {communications.rows.length === 0 ? <p>{query === "" ? "No messages are recorded for this person." : "No messages match these filters."}</p> : (
            <ul className={styles.list}>
              {communications.rows.map((row) => (
                <li className={styles.row} key={row.id}>
                  <strong>{row.subject}</strong>
                  <span>{row.eventName} · {row.messageType}</span>
                  <span translate="no">{row.recipientEmail} ({row.recipientRole})</span>
                  <span>{row.deliveryLabel} · {shortDate(row.deliveryDate)} · {row.attemptCount} {row.attemptCount === 1 ? "attempt" : "attempts"}</span>
                  {row.links.length > 0 ? (
                    <span className={styles.links}>{row.links.map((link) => <a className={styles.open} href={link.href} key={link.href}>{`Open ${link.label.toLowerCase()}`}</a>)}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {communications.hasMore ? <p className={styles.note}>Only the newest {communications.limit} messages are listed. Older ones are not shown.</p> : null}
          <a className={styles.open} href={closeHref}>Hide communication history</a>
        </>
      )}
    </section>
  );
}
