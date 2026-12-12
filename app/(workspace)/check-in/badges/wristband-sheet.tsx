import type { CSSProperties } from "react";
import type { WristbandLabel } from "@/modules/checkin/wristband-labels";
import styles from "./wristband-sheet.module.css";

/**
 * Printable Avery Presta 94203 wristband sheets (#683). Each label has the QR
 * code on the left and the child's name on the right. `qrSources` maps each QR
 * payload to its rendered image. While `final` is false the café value is not
 * configured: every label and every sheet is stamped SAMPLE, and on paper the sheets
 * are replaced by a "not printable" line.
 */
export function WristbandSheets({
  sheets,
  qrSources,
  final,
}: {
  sheets: Array<Array<WristbandLabel | null>>;
  qrSources: Record<string, string>;
  final: boolean;
}) {
  return (
    <div className="badge-sheet-stack">
      {!final && (
        <p className={styles.printBlocked}>Not printable: café value not set up</p>
      )}
      {sheets.map((sheet, sheetIndex) => (
        <section
          aria-label={`Wristband sheet ${sheetIndex + 1}`}
          className={`badge-sheet badge-sheet-avery-presta-94203 ${styles.sheet}${final ? "" : ` ${styles.draft}`}`}
          key={`sheet-${sheetIndex + 1}`}
        >
          {sheet.map((label, slotIndex) => (
            label ? (
              <article
                className={styles.label}
                key={`label-${sheetIndex + 1}-${slotIndex + 1}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  alt=""
                  aria-hidden="true"
                  className={styles.qr}
                  src={qrSources[label.qrPayload]}
                />
                <div className={styles.text}>
                  <strong
                    className={styles.name}
                    style={{ "--name-chars": Math.max(1, Array.from(label.name).length) } as CSSProperties}
                  >
                    {label.name}
                  </strong>
                  {!final && <span className={styles.sample}>SAMPLE</span>}
                </div>
              </article>
            ) : (
              <div
                aria-hidden="true"
                className={styles.empty}
                key={`empty-${sheetIndex + 1}-${slotIndex + 1}`}
              />
            )
          ))}
          {!final && (
            <div aria-hidden="true" className={styles.watermark}>
              Sample · not final
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
