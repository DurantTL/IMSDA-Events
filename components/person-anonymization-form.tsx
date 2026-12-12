"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "@/components/person-anonymization.module.css";

/** Kept in step with `modules/people/anonymization-staff.ts` (a test compares them). */
export const ANONYMIZATION_CONFIRMATION_WORD = "ANONYMIZE";
export const ANONYMIZATION_REASON_MIN = 5;

/**
 * The confirm step (#1519): a reason and the typed word. The button stays off until both are right, and the server checks
 * them again. A finished anonymization cannot be undone from this screen.
 */
export function PersonAnonymizationForm({ personId }: { personId: string }) {
  const id = useId();
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });
  useUnsavedChangesGuard(reason !== "" || typed !== "");
  const ready = reason.trim().length >= ANONYMIZATION_REASON_MIN && typed.trim() === ANONYMIZATION_CONFIRMATION_WORD;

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
      const body = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) {
        setMessage({ tone: "error", text: notSavedMessage(body.message ?? "The person was not anonymized.") });
        return;
      }
      // Clear the typed text first so the leave guard lets the refresh through.
      setReason("");
      setTyped("");
      router.refresh();
    } catch {
      setMessage({ tone: "error", text: notSavedMessage("Check your connection and try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} noValidate aria-busy={busy} onSubmit={(event) => void submit(event)}>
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
      <FormMessage alwaysMounted tone={message.tone} message={message.text} />
    </form>
  );
}
