import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { ConstituencyDeclareOpen, ConstituencyResetForm, ConstituencySettingsForm } from "@/components/constituency-session-controls";
import { ConstituencySavedNotice } from "@/components/constituency-saved-notice";
import styles from "@/components/constituency-session.module.css";
import { ExportLink } from "@/components/export-link";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { cardCell } from "@/components/table-card-labels";
import { dateTimeInZone } from "@/lib/format-date-time";
import { firstParam } from "@/lib/search-params";
import { CONSTITUENCY_MODULE_KEY } from "@/modules/constituency-session/domain";
import { checkInBuckets, churchProgress, computeQuorum } from "@/modules/constituency-session/checkin-domain";
import { findStaffDisplayName, getSessionSettings, listSeats } from "@/modules/constituency-session/checkin-repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.constituencyQuorum, robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const BASE = "/more/constituency-session/quorum";
const LIST = "/more/constituency-session";

const savedWords: Record<string, string> = {
  settings: "Saved. The session settings are updated.",
  opened: "Saved. The meeting is declared open.",
  reset: "Saved. Every check-in and the declared-open moment are cleared.",
};

/**
 * The quorum dashboard (#2047, slice 2): regular delegates present against the quorum, delegates at large shown apart and never
 * counted, check-ins by 15-minute bucket, the churches with the most seats still to fill, the "meeting declared open" moment,
 * session settings and the dry-run reset. System administrator only, module on. Totals are counts: no name appears except the
 * staff member who declared the meeting open.
 */
