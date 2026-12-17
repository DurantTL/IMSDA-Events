"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { RESPONSE_NOTE_MAX_LENGTH } from "@/modules/information-forms/response-filters";
import { savedMessage } from "@/components/form-message";
import styles from "./information-form-response-review.module.css";

/**
 * The handled tick and the staff note of one response (#2242). It sends to the staff review route, which checks the
 * same access as the responses page; nothing here decides who may write. The note is plain text, shown as typed.
 */
export function ResponseReviewControls({ reviewHref, handled, handledLine, note, noteLine }: {
  reviewHref: string;
  handled: boolean;
  /** "Handled by Name on date", or null when not handled. */
  handledLine: string | null;
  note: string;
  /** "Note last edited by Name on date", or null when there is no note. */
  noteLine: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState(note);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  // Keeps the typed note unless the saved one changed underneath, so a refresh after a save does not remount this (focus and the status stay).
  const [seenNote, setSeenNote] = useState(note);
  if (note !== seenNote) { setSeenNote(note); setDraft(note); }

  async function save(body: { handled?: boolean; note?: string }, done: string) {
    if (pending) return;
    setMessage("");
    setFailed(false);
    try {
      const response = await fetch(reviewHref, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) {
        const problem = await response.json().catch(() => null) as { message?: string } | null;
        setFailed(true);
        setMessage(problem?.message ?? "That could not be saved. Try again.");
        return;
      }
      setMessage(done);
      startTransition(() => router.refresh());
    } catch {
      setFailed(true);
      setMessage("That could not be saved. Check your connection and try again.");
    }
  }

  const unchanged = draft.trim() === note.trim();
  return (
    <section className={styles.review} aria-label="Staff follow-up">
      <h4 className={styles.title}>Staff follow-up</h4>
      <div className={styles.handled}>
        <button className={handled ? "secondary-button" : "primary-button"} aria-disabled={pending} onClick={() => save({ handled: !handled }, handled ? "Marked not handled." : "Marked handled.")} type="button">
          {handled ? "Mark not handled" : "Mark handled"}
        </button>
        <p className={styles.line}>{handledLine ?? "Not handled yet."}</p>
      </div>
      <label className={styles.noteField}>Staff note (only staff who can see these responses can read it)
        <textarea maxLength={RESPONSE_NOTE_MAX_LENGTH} name="note" onChange={(event) => setDraft(event.target.value)} rows={3} value={draft} />
      </label>
      <p className={styles.line}>{`${draft.length} of ${RESPONSE_NOTE_MAX_LENGTH} characters.`}{noteLine ? ` ${noteLine}` : ""}</p>
      <div className={styles.actions}>
        <button className="secondary-button" aria-disabled={pending || unchanged} onClick={() => { if (!unchanged) void save({ note: draft }, savedMessage()); }} type="button">Save note</button>
      </div>
      <p className={failed ? styles.error : styles.line} role={failed ? "alert" : "status"}>{message}</p>
    </section>
  );
}
