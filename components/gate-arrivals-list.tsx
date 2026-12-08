import { ExportLink } from "@/components/export-link";
import type { GateArrivalRow } from "@/modules/checkin-stations/gate-service";
import styles from "@/components/gate-arrivals-list.module.css";

/**
 * The gate arrival list of an event (#1684), newest first: name, club and when, nothing else about the person. Shown to
 * whoever can use gate mode, and still shown after gate mode is switched off, because the arrivals are kept. The CSV link
 * goes through the shared export link (rule B11).
 */
export function GateArrivalsList({ arrivals, total, exportHref, headingLevel = 3 }: {
  arrivals: readonly GateArrivalRow[];
  total: number;
  exportHref: string;
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section className={styles.arrivals} aria-labelledby="gate-arrivals-title">
      <div className={styles.arrivalsHead}>
        <Heading id="gate-arrivals-title">Gate arrivals{total > 0 ? ` (${total})` : ""}</Heading>
        {total > 0 && <ExportLink className={`secondary-button ${styles.arrivalsDownload}`} href={exportHref}>Download CSV</ExportLink>}
      </div>
      {arrivals.length === 0 ? (
        <p className={styles.arrivalsHelp}>No one has been logged at the gate yet.</p>
      ) : (
        <>
          <ul className={styles.arrivalsList}>
            {arrivals.map((row) => (
              <li key={row.id}>
                <span><strong translate="no">{row.displayName}</strong>{row.clubName ? <> <span className={styles.arrivalsClub} translate="no">{row.clubName}</span></> : null}</span>
                <span>{row.arrivedAtLabel}</span>
              </li>
            ))}
          </ul>
          {total > arrivals.length && <p className={styles.arrivalsHelp}>The latest {arrivals.length} of {total} are listed here. The CSV has them all.</p>}
        </>
      )}
    </section>
  );
}
