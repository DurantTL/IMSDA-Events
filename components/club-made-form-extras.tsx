"use client";

import { Copy, Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { announceClubForms } from "@/components/club-forms-status";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "./club-made-form-extras.module.css";

/**
 * The club-made form extras of #2099: copy a form, start one from a conference sample, and set who is emailed when a
 * family answers. Each one posts to its own club route; the server checks the viewer again.
 */

const apiBase = (organizationId: string) => `/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/made`;

async function send(url: string, method: "POST" | "PUT", body?: Record<string, unknown>) {
  const response = await fetch(url, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => ({})) as { message?: string; form?: { id: string }; emails?: string[]; issues?: Array<{ message: string }> };
  return { ok: response.ok, result };
}

/** Copies a form into a new draft and opens the draft's edit page. */
export function CopyMadeFormButton({ organizationId, formId, formName, formsHref }: { organizationId: string; formId: string; formName: string; formsHref: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function copy() {
    setSaving(true);
    setError("");
    try {
      const { ok, result } = await send(`${apiBase(organizationId)}/${encodeURIComponent(formId)}/copy`, "POST");
      if (!ok || !result.form) {
        setError(result.message ?? "The form could not be copied.");
        return;
      }
      router.push(`${formsHref}/made/${encodeURIComponent(result.form.id)}/edit`);
    } catch {
      setError("The form could not be copied. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button className="secondary-button" disabled={saving} onClick={copy} type="button">
        <Copy aria-hidden="true" size={13} /> {saving ? "Copying…" : "Copy"}<span className="sr-only"> {formName}</span>
      </button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** The samples a director can start from. Choosing one makes the club's own draft and opens it for editing. */
export function SampleFormChoices({ organizationId, formsHref, samples }: {
  organizationId: string;
  formsHref: string;
  samples: Array<{ id: string; name: string; note: string; questionCount: number }>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function start(sampleId: string) {
    setBusy(sampleId);
    setError("");
    try {
      const { ok, result } = await send(`${apiBase(organizationId)}/from-sample`, "POST", { sampleId });
      if (!ok || !result.form) {
        setError(result.message ?? "The sample could not be started.");
        return;
      }
      router.push(`${formsHref}/made/${encodeURIComponent(result.form.id)}/edit`);
    } catch {
      setError("The sample could not be started. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <ul className={styles.samples} data-testid="made-form-samples">
        {samples.map((sample) => (
          <li className={styles.sample} key={sample.id}>
            <div className={styles.sampleText}>
              <span className={styles.sampleName}>{sample.name}</span>
              <small className="field-help">{sample.questionCount} {sample.questionCount === 1 ? "question" : "questions"}</small>
              {sample.note && <p className={`field-help ${styles.sampleNote}`}>{sample.note}</p>}
            </div>
            <button className="secondary-button" disabled={busy !== null} onClick={() => void start(sample.id)} type="button">
              {busy === sample.id ? "Starting…" : "Start from this sample"}<span className="sr-only">: {sample.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {error && <div className="inline-notice error" id="made-form-reply-alert-error" role="alert">{error}</div>}
    </>
  );
}

/**
 * Who is emailed when a family answers. The email says only that someone answered this form, with a sign-in link: no
 * answers and no names. Saved on its own, whatever the form's status.
 */
export function ReplyAlertSettings({ organizationId, formId, initial, max }: { organizationId: string; formId: string; initial: string[]; max: number }) {
  const router = useRouter();
  const [text, setText] = useState(initial.join("\n"));
  const [saved, setSaved] = useState(initial.join("\n"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty = text !== saved;
  useUnsavedChangesGuard(dirty, "You have not saved the reply email addresses. Leave this page and discard your changes?");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const { ok, result } = await send(`${apiBase(organizationId)}/${encodeURIComponent(formId)}/reply-alerts`, "PUT", { emails: text });
      if (!ok || !result.emails) {
        setError(result.issues?.[0]?.message ?? result.message ?? "The addresses could not be saved.");
        return;
      }
      const next = result.emails.join("\n");
      setText(next);
      setSaved(next);
      announceClubForms(result.emails.length === 0 ? "Reply emails turned off." : "Reply emails are on for these addresses.");
      router.refresh();
    } catch {
      setError("The addresses could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="form-stack" noValidate onSubmit={save}>
      <label>Email addresses, one per line (up to {max})
        <textarea aria-describedby={error ? "made-form-reply-alert-help made-form-reply-alert-error" : "made-form-reply-alert-help"} aria-invalid={error ? true : undefined} className={styles.alertBox} onChange={(event) => setText(event.target.value)} value={text} />
        <small className="field-help" id="made-form-reply-alert-help">Each address gets a short email when a family answers. It says only that someone answered this form, with a link to sign in and read the answers. It never includes the answers or a name. Leave it empty for no emails.</small>
      </label>
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      <div className="intro-actions">
        <SubmitButton className="secondary-button" icon={<Mail aria-hidden="true" size={14} />} label="Save addresses" submitting={saving} submittingLabel="Saving…" />
      </div>
    </form>
  );
}
