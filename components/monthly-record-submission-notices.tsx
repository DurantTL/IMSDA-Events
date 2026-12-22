"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { SetupHelpPanel } from "@/components/setup-help";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { parseAlertRecipients } from "@/modules/club-forms/alert-recipients";
import { systemSetupFor } from "@/modules/setup-help/system-setup-steps";
import styles from "./monthly-record-reminders.module.css";

/** Who gets the morning list of submitted Monthly Records. For Clubs Administrators and system administrators; the route checks again. */
export function MonthlyRecordSubmissionNotices({ recipients, emailConfigured, isSystemAdmin }: { recipients: string[]; emailConfigured: boolean; isSystemAdmin: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(recipients.join("\n"));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  useUnsavedChangesGuard(value !== recipients.join("\n"));

  async function save(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    const checked = parseAlertRecipients(value, recipients);
    setProblem(checked.ok ? "" : checked.message);
    if (!checked.ok) return;
    setSaving(true);
    try {
      const response = await fetch("/api/admin/club-reports/submission-notices", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipients: value }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; recipients?: string[] };
      if (!response.ok || !result.recipients) {
        setMessage({ tone: "error", text: notSavedMessage(result.message ?? "The addresses could not be saved.") });
        return;
      }
      setValue(result.recipients.join("\n"));
      setMessage({ tone: "success", text: savedMessage(result.recipients.length === 0 ? "No summary will be sent." : "The summary will go to these addresses.") });
      router.refresh();
    } catch {
      setMessage({ tone: "error", text: notSavedMessage("Check your connection and try again.") });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="monthly-submission-notices-heading" className={`${styles.card} ${styles.spaced}`} data-testid="monthly-record-submission-notices" id="monthly-record-submission-notices">
      <h2 className={styles.heading} id="monthly-submission-notices-heading">Email when records are submitted</h2>
      <p className={styles.note}>One email each morning (from 6:00 AM Central) lists the records clubs submitted since the last one: club, month, on time or late, new or resubmitted, and a link. No email on a day with nothing new.</p>
      {!emailConfigured && (isSystemAdmin ? (
        <div role="status">
          <p className={styles.problem}>Email isn&apos;t set up, so the summary can&apos;t go out.</p>
          <SetupHelpPanel context="account email" setup={systemSetupFor("account-email")} />
        </div>
      ) : (
        <p className={styles.problem} role="status">Email isn&apos;t set up, so the summary can&apos;t go out. Ask a system administrator.</p>
      ))}
      <form className={styles.switchBlock} noValidate onSubmit={save}>
        <label className={styles.state} htmlFor="monthly-submission-recipients">Send to</label>
        <textarea aria-describedby={`monthly-submission-recipients-help${problem ? " monthly-submission-recipients-problem" : ""}`} aria-invalid={Boolean(problem)} autoCapitalize="none" className={styles.addresses} id="monthly-submission-recipients" onBlur={() => { const checked = parseAlertRecipients(value, recipients); setProblem(checked.ok ? "" : checked.message); }} onChange={(event) => { setValue(event.target.value); setProblem(""); }} readOnly={saving} rows={3} spellCheck={false} value={value} />
        {problem && <p className={styles.problem} id="monthly-submission-recipients-problem" role="alert">{problem}</p>}
        <p className={styles.note} id="monthly-submission-recipients-help">One address per line, up to 10. Leave empty to send nothing. The links open for staff who can review monthly records.</p>
        <div className={styles.switchRow}>
          <button aria-busy={saving || undefined} className="primary-button" disabled={saving} type="submit">{saving ? "Saving…" : "Save addresses"}</button>
        </div>
      </form>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
    </section>
  );
}
