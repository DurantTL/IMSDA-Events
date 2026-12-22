"use client";

import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { formatPersonName } from "@/lib/person-name";
import type { NameLabel } from "@/modules/checkin/name-label";
import { fitNameLabel, nameLabelFitChars } from "@/modules/checkin/name-label";
import styles from "@/app/(workspace)/check-in/name-label/name-label.module.css";

/**
 * The printed label. The server's size is a first guess from the character
 * count; once on screen the text is measured, because letter widths vary too
 * much for a count to keep every name whole on the roll.
 */
export function NameLabelCard({ label }: { label: NameLabel }) {
  const card = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const fit = () => fitNameLabel(element);
    fit();
    // Measure again once the web font has replaced the fallback.
    void document.fonts?.ready.then(fit);
  }, [label.firstName, label.lastName, label.eventName]);

  return (
    <article aria-label={`Name label for ${formatPersonName(label)}`} className={styles.label} ref={card}>
      <span className={styles.event}>{label.eventName}</span>
      <div className={styles.names} data-names>
        <strong className={styles.first} data-name style={{ "--name-chars": nameLabelFitChars(label.firstName) } as CSSProperties} translate="no">
          {label.firstName}
        </strong>
        <strong className={styles.last} data-name style={{ "--name-chars": nameLabelFitChars(label.lastName) } as CSSProperties} translate="no">
          {label.lastName}
        </strong>
      </div>
      <span className={styles.type}>{label.attendeeTypeLabel}</span>
    </article>
  );
}
