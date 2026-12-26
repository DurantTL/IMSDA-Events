"use client";

import type { FormEvent, ReactNode } from "react";
import { eventPhotoTakedownLabels, eventPhotoTakedownReasons } from "@/modules/event-photos/domain";
import styles from "@/components/attendee-event-photos.module.css";

export const eventPhotoTakedownSentText = "Request sent. The photo is hidden while event staff decide.";

/** The one "ask for this photo to be removed" form (#314), on the photos page and on a community photo post. */
export function EventPhotoTakedownRequest({ busy, onChange, onSubmit, children, className, summaryClassName = styles.choice, formClassName }: {
  busy: boolean;
  /** Something is typed or chosen and not sent yet. */
  onChange: () => void;
  onSubmit: (request: { reason: string; detail: string }) => void;
  children?: ReactNode;
  className?: string;
  summaryClassName?: string;
  formClassName?: string;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSubmit({ reason: String(form.get("reason") ?? ""), detail: String(form.get("detail") ?? "") });
  }
  return (
    <details className={className}>
      <summary className={summaryClassName}>Ask for this photo to be removed</summary>
      <form className={formClassName ?? styles.form} onChange={onChange} onSubmit={submit}>
        <label className={styles.field}>
          <span>Reason</span>
          <select name="reason">
            {eventPhotoTakedownReasons.map((reason) => <option key={reason} value={reason}>{eventPhotoTakedownLabels[reason]}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          <span>Anything staff should know (optional)</span>
          <textarea maxLength={500} name="detail" rows={3} />
        </label>
        <p>The photo is hidden at once while event staff decide.</p>
        <div className={styles.actions}>
          <button className="secondary-button" disabled={busy} type="submit">Send removal request</button>
        </div>
        {children}
      </form>
    </details>
  );
}
