"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { AUTOMATIC_COPY, OTHER_ADULT, SupportCopyPicker, type SupportCopyChoice } from "@/components/support-copy-picker";
import { inlineFieldProblem } from "@/lib/field-validation";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "@/components/problem-report-form.module.css";

const EMAIL_RESULT: Record<string, string> = {
  sent: "The email was sent.",
  queued: "The email is waiting to be sent.",
  failed: "The email could not be delivered.",
  skipped: "No email was sent.",
  held: "No adult could be copied, so no email was sent. The sender can read your reply on their Support page if they were signed in.",
};

const COPIED: Record<string, string> = {
  parent: " A copy is being sent to a parent.",
  director: " A copy is being sent to their club director.",
  adult: " A copy is being sent to the adult you entered.",
};

/**
 * The reply box on one support request: the team's answer (System management) or the sender's follow-up (/support).
 * The server checks who may send; `team` only picks the address and the "mark completed" box.
 */
export function SupportReplyForm({ id, reference, team, open, youth = false, copyTo: storedCopy = null }: { id: string; reference: string; team: boolean; open: boolean; youth?: boolean; copyTo?: string | null }) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [copy, setCopy] = useState<SupportCopyChoice>(AUTOMATIC_COPY);
  const fieldId = `support-reply-${id}`;
  useUnsavedChangesGuard(message.trim() !== "" || copy.choice !== "" || copy.other !== "", "You have typed a reply that has not been sent. Leave this page and discard it?");

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setResult("");
    if (message.trim().length < 2) {
      setError("Write your reply first.");
      document.getElementById(fieldId)?.focus();
      return;
    }
    const copyTo = copy.choice === OTHER_ADULT ? copy.other.trim() : copy.choice;
    if (copy.choice === OTHER_ADULT && (!copyTo || inlineFieldProblem("Adult's email", "email", copyTo, null, true).blocking)) {
      setError("");
      setCopy({ ...copy, error: "Enter a full email address for the adult." });
      document.getElementById(`support-copy-other-${id}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const base = team ? "/api/admin/problem-reports" : "/api/support/problem-reports";
      const response = await fetch(`${base}/${encodeURIComponent(id)}/replies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, complete, ...(copyTo ? { copyTo } : {}) }),
      });
      const body = await response.json().catch(() => ({})) as { message?: string; email?: string; copiedTo?: string | null; field?: string };
      if (!response.ok && body.field === "copyTo") {
        // About the adult: it goes on that field, and the typed reply stays.
        setCopy({ ...copy, error: body.message ?? "Choose a different adult." });
        return;
      }
      if (!response.ok) throw new Error(body.message ?? "The reply could not be sent.");
      const done = !team ? "Reply sent." : `Reply saved. ${EMAIL_RESULT[body.email ?? "skipped"] ?? EMAIL_RESULT.skipped}${COPIED[body.copiedTo ?? ""] ?? ""}`;
      setResult(done);
      setMessage("");
      setComplete(false);
      setCopy(AUTOMATIC_COPY);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The reply could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} noValidate onSubmit={send}>
      <div className={styles.label}>
        <label htmlFor={fieldId}>{team ? `Reply to ${reference}` : `Add to ${reference}`}</label>
        <textarea
          {...fieldErrorProps(`${fieldId}-error`, error)}
          id={fieldId}
          maxLength={2000}
          onChange={(event) => { setMessage(event.target.value); setError(""); }}
          value={message}
        />
        <FieldError id={`${fieldId}-error`}>{error}</FieldError>
      </div>
      {team && youth && <SupportCopyPicker id={id} onChange={setCopy} stored={storedCopy} value={copy} />}
      {team && open && (
        <label className={styles.checkRow}>
          <input checked={complete} onChange={(event) => setComplete(event.target.checked)} type="checkbox" />
          <span className={styles.checkText}>Mark completed too</span>
        </label>
      )}
      <button className={`secondary-button ${styles.send}`} disabled={busy} type="submit">{busy ? "Sending…" : "Send reply"}</button>
      {result && <p className={styles.thanks} role="status">{result}</p>}
    </form>
  );
}
