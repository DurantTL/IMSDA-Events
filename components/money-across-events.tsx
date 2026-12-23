import { Download } from "lucide-react";
import { GetFilterForm } from "@/components/get-filter-form";
import { ExportLink } from "@/components/export-link";
import { Money } from "@/components/exact-value";
import { withCurrentEvent } from "@/components/staff-navigation";
import { moneyNotes, moneySourceLabels, moneySources, type MoneyAcrossEvents } from "@/modules/payments/money-across-events-domain";
import { SquarePayoutRefresh } from "@/components/square-payout-refresh";
import { squareAmount, type SquareReadState, type SquareTotals } from "@/modules/payments/square-money-domain";
import { dateTimeInZone } from "@/lib/format-date-time";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import type { MoneyEventChoice } from "@/modules/payments/money-across-events-repository";
import styles from "@/components/money-across-events.module.css";

type Props = { allSelected: boolean; backHref: string; eventId: string; choices: MoneyEventChoice[]; data: MoneyAcrossEvents; squareState: SquareReadState };

/** A date-only value in the site's usual words. */
const day = (value: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));

/** A Square total in money, in words when Square has not reported it, or a dash with no card money. */
function SquareCell({ totals, cents }: { totals: SquareTotals; cents: number }) {
  const value = squareAmount(totals, cents);
  return typeof value === "number" ? <Money cents={value} /> : <>{value ?? "No card money"}</>;
}

