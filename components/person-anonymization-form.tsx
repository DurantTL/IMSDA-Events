"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { notSavedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { mergedRecordsText, recordResultText, type RecordSummary } from "@/components/person-anonymization-text";
import styles from "@/components/person-anonymization.module.css";

/** Kept in step with `modules/people/anonymization-staff.ts` (a test compares them). */
export const ANONYMIZATION_CONFIRMATION_WORD = "ANONYMIZE";
export const ANONYMIZATION_REASON_MIN = 5;

type FormFileCounts = { deleted: number; keptOnHold: number; failed: number; onSharedRegistrations: number };
type MergedRecords = { count: number; formFiles: number };

/** What happened to the person's uploaded form files, in plain words. Null means they could not be checked. */
export function formFileResultText(counts: FormFileCounts | null) {
  if (!counts) return "Uploaded form files could not be checked. The scheduled clean-up will try again.";
  const files = (count: number) => `${count} uploaded form ${count === 1 ? "file" : "files"}`;
  return [
    `Deleted ${files(counts.deleted)}.`,
    counts.keptOnHold > 0 ? `Kept ${files(counts.keptOnHold)} on a retention hold.` : "",
    counts.failed > 0 ? `${files(counts.failed)} could not be deleted yet. The scheduled clean-up will try again.` : "",
    counts.onSharedRegistrations > 0 ? `Not deleted: ${files(counts.onSharedRegistrations)} on shared registrations, check by hand.` : "",
  ].filter(Boolean).join(" ");
}

/**
 * The confirm step (#1519): a reason and the typed word. The button stays off until both are right, and the server checks
 * them again. A finished anonymization cannot be undone from this screen.
 */
export function PersonAnonymizationForm({ personId, alreadyAnonymized, mergedRecords, hasLeftovers = false }: { personId: string; alreadyAnonymized: boolean; mergedRecords: MergedRecords; hasLeftovers?: boolean }) {
  const id = useId();
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });
  const [done, setDone] = useState(false);
  const [formFiles, setFormFiles] = useState<FormFileCounts | null>(null);
  const [merged, setMerged] = useState<MergedRecords | null>(null);
  const [records, setRecords] = useState<RecordSummary | null>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  useUnsavedChangesGuard(reason !== "" || typed !== "");
  const ready = reason.trim().length >= ANONYMIZATION_REASON_MIN && typed.trim() === ANONYMIZATION_CONFIRMATION_WORD;

  // The result slot is mounted before it fills; once it says "Anonymized." focus moves to it.
  useEffect(() => {
    if (done) messageRef.current?.focus();
  }, [done]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setMessage({ tone: "success", text: "" });
    try {
      const response = await fetch(`/api/people/${encodeURIComponent(personId)}/anonymize`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason, confirmation: typed }),
      });
      const body = await response.json().catch(() => ({})) as { message?: string; formFiles?: FormFileCounts | null; mergedRecords?: MergedRecords | null; records?: RecordSummary };
      if (!response.ok) {
        setMessage({ tone: "error", text: notSavedMessage(body.message ?? "The person was not anonymized.") });
        return;
      }
      // Clear the typed text first so the leave guard lets the refresh through.
      setReason("");
      setTyped("");
      setMessage({ tone: "success", text: "Anonymized." });
      setFormFiles(body.formFiles ?? null);
      setMerged(body.mergedRecords ?? null);
      setRecords(body.records ?? null);
      setDone(true);
      router.refresh();
    } catch {
      setMessage({ tone: "error", text: notSavedMessage("Check your connection and try again.") });
    } finally {
      setBusy(false);
    }
  }

  const finished = done || (alreadyAnonymized && !hasLeftovers);
  // Before confirming, the preview's figures; afterwards, the ones the request returned.
  const shownMerged = done ? merged : mergedRecords;
  const classes = message.text ? `inline-notice ${message.tone === "error" ? "error" : "success"}` : "sr-only";
  return (
    <>
      {alreadyAnonymized && !done ? (
        <p className={styles.warning} role="status">This person has already been anonymized. {hasLeftovers ? "Some records about them are left. Confirm again to remove them." : "Nothing more can be changed here."}</p>
      ) : null}
      {done ? <p className={styles.text}>Done. The name, email and phone were replaced. {formFileResultText(formFiles)} {records ? `${recordResultText(records)} ` : ""}Nothing more can be changed here.</p> : null}
      {done && !merged ? <p className={styles.warning}>Merged records could not be checked. Look in the Merged people list.</p> : null}
      {shownMerged && shownMerged.count > 0 ? <p className={styles.warning}>{mergedRecordsText(shownMerged)}</p> : null}
      {finished ? null : (
        <form className={styles.form} noValidate aria-busy={busy} onSubmit={(event) => void submit(event)}>
          <p className={styles.warning}>This cannot be undone from this screen. Make sure the deletion request is approved first.</p>
          <label className={styles.label} htmlFor={`${id}-reason`}>
            Reason (the approved request, for example its reference)
            <input
              id={`${id}-reason`}
              className={styles.input}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              required
              autoComplete="off"
              aria-describedby={`${id}-help`}
            />
          </label>
          <label className={styles.label} htmlFor={`${id}-confirm`}>
            Type {ANONYMIZATION_CONFIRMATION_WORD} to confirm
            <input
              id={`${id}-confirm`}
              className={styles.input}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              required
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
            />
          </label>
          <p className={styles.help} id={`${id}-help`}>
            Don&apos;t type the person&apos;s name, email or phone here. The reason is kept with the record, and one entry in the audit log says who did this and when.
          </p>
          <div className={styles.row}>
            <button type="submit" className="primary-button" disabled={!ready || busy}>{busy ? "Anonymizing…" : "Anonymize this person"}</button>
          </div>
        </form>
      )}
      <div ref={messageRef} tabIndex={-1} className={classes} role="status" aria-live="polite">{message.text}</div>
    </>
  );
}
