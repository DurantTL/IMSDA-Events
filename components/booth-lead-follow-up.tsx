"use client";

import { useState, type FormEvent } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "@/components/exhibitor-leads.module.css";
import { submitJson } from "@/lib/submit-json";
import { FOLLOW_UP_NOTE_MAX, followUpLabels, followUpStatuses, type FollowUpStatus } from "@/modules/exhibitor-leads/domain";

/** The exhibitor's private follow-up on one lead (#87). Only this exhibitor's contacts see it. */
export function BoothLeadFollowUp({ leadId, leadName, status, note }: { leadId: string; leadName: string; status: FollowUpStatus; note: string }) {
  const [saved, setSaved] = useState({ status, note });
  const [values, setValues] = useState({ status, note });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  useUnsavedChangesGuard(!busy && (values.status !== saved.status || values.note !== saved.note), "A follow-up note isn't saved. Leave this page and discard it?");

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    const result = await submitJson("/api/attendee/booth-leads", { leadId, ...values }, { method: "PATCH", fallbackMessage: "The follow-up was not saved.", idempotent: true });
    setBusy(false);
    if (!result.ok) { setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) }); return; }
    setSaved(values);
    setMessage({ tone: "success", text: savedMessage() });
  }

  return (
    <form className={styles.form} onSubmit={(event) => { void save(event); }}>
      <label>
        Follow-up
        <select onChange={(event) => setValues((current) => ({ ...current, status: event.target.value as FollowUpStatus }))} value={values.status}>
          {followUpStatuses.map((value) => <option key={value} value={value}>{followUpLabels[value]}</option>)}
        </select>
      </label>
      <label>
        Private note
        <textarea maxLength={FOLLOW_UP_NOTE_MAX} onChange={(event) => setValues((current) => ({ ...current, note: event.target.value }))} rows={2} value={values.note} />
      </label>
      <div className={styles.actions}>
        <button aria-label={`Save follow-up for ${leadName}`} className="secondary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save follow-up"}</button>
      </div>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
    </form>
  );
}
