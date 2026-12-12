import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubLedgerNav } from "@/components/club-ledger-nav";
import { ExactValue, Money } from "@/components/exact-value";
import { GetFilterForm } from "@/components/get-filter-form";
import { PrintReportButton } from "@/components/print-report-button";
import styles from "@/components/club-dues.module.css";
import { formatPersonName } from "@/lib/person-name";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_LEDGER_FEATURE_KEY } from "@/modules/club-ledger/domain";
import { duesStatusLabels } from "@/modules/club-ledger/dues-domain";
import { loadYearEndSummary } from "@/modules/club-ledger/dues-repository";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Year-end summary" };
export const dynamic = "force-dynamic";

/**
 * The club ledger's year-end summary for the church treasurer (#1693), laid out to print: what was carried in, money in and
 * out by category, the ending balance, and the dues collected and still owed. The only people named are the members on the
 * dues list; there are no birth dates, contacts or health details anywhere on it. Same gate as the ledger.
 */
export default async function ClubLedgerSummaryPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ year?: string | string[]; clubYear?: string | string[] }>;
}) {
  const [{ organizationId }, { year, clubYear }] = await Promise.all([params, searchParams]);
  const access = await getClubRoleAccessForPage(organizationId);
  if (access.state !== "OK") return clubAccessClosed(access);
  if (!(await isClubFeatureEnabled(organizationId, CLUB_LEDGER_FEATURE_KEY))) notFound();
  if (!access.capabilities.editProfile) return clubAccessClosed({ state: "ROLE_NOT_ALLOWED" });
  const view = await loadYearEndSummary(organizationId, access.capabilities, year, clubYear);
  if (!view) notFound();
  const { summary, dues } = view;
  const base = `/account/clubs/${organizationId}/ledger/summary`;
  const categoryTable = (caption: string, rows: Array<{ category: string; cents: number }>, total: number, totalLabel: string) => (
    <div className={styles.tableScroll}>
      <table className={styles.printTable}>
        <caption className="sr-only">{caption}</caption>
        <thead><tr><th scope="col">Category</th><th scope="col">Amount</th></tr></thead>
        <tbody>
          {rows.length === 0
            ? <tr><td colSpan={2}>None</td></tr>
            : rows.map((row) => <tr key={row.category}><th scope="row">{row.category}</th><td><Money cents={row.cents} /></td></tr>)}
        </tbody>
        <tfoot><tr><th scope="row">{totalLabel}</th><td><Money cents={total} /></td></tr></tfoot>
      </table>
    </div>
  );
  return (
    <>
      <div className={styles.printTools}>
        <BackLink href={`/account/clubs/${organizationId}/ledger`}>Back to the ledger</BackLink>
        <PrintReportButton label="Print summary" primary />
      </div>
      <section aria-labelledby="club-summary-pick" className="public-manage-card">
        <h2 className="sr-only" id="club-summary-pick">Choose the years for the summary</h2>
        <ClubLedgerNav current="summary" organizationId={organizationId} />
        <GetFilterForm action={base} className={styles.filter}>
          <div className={styles.filterField}>
            <label htmlFor="club-summary-year">Ledger year</label>
            <select defaultValue={String(summary.year)} id="club-summary-year" key={summary.year} name="year">
              {view.years.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </div>
          <div className={styles.filterField}>
            <label htmlFor="club-summary-club-year">Club year for dues</label>
            <select defaultValue={dues.clubYear} id="club-summary-club-year" key={dues.clubYear} name="clubYear">
              {view.clubYearChoices.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </div>
          <button className="secondary-button" type="submit">Show summary</button>
        </GetFilterForm>
        <p className={styles.meta}>In the print window, choose Save as PDF to keep a file.</p>
      </section>
      <article aria-labelledby="club-summary-heading" className={styles.sheet}>
        <header className={styles.sheetHead}>
          <p className={styles.sheetClub}><ExactValue>{view.clubName}</ExactValue></p>
          <h2 className={styles.sheetTitle} id="club-summary-heading">{`Year-end summary, ${summary.year}`}</h2>
          <p className={styles.sheetNumber}>{`January 1 to December 31, ${summary.year}. Voided lines are left out.`}</p>
        </header>
        <dl className={styles.facts}>
          <div><dt>Carried in from earlier years</dt><dd className={styles.big}><Money cents={summary.openingBalanceCents} /></dd></div>
          <div><dt>Money in</dt><dd className={styles.big}><Money cents={summary.incomeCents} /></dd></div>
          <div><dt>Money out</dt><dd className={styles.big}><Money cents={summary.expenseCents} /></dd></div>
          <div><dt>{`Balance at end of ${summary.year}`}</dt><dd className={styles.big}><Money cents={summary.closingBalanceCents} /></dd></div>
        </dl>
        <h3 className={styles.sectionTitle}>Money in, by category</h3>
        {categoryTable(`Money in by category, ${summary.year}`, summary.incomeByCategory, summary.incomeCents, "Total money in")}
        <h3 className={styles.sectionTitle}>Money out, by category</h3>
        {categoryTable(`Money out by category, ${summary.year}`, summary.expenseByCategory, summary.expenseCents, "Total money out")}
        <h3 className={styles.sectionTitle}>{`Dues for club year ${dues.clubYear}`}</h3>
        {dues.isSet || dues.rows.length > 0 ? (
          <>
            <dl className={styles.facts}>
              <div><dt>Dues due</dt><dd><Money cents={dues.totals.dueCents} /></dd></div>
              <div><dt>Dues collected</dt><dd><Money cents={dues.totals.paidCents} /></dd></div>
              <div><dt>Dues still owed</dt><dd><Money cents={dues.totals.owedCents} /></dd></div>
              <div><dt>Members still owing</dt><dd>{`${dues.totals.membersOwing} of ${dues.totals.members}`}</dd></div>
            </dl>
            {dues.rows.length > 0 ? (
              <div className={styles.tableScroll}>
                <table className={styles.printTable}>
                  <caption className="sr-only">{`Dues list, club year ${dues.clubYear}`}</caption>
                  <thead><tr><th scope="col">Member</th><th scope="col">Due</th><th scope="col">Paid</th><th scope="col">Still owed</th><th className={styles.statusCol} scope="col">Status</th></tr></thead>
                  <tbody>
                    {dues.rows.map((row) => (
                      <tr key={row.memberId}>
                        <th scope="row"><ExactValue>{formatPersonName(row)}</ExactValue></th>
                        <td><Money cents={row.dueCents} /></td>
                        <td><Money cents={row.paidCents} /></td>
                        <td><Money cents={row.owedCents} /></td>
                        <td className={styles.statusCol}>{duesStatusLabels[row.status]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : <p className={styles.meta}>No dues were set for this club year.</p>}
        <p className={styles.sheetFoot}>{`${summary.lineCount} ${summary.lineCount === 1 ? "line" : "lines"} counted in ${summary.year}. Recorded in the club's own ledger; no payment was taken through this site.`}</p>
      </article>
    </>
  );
}
