import type { CSSProperties } from "react";
import type { WristbandLabel } from "@/modules/checkin/wristband-labels";
import styles from "./wristband-sheet.module.css";

/**
 * Printable Avery Presta 94203 wristband sheets (#683). Each label has the QR
 * code on the left and the child's name on the right. `qrSources` maps each QR
 * payload to its rendered image. The QR text is the registration's confirmation
 * code (uppercase), which the café scanner matches to a meal ticket's reg_id.
 */
export function WristbandSheets({
  sheets,
  qrSources,
}: {
  sheets: Array<Array<WristbandLabel | null>>;
  qrSources: Record<string, string>;
}) {
  return (
    <div className="badge-sheet-stack">
      {sheets.map((sheet, sheetIndex) => (
        <section
          aria-label={`Wristband sheet ${sheetIndex + 1}`}
          className="badge-sheet badge-sheet-avery-presta-94203"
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
        </section>
      ))}
    </div>
  );
}
