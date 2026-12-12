"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { EmailInput } from "@/components/email-input";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { formatPersonName } from "@/lib/person-name";
import { submitJson } from "@/lib/submit-json";
import { EMAIL_MAX, NAME_MAX } from "@/modules/constituency-session/shared";
import {
  SUBMITTABLE_TYPES,
  submissionStatusLabels,
  submittableTypeLabels,
  type SubmissionStatus,
  type SubmittableType,
} from "@/modules/constituency-session/church-shared";
import styles from "@/components/constituency-church.module.css";

export type ChurchEntry = { id: string; firstName: string; lastName: string; delegateType: SubmittableType; email: string; status: SubmissionStatus };

type Values = { firstName: string; lastName: string; delegateType: SubmittableType; email: string };
const EMPTY: Values = { firstName: "", lastName: "", delegateType: "REGULAR", email: "" };

const FIELDS: Record<string, { id: string; label: string }> = {
  firstName: { id: "church-first-name", label: "First name" },
  lastName: { id: "church-last-name", label: "Last name" },
  delegateType: { id: "church-delegate-type", label: "Role" },
  email: { id: "church-email", label: "Email" },
};

/**
 * The church's own form (#2047, slice 4): name each regular delegate and alternate, change or take back an entry the secretary's
 * office has not looked at yet. The link in the address is the only credential; the server checks it again on every save. The
 * page only shows what this church typed itself.
 */