export default async function ConstituencyQuorumPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { event, user } = await resolveEventContext(firstParam(params.event));
  if (user.globalRole !== "SYSTEM_ADMIN") {
    return (
      <>
        <PageHeader title={staffPageTitles.constituencyQuorum} />
        <AccessRestricted title="The quorum dashboard is restricted" detail="Delegate check-in is limited to conference system administrators." whoToAsk="a system administrator" />
      </>
    );
  }
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  if (!(await isModuleEnabled(event.id, CONSTITUENCY_MODULE_KEY))) {
    return (
      <>
        <PageHeader description="The live quorum for the conference constituency session." title={staffPageTitles.constituencyQuorum} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The constituency session is off for this event, so there is no quorum here.</p>
            <Link className="secondary-button" href={`/more/features?${eventQuery}`}>Turn it on in Event features</Link>
          </div>
        </section>
      </>
    );
  }

  const [rows, settings] = await Promise.all([listSeats(event.id), getSessionSettings(event.id)]);
  const quorum = computeQuorum(rows, settings);
  const churches = churchProgress(rows);
  const buckets = checkInBuckets(rows);
  const openedBy = quorum.meetingDeclaredOpen ? await findStaffDisplayName(settings.meetingOpenedByUserId) : null;
  const pageHref = `${BASE}?${eventQuery}`;
  const savedKind = firstParam(params.saved);
  const savedNote = savedKind && Object.hasOwn(savedWords, savedKind) ? savedWords[savedKind] : "";
  const time = (value: Date | null) => dateTimeInZone(value?.toISOString() ?? null, event.timezone);

  const quorumLine = quorum.meetingDeclaredOpen
    ? "Quorum: declared by the meeting"
    : quorum.regularTotal === 0
      ? "Quorum: no regular delegates on the list yet"
      : quorum.quorumMet
        ? `Quorum met: ${quorum.regularPresent} of ${quorum.regularTotal} regular delegates present (${quorum.seatsNeeded} needed)`
        : `Quorum not met: ${quorum.regularPresent} of ${quorum.regularTotal} regular delegates present, ${quorum.seatsShort} more needed (${quorum.seatsNeeded} for ${quorum.quorumPercent} percent)`;

  const stats: Array<{ label: string; value: string }> = [
    { label: "Regular delegates", value: String(quorum.regularTotal) },
    { label: "Regular delegates present", value: String(quorum.regularPresent) },
    { label: "Still to arrive", value: String(quorum.regularPending) },
    { label: "Percent present", value: `${quorum.percentPresent}%` },
    { label: `Quorum threshold (${quorum.quorumPercent}%)`, value: `${quorum.seatsNeeded} delegates` },
  ];

  return (
    <section className="page-stack">
      <PageHeader
        description="Regular delegates present against the quorum, updated each time this page loads. Delegates at large never count toward it."
        secondary={<ExportLink className="secondary-button" href={`/api/events/${encodeURIComponent(event.id)}/constituency/check-in/export`}><Download aria-hidden="true" size={16} /> Download checked-in CSV</ExportLink>}
        title={staffPageTitles.constituencyQuorum}
      />

      {savedNote && <ConstituencySavedNotice key={savedKind} message={savedNote} />}

      <nav aria-label="Constituency session pages" className={styles.row}>
        <Link className="secondary-button" href={`${LIST}?${eventQuery}`}>Delegate list</Link>
        <Link className="secondary-button" href={`${LIST}/check-in?${eventQuery}`}>Check-in station</Link>
        <Link className="secondary-button" href={`${LIST}/badges?${eventQuery}`}>Delegate badges</Link>
      </nav>

      <section aria-labelledby="quorum-heading" className="panel page-stack">
        <h2 id="quorum-heading">Quorum</h2>
        <p className={styles.quorumLine} role="status">{quorumLine}</p>
        <ul aria-label="Regular delegate totals" className={styles.statGrid}>
          {stats.map((stat) => (
            <li className={styles.stat} key={stat.label}>
              <span className={styles.statValue}>{stat.value}</span>
              <span className={styles.statLabel}>{stat.label}</span>
            </li>
          ))}
        </ul>
        <p className={styles.note}>
          Present counts regular delegates checked in ({quorum.regularCheckedIn}) and seats an alternate fills ({quorum.regularRepresented}), each seat once.
          {settings.virtualAllowed || quorum.virtualCheckedIn > 0 ? ` Of those seats, ${quorum.inPersonPresent} are in person and ${quorum.virtualPresent} are virtual.` : ""}
        </p>
        {quorum.virtualCheckedIn > 0 && (
          <p className={styles.note}>{quorum.virtualCheckedIn} {quorum.virtualCheckedIn === 1 ? "delegate is" : "delegates are"} checked in virtually. Virtual attendance cannot be turned off until {quorum.virtualCheckedIn === 1 ? "that check-in is" : "those check-ins are"} undone.</p>
        )}
        {quorum.meetingDeclaredOpen ? (
          <p className={styles.note}>The meeting was declared open on {time(settings.meetingOpenedAt)}{openedBy ? <> by <span translate="no">{openedBy}</span></> : ""}. Once it is open, the delegates present constitute a quorum.</p>
        ) : (
          <ConstituencyDeclareOpen eventId={event.id} listHref={pageHref} present={quorum.regularPresent} quorumMet={quorum.quorumMet} seatsNeeded={quorum.seatsNeeded} />
        )}
      </section>

      <section aria-labelledby="others-heading" className="panel page-stack">
        <h2 id="others-heading">Not counted toward the quorum</h2>
        <ul className="choice-filter-counts">
          <li><span className="count-badge"><span>Delegates at large present</span><strong>{quorum.atLarge.present} of {quorum.atLarge.total}</strong></span></li>
          <li><span className="count-badge"><span>Alternates checked in</span><strong>{quorum.alternates.present} of {quorum.alternates.total}</strong></span></li>
          <li><span className="count-badge"><span>Alternates in an absent delegate&apos;s seat</span><strong>{quorum.alternates.standingIn}</strong></span></li>
          <li><span className="count-badge"><span>Observers checked in</span><strong>{quorum.observers.present} of {quorum.observers.total}</strong></span></li>
        </ul>
        <p className={styles.note}>An alternate counts only through the seat they fill, which is already in the regular delegates present above.</p>
      </section>

      <section aria-labelledby="times-heading" className="panel page-stack">
        <h2 id="times-heading">Check-ins over time</h2>
        <div className="table-scroll">
          <table className="report-table table-cards" role="table">
            <caption className="sr-only">Check-ins in 15-minute periods</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Period starting</th>
                <th role="columnheader" scope="col">Checked in</th>
                <th role="columnheader" scope="col">Total so far</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {buckets.length === 0 && <tr role="row"><td colSpan={3} role="cell">No one is checked in yet.</td></tr>}
              {buckets.map((bucket) => (
                <tr key={bucket.start.toISOString()} role="row">
                  <th role="rowheader" scope="row">{time(bucket.start)}</th>
                  <td {...cardCell("Checked in")}>{bucket.count}</td>
                  <td {...cardCell("Total so far")}>{bucket.cumulative}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="churches-heading" className="panel page-stack">
        <h2 id="churches-heading">Churches with seats still to fill</h2>
        <div className="table-scroll">
          <table className="report-table table-cards" role="table">
            <caption className="sr-only">Regular delegates present and remaining, by church</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Church</th>
                <th role="columnheader" scope="col">Present</th>
                <th role="columnheader" scope="col">Remaining</th>
                <th role="columnheader" scope="col">Seats</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {churches.length === 0 && <tr role="row"><td colSpan={4} role="cell">No regular delegates are on the list yet.</td></tr>}
              {churches.map((church) => (
                <tr key={church.churchName} role="row">
                  <th role="rowheader" scope="row"><span translate="no">{church.churchName}</span></th>
                  <td {...cardCell("Present")}>{church.present}</td>
                  <td {...cardCell("Remaining")}>{church.remaining}</td>
                  <td {...cardCell("Seats")}>{church.regularTotal}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={styles.note}>The ten churches with the most seats still to fill.</p>
      </section>

      <ConstituencySettingsForm eventId={event.id} listHref={pageHref} quorumPercent={settings.quorumPercent} virtualAllowed={settings.virtualAllowed} majorFractionFrom={settings.majorFractionFrom} />
      <ConstituencyResetForm eventId={event.id} exportHref={`/api/events/${encodeURIComponent(event.id)}/constituency/check-in/export`} listHref={pageHref} meetingOpen={quorum.meetingDeclaredOpen} />
    </section>
  );
}
