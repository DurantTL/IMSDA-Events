import { NavigationLink as Link } from "@/components/navigation-link";
import { formatMasterGuideDate } from "@/modules/master-guide/domain";
import type { CandidateRelatedRecords } from "@/modules/master-guide/related-records";
import styles from "./master-guide-checklist.module.css";

const screeningLabels = {
  CLEAR: "Clear",
  FLAGGED: "Expiring soon",
  NOT_COMPLIANT: "Not in compliance",
  NO_RECORD: "No record",
  NOT_ADULT: "Shown only for adults and staff on this year's roster",
} as const;

/** What is already on file about a candidate (#1698), to help fill in the checklist. It never ticks a line. */
export function MasterGuideRecords({ organizationId, records }: { organizationId: string; records: CandidateRelatedRecords }) {
  const base = `/account/clubs/${organizationId}`;
  return (
    <section aria-labelledby="master-guide-records-heading" className={styles.records}>
      <h3 className={styles.heading} id="master-guide-records-heading">Already on file</h3>
      <p className={styles.open}>For help with the checklist. Nothing here records an item for you.</p>

      {records.screening && (
        <div>
          <p className={styles.done}>Sterling Volunteers: {screeningLabels[records.screening]}</p>
          <Link className={styles.sourceLink} href={`${base}/roster`}>Open the roster</Link>
        </div>
      )}

      {records.training && (
        <div>
          <p className={styles.done}>Staff training records</p>
          {records.training === "NOT_ADULT"
            ? <p className={styles.open}>{screeningLabels.NOT_ADULT}.</p>
            : records.training.length === 0
            ? <p className={styles.open}>None recorded.</p>
            : (
              <ul className={styles.sectionCounts}>
                {records.training.map((record) => (
                  <li key={record.id}>
                    {record.label}, completed {formatMasterGuideDate(record.completedOn)}
                    {record.expiresOn ? `, expires ${formatMasterGuideDate(record.expiresOn)}` : ""}
                  </li>
                ))}
              </ul>
            )}
          <Link className={styles.sourceLink} href={`${base}/staff-training`}>Open staff training records</Link>
        </div>
      )}
    </section>
  );
}
