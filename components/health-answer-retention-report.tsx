"use client";

import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import type { AnswerCounts, AnswerRetentionReportView } from "@/modules/health-records/answer-retention-rules";
import { useTableSort, type ColumnSpec } from "@/components/use-table-sort";
import { cardCell } from "@/components/table-card-labels";
import styles from "@/components/health-access.module.css";

type EventRow = AnswerRetentionReportView["byEvent"][number];

const EVENT_SORT: Record<"event" | "checked" | "dueNow" | "skippedHeld" | "unknownAge", ColumnSpec<EventRow>> = {
  event: { label: "Event id", value: (row) => row.eventId },
  checked: { label: "Checked", kind: "number", value: (row) => row.checked },
  dueNow: { label: "Due now", kind: "number", value: (row) => row.dueNow },
  skippedHeld: { label: "Skipped under a hold", kind: "number", value: (row) => row.skippedHeld },
  unknownAge: { label: "Unknown age", kind: "number", value: (row) => row.unknownAge },
};

/**
 * The latest dry-run report on health-type form answers (#2140), for system administrators. Counts and event ids only:
 * no answers, no names, no addresses. Nothing here clears or deletes anything.
 */
export function HealthAnswerRetentionReport({ report, liveRequested }: { report: AnswerRetentionReportView | null; liveRequested: boolean }) {
  const rows: Array<{ label: string; counts: AnswerCounts }> = report
    ? [
      { label: "Registrations", counts: report.registrations },
      { label: "Club forms", counts: report.clubForms },
      { label: "All", counts: report.total },
    ]
    : [];
  const eventSort = useTableSort(report?.byEvent ?? [], EVENT_SORT, "events");
  return (
    <section aria-labelledby="answer-retention-report" className={styles.card}>
      <div className="section-heading"><h2 id="answer-retention-report">Health answer retention (dry run)</h2></div>
      <p className={styles.copy}>
        Once a day the system counts the health-type answers on registrations and club forms that a retention job would clear, using the retention periods above.
        It only counts: nothing is cleared or deleted, and no answers, names or addresses are shown. Records under a legal hold are counted as kept.
      </p>
      {liveRequested && <p className={styles.copy} role="status">The live mode switch is on, but live mode is not built. The daily report refuses to run until it is switched off, and nothing is cleared.</p>}
      {!report ? <p className={styles.copy}>No report has run yet.</p> : (
        <>
          <p className={styles.copy}>
            Last run {formatInConferenceTime(report.ranAt.toISOString(), { dateStyle: "medium", timeStyle: "short" })}.
            {report.periods ? ` Periods used: minor keep until age ${report.periods.minorKeepUntilAge}, adult ${report.periods.adultYearsAfterEvent} years after the event, ${report.periods.graceDays} grace days.` : ""}
          </p>
          <div className="report-table-wrap">
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">Health-type answers by kind</caption>
              <thead role="rowgroup">
                <tr role="row"><th role="columnheader" scope="col">Kind</th><th role="columnheader" scope="col">Checked</th><th role="columnheader" scope="col">Due now</th><th role="columnheader" scope="col">Skipped under a hold</th><th role="columnheader" scope="col">Unknown age</th></tr>
              </thead>
              <tbody role="rowgroup">
                {rows.map((row) => (
                  <tr key={row.label} role="row">
                    <th role="rowheader" scope="row">{row.label}</th>
                    <td {...cardCell("Checked")}>{row.counts.checked}</td>
                    <td {...cardCell("Due now")}>{row.counts.dueNow}</td>
                    <td {...cardCell("Skipped under a hold")}>{row.counts.skippedHeld}</td>
                    <td {...cardCell("Unknown age")}>{row.counts.unknownAge}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {report.byEvent.length > 0 && (
            <div className="report-table-wrap">
              {eventSort.note}
              <table className="report-table table-cards" role="table">
                <caption className="sr-only">Health-type answers by event</caption>
                <thead role="rowgroup">
                  <tr role="row">{eventSort.header("event", "Event id")}{eventSort.header("checked", "Checked")}{eventSort.header("dueNow", "Due now")}{eventSort.header("skippedHeld", "Skipped under a hold")}{eventSort.header("unknownAge", "Unknown age")}</tr>
                </thead>
                <tbody role="rowgroup">
                  {eventSort.rows.map((row) => (
                    <tr key={row.eventId} role="row">
                      <th role="rowheader" scope="row">{row.eventId}</th>
                      <td {...cardCell("Checked")}>{row.checked}</td>
                      <td {...cardCell("Due now")}>{row.dueNow}</td>
                      <td {...cardCell("Skipped under a hold")}>{row.skippedHeld}</td>
                      <td {...cardCell("Unknown age")}>{row.unknownAge}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {report.byEventTruncated && <p className={styles.copy}>Only the events with the most records due are listed here. The totals above cover every event.</p>}
        </>
      )}
    </section>
  );
}
