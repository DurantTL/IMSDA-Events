import { Download } from "lucide-react";
import { ExportLink } from "@/components/export-link";
import { Money } from "@/components/exact-value";
import { withCurrentEvent } from "@/components/staff-navigation";
import { describeRange, moneyNotes, moneySourceLabels, moneySources, type MoneyAcrossEvents } from "@/modules/payments/money-across-events-domain";
import type { MoneyEventChoice } from "@/modules/payments/money-across-events-repository";
import styles from "@/components/money-across-events.module.css";

type Props = { backHref: string; eventId: string; choices: MoneyEventChoice[]; data: MoneyAcrossEvents };

export function MoneyAcrossEventsView({ backHref, eventId, choices, data }: Props) {
  const { range, events, combined } = data;
  const chosen = new Set(events.map((line) => line.eventId));
  const query = new URLSearchParams([
    ...events.map((line): [string, string] => ["chosen", line.eventId]),
    ...(range.from ? [["from", range.from] as [string, string]] : []),
    ...(range.to ? [["to", range.to] as [string, string]] : []),
  ]).toString();
  const download = (kind: "summary" | "transactions") => `/api/admin/money-report/export?kind=${kind}&${query}`;
  const failing = events.filter((line) => line.problems.length > 0);
  const sources = moneySources.filter((source) => events.some((line) => line.totals.bySource[source] !== 0));
  return (
    <section className={`page-stack ${styles.stack}`}>
      <div className="page-intro">
        <div>
          <p className="eyebrow">Financial operations</p>
          <h2>Money across events</h2>
          <p>Money received and paid back for the events and dates you choose. It only reads: it never charges, refunds or changes a balance.</p>
        </div>
        <div className="page-intro-actions button-pair">
          <a className="secondary-button" href={backHref}>One event</a>
          {events.length > 0 ? (
            <>
              <ExportLink className="secondary-button" href={download("summary")}><Download aria-hidden="true" size={17} /> Download totals</ExportLink>
              <ExportLink className="secondary-button" href={download("transactions")}><Download aria-hidden="true" size={17} /> Download every payment</ExportLink>
            </>
          ) : null}
        </div>
      </div>

      <form className={styles.panel} method="get" aria-label="Choose events and dates">
        <input type="hidden" name="event" value={eventId} />
        <div className={styles.dates}>
          <label className={styles.field}>From<input type="date" name="from" defaultValue={range.from ?? ""} /></label>
          <label className={styles.field}>To<input type="date" name="to" defaultValue={range.to ?? ""} /></label>
        </div>
        <fieldset className={styles.events}>
          <legend className={styles.legend}>Events</legend>
          {choices.map((choice) => (
            <label className={styles.choice} key={choice.id}>
              <input type="checkbox" name="chosen" value={choice.id} defaultChecked={chosen.has(choice.id)} />
              <span>{choice.name}{choice.archived ? " (archived)" : ""}</span>
            </label>
          ))}
        </fieldset>
        <div className="button-pair"><button className="primary-button" type="submit">Show money</button></div>
      </form>

      {events.length === 0 ? <p className={styles.note}>Choose at least one event.</p> : (
        <>
          {failing.length === 0
            ? <p className={styles.ok} role="status" data-testid="money-across-check">Registration and church invoice payments match each event&apos;s own records.</p>
            : <p className={styles.bad} role="alert" data-testid="money-across-check">{failing.length === 1 ? "1 event does" : `${failing.length} events do`} not add up. Do not rely on these totals until the finance office has looked into it.</p>}

          <section className={styles.panel} aria-labelledby="money-across-totals">
            <h3 className={styles.heading} id="money-across-totals">All chosen events, {describeRange(range)}</h3>
            <dl className={styles.figures}>
              <div><dt>Money received</dt><dd><Money cents={combined.totals.receivedCents} /></dd></div>
              <div><dt>Refunded or voided</dt><dd><Money cents={combined.totals.returnedCents} /></dd></div>
              <div><dt>Net money</dt><dd><Money cents={combined.totals.netCents} /></dd></div>
              {sources.map((source) => <div key={source}><dt>{moneySourceLabels[source]} (net)</dt><dd><Money cents={combined.totals.bySource[source]} /></dd></div>)}
              <div><dt>Owed by registrants today</dt><dd><Money cents={combined.balances.outstandingCents} /></dd></div>
              <div><dt>Owed on church invoices today</dt><dd><Money cents={combined.balances.churchStillOwedCents} /></dd></div>
            </dl>
          </section>

          <section className={styles.panel} aria-labelledby="money-across-events">
            <h3 className={styles.heading} id="money-across-events">By event</h3>
            <div className="table-wrap">
              <table className="table-cards">
                <thead>
                  <tr><th scope="col">Event</th><th scope="col">Received</th><th scope="col">Refunded or voided</th><th scope="col">Net money</th><th scope="col">Owed by registrants</th><th scope="col">Owed on church invoices</th></tr>
                </thead>
                <tbody>
                  {events.map((line) => (
                    <tr key={line.eventId}>
                      <td data-label="Event">
                        <a className={styles.link} href={withCurrentEvent("/finance/money-report", line.eventId)}>{line.eventName}</a>
                        {line.problems.map((problem) => <span className={styles.problem} key={problem}>{problem}</span>)}
                      </td>
                      <td data-label="Received"><Money cents={line.totals.receivedCents} /></td>
                      <td data-label="Refunded or voided"><Money cents={line.totals.returnedCents} /></td>
                      <td data-label="Net money"><Money cents={line.totals.netCents} /></td>
                      <td data-label="Owed by registrants"><Money cents={line.balances.outstandingCents} /></td>
                      <td data-label="Owed on church invoices"><Money cents={line.balances.churchStillOwedCents} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      <ul className={styles.notes}>{moneyNotes.map((note) => <li key={note}>{note}</li>)}</ul>
    </section>
  );
}