export function ConstituencyChurchForm({ token, entries, allotted, regularNamed }: { token: string; entries: ChurchEntry[]; allotted: number | null; regularNamed: number }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [values, setValues] = useState<Values>(EMPTY);
  const [baseline, setBaseline] = useState<Values>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const dirty = JSON.stringify(values) !== JSON.stringify(baseline);
  useUnsavedChangesGuard(dirty && !busy, "You have typed a name that is not saved. Leave this page and discard it?");
  const base = `/api/public/constituency/church/${encodeURIComponent(token)}`;
  const over = allotted !== null && regularNamed > allotted;

  function change<K extends keyof Values>(key: K, value: Values[K]) {
    setValues((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => {
      if (!(key in current)) return current;
      const rest = { ...current };
      delete rest[key];
      return rest;
    });
    clearSummaryField(FIELDS[key].id);
  }

  function startEdit(entry: ChurchEntry) {
    const next = { firstName: entry.firstName, lastName: entry.lastName, delegateType: entry.delegateType, email: entry.email };
    setEditingId(entry.id);
    setValues(next);
    setBaseline(next);
    setMessage(null);
    setFieldErrors({});
    clearSummary();
  }

  function reset() {
    setEditingId(null);
    setValues(EMPTY);
    setBaseline(EMPTY);
    setFieldErrors({});
    clearSummary();
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    clearSummary();
    const adding = editingId === null;
    const result = await submitJson(adding ? base : `${base}/${encodeURIComponent(editingId)}`, values, { method: adding ? "POST" : "PATCH", fallbackMessage: "The name could not be saved." });
    setBusy(false);
    if (!result.ok) {
      const reason = String(result.body.message ?? "Try Save again.");
      const problems: Array<{ field: string; message: string }> = Array.isArray(result.body.problems)
        ? (result.body.problems as Array<{ field?: unknown; message?: unknown }>)
          .filter((problem) => typeof problem.field === "string" && typeof problem.message === "string" && problem.field in FIELDS)
          .map((problem) => ({ field: problem.field as string, message: problem.message as string }))
        : [];
      if (problems.length > 0) {
        setFieldErrors(Object.fromEntries(problems.map((problem) => [problem.field, problem.message])));
        showSummary(problems.map((problem) => ({ targetId: FIELDS[problem.field].id, message: summaryMessage(FIELDS[problem.field].label, problem.message) })));
      } else {
        setMessage({ tone: "error", text: notSavedMessage(reason) });
      }
      return;
    }
    // The page says what it did and waits for the secretary's office; the saved values become the baseline so leaving does not warn.
    reset();
    setMessage({ tone: "success", text: savedMessage(adding ? "The name was sent to the conference secretary's office." : "The entry was changed.") });
    router.refresh();
  }

  async function remove(entry: ChurchEntry) {
    const name = formatPersonName(entry);
    if (!(await confirm({ title: `Take back ${name}`, body: "This name is removed from what your church has sent. You can add it again later.", confirmLabel: `Take back ${name}`, destructive: true }))) return;
    setBusy(true);
    setMessage(null);
    const result = await submitJson(`${base}/${encodeURIComponent(entry.id)}`, undefined, { method: "DELETE", fallbackMessage: "The name could not be taken back." });
    setBusy(false);
    if (!result.ok) {
      setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
      return;
    }
    if (editingId === entry.id) reset();
    setMessage({ tone: "success", text: savedMessage("The name was taken back.") });
    router.refresh();
  }

  const error = (key: string) => fieldErrors[key];
  const describe = (key: string, id: string) => (error(key) ? `${id}-error` : undefined);

  return (
    <div className={styles.stack}>
      {over && (
        <p className="inline-notice error" role="status">
          You have named {regularNamed} regular delegates, and the allotment is {allotted}. You can still send them: the conference secretary&apos;s office will check it with you.
        </p>
      )}

      <section aria-labelledby="church-entries-heading" className={`panel ${styles.stack}`}>
        <h2 id="church-entries-heading">Your church&apos;s delegates and alternates</h2>
        {entries.length === 0
          ? <p className={styles.note}>You have not named anyone yet. Use the form below.</p>
          : (
            <ul className={styles.entryList}>
              {entries.map((entry) => (
                <li className={styles.entry} key={entry.id}>
                  <p className={styles.entryName} translate="no">{formatPersonName(entry)}</p>
                  <p className={styles.entryMeta}>{submittableTypeLabels[entry.delegateType]}{entry.email ? <> · <span translate="no">{entry.email}</span></> : null}</p>
                  <p className={styles.status}>{submissionStatusLabels[entry.status]}</p>
                  {entry.status === "SUBMITTED" && (
                    <div className={styles.row}>
                      <button className="secondary-button" disabled={busy} onClick={() => startEdit(entry)} type="button">Change<span className="sr-only"> {formatPersonName(entry)}</span></button>
                      <button className="secondary-button" disabled={busy} onClick={() => void remove(entry)} type="button">Take back<span className="sr-only"> {formatPersonName(entry)}</span></button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
      </section>

      <form className={`panel form-stack ${styles.stack}`} data-testid="constituency-church-form" noValidate onSubmit={save}>
        <h2>{editingId ? "Change this entry" : "Add a delegate or alternate"}</h2>
        {summaryItems.length > 0 && <FormErrorSummary action="saving" items={summaryItems} ref={summaryRef} />}
        <div className={styles.formGrid}>
          <label className={styles.field} htmlFor="church-first-name">First name
            <input aria-describedby={describe("firstName", "church-first-name")} aria-invalid={error("firstName") ? true : undefined} autoComplete="off" disabled={busy} id="church-first-name" maxLength={NAME_MAX} onChange={(event) => change("firstName", event.target.value)} value={values.firstName} />
            {error("firstName") && <small className="field-error-message" id="church-first-name-error">{error("firstName")}</small>}
          </label>
          <label className={styles.field} htmlFor="church-last-name">Last name
            <input aria-describedby={describe("lastName", "church-last-name")} aria-invalid={error("lastName") ? true : undefined} autoComplete="off" disabled={busy} id="church-last-name" maxLength={NAME_MAX} onChange={(event) => change("lastName", event.target.value)} value={values.lastName} />
            {error("lastName") && <small className="field-error-message" id="church-last-name-error">{error("lastName")}</small>}
          </label>
          <label className={styles.field} htmlFor="church-delegate-type">Role
            <select aria-describedby={describe("delegateType", "church-delegate-type")} aria-invalid={error("delegateType") ? true : undefined} disabled={busy} id="church-delegate-type" onChange={(event) => change("delegateType", event.target.value as SubmittableType)} value={values.delegateType}>
              {SUBMITTABLE_TYPES.map((type) => <option key={type} value={type}>{submittableTypeLabels[type]}</option>)}
            </select>
            <span className={styles.help}>An alternate sits only in place of an absent delegate of your church.</span>
            {error("delegateType") && <small className="field-error-message" id="church-delegate-type-error">{error("delegateType")}</small>}
          </label>
          <label className={styles.field} htmlFor="church-email">Email (optional)
            <EmailInput autoComplete="off" disabled={busy} error={error("email")} errorId="church-email-error" id="church-email" label="Email" maxLength={EMAIL_MAX} onValueChange={(value) => change("email", value)} value={values.email} />
          </label>
        </div>
        <div className={styles.row}>
          <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : editingId ? "Save changes" : "Send this name"}</button>
          {editingId && <button className="secondary-button" disabled={busy} onClick={reset} type="button">Cancel</button>}
        </div>
        {message && <FormMessage message={message.text} tone={message.tone} />}
      </form>
      {confirmDialog}
    </div>
  );
}
