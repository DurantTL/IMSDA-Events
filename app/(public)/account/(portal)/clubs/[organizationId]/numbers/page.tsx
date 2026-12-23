import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { cardCell } from "@/components/table-card-labels";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { isClubFormsRole } from "@/modules/club-forms/domain";
import { buildOwnClubAnalytics } from "@/modules/club-analytics/page-model";
import { ACTIVE_WINDOW_DAYS, CLUB_MODULES, clubModuleLabel } from "@/modules/club-analytics/domain";
import { resolveAreaClubYear } from "@/modules/club-reports/area-export";
import { yearLabel } from "@/modules/club-rosters/home-view";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";
import { logError } from "@/lib/logger";
import styles from "./numbers.module.css";

export const metadata: Metadata = { title: "Club numbers" };
export const dynamic = "force-dynamic";

const percent = (value: number | null) => (value === null ? "None submitted" : `${value}%`);

function Table({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return (
    <div className={`report-table-wrap ${styles.tableWrap}`}>
      <table role="table" className="report-table table-cards">
        <caption>{caption}</caption>
        <thead role="rowgroup"><tr role="row">{head.map((label) => <th key={label} role="columnheader" scope="col">{label}</th>)}</tr></thead>
        <tbody role="rowgroup">
          {rows.length === 0 ? <tr role="row"><td role="cell" colSpan={head.length}>Nothing counted yet.</td></tr> : rows.map((row) => (
            <tr role="row" key={row[0]}>{row.map((cell, index) => (index === 0 ? <th key={index} role="rowheader" scope="row">{cell}</th> : <td key={index} {...cardCell(head[index] ?? null)}>{cell}</td>))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Club numbers (#1560): what this club did in the portal and how its Monthly Records are going, for the club's own director
 * and deputy. Only this club is read. Counts and names of portal parts only: no member, child or family, no money amount and
 * nothing the club typed. The role check is here, on the server, as well as in the menu.
 */
export default async function ClubNumbersPage({ params, searchParams }: { params: Promise<{ organizationId: string }>; searchParams: Promise<{ year?: string | string[] }> }) {
  const [{ organizationId }, { year }] = await Promise.all([params, searchParams]);
  const access = await getClubRoleAccessForPage(organizationId);
  if (access.state !== "OK") return clubAccessClosed(access);
  if (!isClubFormsRole(access.club.role)) return clubAccessClosed({ state: "ROLE_NOT_ALLOWED" });
  const now = new Date();
  const clubYear = resolveAreaClubYear(typeof year === "string" ? year : undefined, now);
  const model = await buildOwnClubAnalytics(organizationId, now, clubYear).catch((error: unknown) => {
    // Logged without club or person data.
    logError("Club numbers read failed", error);
    return "failed" as const;
  });
  if (model === null) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={base}>Back to club home</BackLink>
      <section aria-labelledby="club-numbers-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{`Club year ${yearLabel(clubYear)}`}</p>
          <h2 id="club-numbers-heading">Club numbers</h2>
        </div>
        <p className="quiet-copy">
          What your club did in the portal and how your Monthly Records are going. Only your club is counted. These come from records the portal already keeps; nothing new is tracked, and no member, child, family or money amount appears here. Months are Central time.
        </p>
        {model === "failed" ? (
          <p role="alert">Club numbers are unavailable right now. Please try again in a few minutes. This is not a zero.</p>
        ) : (
          <>
            <ul aria-label="Club headline numbers" className={styles.tiles}>
              <li><strong>{model.lastActivityOn ? formatInConferenceTime(new Date(`${model.lastActivityOn}T12:00:00Z`), { month: "short", day: "numeric", year: "numeric" }) : "None"}</strong><span>{model.lastActivityOn ? "Latest activity" : "No activity in the last 12 months"}</span></li>
              <li><strong>{model.partsUsedLast90.length} of {CLUB_MODULES.length}</strong><span>Parts of the portal used in the last {ACTIVE_WINDOW_DAYS} days</span></li>
              <li><strong>{model.recordsByMonth.filter((row) => row.closed && row.submitted > 0).length} of {model.recordsByMonth.filter((row) => row.closed && !row.adventurer).length}</strong><span>Monthly Records submitted for past months this year</span></li>
            </ul>

            <section aria-labelledby="club-numbers-records">
              <h3 id="club-numbers-records">Monthly Records</h3>
              <p className="quiet-copy">A record is due on the 10th of the next month and is on time when it was first submitted by then. Missing means owed, not submitted and past the due date.</p>
              <Table
                caption={`Monthly Records by month, club year ${yearLabel(clubYear)}`}
                head={["Month", "Status", "On time"]}
                rows={model.recordsByMonth.map((row) => [row.label, row.adventurer ? "Adventurer report" : row.due === 0 ? "Not due" : row.submitted > 0 ? "Submitted" : row.closed ? "Missing" : "Not yet due", row.submitted > 0 ? (row.onTime > 0 ? "Yes" : "Late") : row.closed && row.due > 0 ? "No" : "Not applicable"])}
              />
              <Table
                caption="Monthly Records by club year (months already past their due date)"
                head={["Club year", "Due", "Submitted", "On time", "Late", "Missing", "On time share"]}
                rows={model.recordsByYear.map((row) => [yearLabel(row.clubYear), String(row.due), String(row.submitted), String(row.onTime), String(row.late), String(row.missing), percent(row.onTimePercent)])}
              />
            </section>

            <section aria-labelledby="club-numbers-parts">
              <h3 id="club-numbers-parts">Parts of the portal you use</h3>
              <Table
                caption={`Parts of the portal your club used, last ${ACTIVE_WINDOW_DAYS} days and last 12 months`}
                head={["Part of the portal", `Last ${ACTIVE_WINDOW_DAYS} days`, "Last 12 months", "What counts as use"]}
                rows={model.parts.map((row) => [row.label, row.usedLast90 ? "Used" : "Not used", row.usedLast12Months ? "Used" : "Not used", row.means])}
              />
              <Table
                caption="Parts of the portal your club used, by month"
                head={["Month", "Parts used"]}
                rows={model.activeMonths.map((row) => [row.label, row.parts.length === 0 ? "None" : row.parts.map(clubModuleLabel).join(", ")])}
              />
            </section>

            <section aria-labelledby="club-numbers-items">
              <h3 id="club-numbers-items">Forms and orders</h3>
              <Table
                caption="Forms and orders in each of the last 12 months"
                head={["Month", "Forms submitted", "Replies to club-made forms", "Orders placed"]}
                rows={model.itemsByMonth.map((row) => [row.label, String(row.formsSubmitted), String(row.madeFormReplies), String(row.ordersPlaced)])}
              />
            </section>
          </>
        )}
      </section>
    </>
  );
}
