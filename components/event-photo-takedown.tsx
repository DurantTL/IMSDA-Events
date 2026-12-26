"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { eventPhotoTakedownLabels, eventPhotoTakedownReasons } from "@/modules/event-photos/domain";
import styles from "@/components/attendee-event-photos.module.css";

export const eventPhotoTakedownSentText = "Request sent. The photo is hidden while event staff decide.";

/** The one "ask for this photo to be removed" form (#314), on the photos page and on a community photo post. */
export type EventPhotoTakedownDraft = { reason: string; detail: string };

export function EventPhotoTakedownRequest({ busy, draft, onChange, onSubmit, children, className, summaryClassName = styles.choice, formClassName }: {
  busy: boolean;
  /** What was typed before the form was drawn again. */
  draft?: EventPhotoTakedownDraft;
  /** Something is typed or chosen and not sent yet. */
  onChange: (draft: EventPhotoTakedownDraft) => void;
  onSubmit: (request: EventPhotoTakedownDraft) => void;
  children?: ReactNode;
  className?: string;
  summaryClassName?: string;
  formClassName?: string;
}) {
  // Open again only if it was drawn with something already typed.
  const [startOpen] = useState(Boolean(draft));
  function values(element: HTMLFormElement) {
    const form = new FormData(element);
    return { reason: String(form.get("reason") ?? ""), detail: String(form.get("detail") ?? "") };
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(values(event.currentTarget));
  }
  return (
    <details className={className} open={startOpen}>
      <summary className={summaryClassName}>Ask for this photo to be removed</summary>
      <form className={formClassName ?? styles.form} onChange={(event) => onChange(values(event.currentTarget))} onSubmit={submit}>
        <label className={styles.field}>
          <span>Reason</span>
          <select defaultValue={draft?.reason} name="reason">
            {eventPhotoTakedownReasons.map((reason) => <option key={reason} value={reason}>{eventPhotoTakedownLabels[reason]}</option>)}
          </select>
        </label>
        <label className={styles.field}>
          <span>Anything staff should know (optional)</span>
          <textarea defaultValue={draft?.detail} maxLength={500} name="detail" rows={3} />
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
