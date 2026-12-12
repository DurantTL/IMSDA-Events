import Link from "next/link";
import styles from "./club-tools.module.css";
import { clubFeatureSwitchId, clubOptionalFeatureDefinitions } from "@/modules/club-features/domain";
import { clubToolLabels, clubToolPaths, clubToolSummaries } from "@/modules/club-features/tools";
import type { ClubToolsView } from "@/modules/club-features/tools-repository";

/**
 * The Club tools page body (#2104): the turned-on optional features this role can open, then (director and deputy only,
 * decided by the loader) the ones still off, each linking to its switch in Club settings. A tile is a link and grants
 * nothing; the feature page checks the role and the switch again.
 */
export function ClubTools({ base, view }: { base: string; view: ClubToolsView }) {
  return (
    <>
      <section aria-labelledby="club-tools-on-heading" className={styles.section}>
        <h3 className={styles.sectionHeading} id="club-tools-on-heading">Turned on</h3>
        <ul className={styles.grid}>
          {view.on.map(({ key, status }) => (
            <li className={styles.tile} data-tool={key} key={key}>
              <h4 className={styles.tileTitle}>{clubToolLabels[key]}</h4>
              <p className={styles.tileText}>{clubToolSummaries[key]}</p>
              <details className={styles.more}>
                <summary>What this does</summary>
                <p className={styles.moreText}>{clubOptionalFeatureDefinitions[key].description}</p>
              </details>
              {status && <p className={styles.status}>{status}</p>}
              <Link aria-label={`Open ${clubToolLabels[key]}`} className={styles.open} href={`${base}/${clubToolPaths[key]}`}>Open</Link>
            </li>
          ))}
        </ul>
      </section>
      {view.available.length > 0 && (
        <section aria-labelledby="club-tools-off-heading" className={styles.section}>
          <h3 className={styles.sectionHeading} id="club-tools-off-heading">Available to turn on</h3>
          <ul className={styles.grid}>
            {view.available.map((key) => (
              <li className={`${styles.tile} ${styles.tileOff}`} data-tool-off={key} key={key}>
                <h4 className={styles.tileTitle}>{clubToolLabels[key]}</h4>
                <p className={styles.tileText}>{clubToolSummaries[key]}</p>
                <details className={styles.more}>
                  <summary>What this does</summary>
                  <p className={styles.moreText}>{clubOptionalFeatureDefinitions[key].description}</p>
                </details>
                <Link aria-label={`Turn on ${clubToolLabels[key]} in Club settings`} className={styles.open} href={`${base}/club-info#${clubFeatureSwitchId(key)}`}>Turn on in Club settings</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