export function MoneyAcrossEventsView({ allSelected, backHref, eventId, choices, data, squareState }: Props) {
  const { range, events, combined } = data;
  const chosen = new Set(events.map((line) => line.eventId));
  const query = new URLSearchParams([
    ...(allSelected ? [["all", "1"] as [string, string]] : events.map((line): [string, string] => ["chosen", line.eventId])),
    ...(range.from ? [["from", range.from] as [string, string]] : []),
    ...(range.to ? [["to", range.to] as [string, string]] : []),
  ]).toString();
  const download = (kind: "summary" | "transactions") => `/api/admin/money-report/export?kind=${kind}&${query}`;
  const failing = events.filter((line) => line.problems.length > 0);
  const dates = range.from && range.to ? `${day(range.from)} to ${day(range.to)}` : range.from ? `${day(range.from)} onward` : range.to ? `through ${day(range.to)}` : "all dates";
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
        </div>
      </div>

      <GetFilterForm className={styles.panel} aria-label="Choose events and dates">
        <input type="hidden" name="event" value={eventId} />
        <input type="hidden" name="picked" value="1" />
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
        <div className="button-pair">
          <button className="primary-button" type="submit">Show money</button>
          <a className="secondary-button" href={withCurrentEvent("/finance/money-report/events?all=1", eventId)}>All my events</a>
          <a className="secondary-button" href={withCurrentEvent("/finance/money-report/events", eventId)}>Clear filters</a>
        </div>
      </GetFilterForm>

      {events.length === 0 ? <p className={styles.note}>Choose at least one event.</p> : (
        <>
          {failing.length === 0
            ? <p className={styles.ok} role="status" data-testid="money-across-check">Registration and church invoice payments match each event&apos;s own records.</p>
            : <p className={styles.bad} role="alert" data-testid="money-across-check">{failing.length === 1 ? "1 event does" : `${failing.length} events do`} not add up. Do not rely on these totals until the finance office has looked into it.</p>}

          <section className={styles.panel} aria-labelledby="money-across-totals">
            <h3 className={styles.heading} id="money-across-totals">All chosen events, {dates}</h3>
            <div className="button-pair">
              <ExportLink className="secondary-button" href={download("summary")}><Download aria-hidden="true" size={17} /> Download totals</ExportLink>
              <ExportLink className="secondary-button" href={download("transactions")}><Download aria-hidden="true" size={17} /> Download every payment</ExportLink>
            </div>
            <dl className={styles.figures}>
              <div><dt>Money received</dt><dd><Money cents={combined.totals.receivedCents} /></dd></div>
              <div><dt>Refunded or voided</dt><dd><Money cents={combined.totals.returnedCents} /></dd></div>
              <div><dt>Net money</dt><dd><Money cents={combined.totals.netCents} /></dd></div>
              {sources.map((source) => <div key={source}><dt>{moneySourceLabels[source]} (net)</dt><dd><Money cents={combined.totals.bySource[source]} /></dd></div>)}
              <div><dt>Owed by registrants today</dt><dd><Money cents={combined.balances.outstandingCents} /></dd></div>
              <div><dt>Owed on church invoices today</dt><dd><Money cents={combined.balances.churchStillOwedCents} /></dd></div>
              <div><dt>Pending payments, not counted</dt><dd><Money cents={combined.notCounted.pendingCents} /></dd></div>
              <div><dt>Open card disputes</dt><dd><Money cents={combined.notCounted.openDisputeCents} /></dd></div>
              <div><dt>Lost card disputes, still counted as received</dt><dd><Money cents={combined.notCounted.lostDisputeCents} /></dd></div>
            </dl>
          </section>

          <section className={styles.panel} aria-labelledby="money-across-events">
            <h3 className={styles.heading} id="money-across-events">By event</h3>
            <div className="report-table-wrap">
              <table className="report-table table-cards" role="table">
                <thead>
                  <tr><th scope="col">Event</th><th scope="col">Received</th><th scope="col">Refunded or voided</th><th scope="col">Net money</th><th scope="col">Owed by registrants</th><th scope="col">Owed on church invoices</th></tr>
                </thead>
                <tbody>
                  {events.map((line) => (
                    <tr key={line.eventId}>
                      <th scope="row" data-label="Event">
                        <a className={styles.link} href={withCurrentEvent("/finance/money-report", line.eventId)}>{line.eventName}</a>
                        {line.problems.map((problem) => <span className={styles.problem} key={problem}>{problem}</span>)}
                        {line.notCounted.lostDisputeCents > 0 ? <span className={styles.problem}>Lost card disputes: <Money cents={line.notCounted.lostDisputeCents} /></span> : null}
                      </th>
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

      {events.length === 0 ? null : (
        <section className={styles.panel} aria-labelledby="money-across-square">
          <h3 className={styles.heading} id="money-across-square">Square fees and deposits for card payments made {dates}</h3>
          <p className={styles.note}>
            {!squareState.configured
              ? "Square is not set up on this site, so there are no fees or deposits to show. Ask the system administrator to set it up."
              : squareState.lastReadAt
                ? `Last read from Square ${dateTimeInZone(squareState.lastReadAt, CONFERENCE_TIME_ZONE)}. It is read again about every hour.`
                : "Square has not been read yet."}
          </p>
          {squareState.problem ? <p className={styles.bad} role="alert">{squareState.problem}</p> : null}
          {squareState.pendingPayouts > 0 ? <p className={styles.note} role="status">Bank deposits still being read: {squareState.pendingPayouts}. These figures are not complete yet.</p> : null}
          {combined.square.amountDiffersRows > 0 ? <p className={styles.bad} role="alert">{combined.square.amountDiffersRows === 1 ? "1 row has" : `${combined.square.amountDiffersRows} rows have`} a different amount in Square. The download names them.</p> : null}
          {combined.square.refundNotHereRows > 0 ? <p className={styles.bad} role="alert">Square shows a refund that is not recorded here on {combined.square.refundNotHereRows === 1 ? "1 payment" : `${combined.square.refundNotHereRows} payments`}, so the bank received less than these totals show. The download names them.</p> : null}
          {squareState.configured ? <SquarePayoutRefresh /> : null}
          <dl className={styles.figures}>
            <div><dt>Card money Square has reported</dt><dd><SquareCell totals={combined.square} cents={combined.square.reportedCents} /></dd></div>
            <div><dt>Square fees</dt><dd><SquareCell totals={combined.square} cents={combined.square.feeCents} /></dd></div>
            <div><dt>Reached the bank</dt><dd><SquareCell totals={combined.square} cents={combined.square.depositedCents} /></dd></div>
            <div><dt>On the way to the bank</dt><dd><SquareCell totals={combined.square} cents={combined.square.onTheWayCents} /></dd></div>
            <div><dt>Card money Square has not reported yet</dt><dd><Money cents={combined.square.notReportedCents} /></dd></div>
            <div><dt>Card money not matched to Square</dt><dd><Money cents={combined.square.notMatchedCents} /></dd></div>
            {combined.square.failedRows > 0 ? <div><dt>Card money in a failed deposit</dt><dd><Money cents={combined.square.failedCents} /></dd></div> : null}
          </dl>
          <div className="report-table-wrap">
            <table className="report-table table-cards" role="table">
              <thead>
                <tr><th scope="col">Event</th><th scope="col">Square fees</th><th scope="col">Reached the bank</th><th scope="col">On the way</th><th scope="col">Not reported yet</th><th scope="col">Not matched</th>{combined.square.failedRows > 0 ? <th scope="col">Failed deposit</th> : null}</tr>
              </thead>
              <tbody>
                {events.map((line) => (
                  <tr key={line.eventId}>
                    <th scope="row" data-label="Event">{line.eventName}</th>
                    <td data-label="Square fees"><SquareCell totals={line.square} cents={line.square.feeCents} /></td>
                    <td data-label="Reached the bank"><SquareCell totals={line.square} cents={line.square.depositedCents} /></td>
                    <td data-label="On the way"><SquareCell totals={line.square} cents={line.square.onTheWayCents} /></td>
                    <td data-label="Not reported yet"><Money cents={line.square.notReportedCents} /></td>
                    <td data-label="Not matched"><Money cents={line.square.notMatchedCents} /></td>
                    {combined.square.failedRows > 0 ? <td data-label="Failed deposit"><Money cents={line.square.failedCents} /></td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <ul className={styles.notes}>{moneyNotes.map((note) => <li key={note}>{note}</li>)}</ul>
    </section>
  );
}
