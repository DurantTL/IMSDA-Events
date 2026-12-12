"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Eye, Send } from "lucide-react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { CLUB_MESSAGE_BODY_MAX, CLUB_MESSAGE_SUBJECT_MAX } from "@/modules/club-messages/labels";
import type { YouthMessagePreview } from "@/modules/youth-directory/messages";
import styles from "./youth-director-message.module.css";

/**
 * The youth director's message to families, on the Youth directory (#1685): the subject and text, a preview that shows only
 * how many families it reaches and the words as sent, and a Send button that is a person's own press after that preview.
 * Nothing is sent or scheduled any other way. The routes check Youth Admin access and each family's consent again at
 * send time. The text is shown as text, never as markup, and no address or name is ever shown here.
 */

const newRequestId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

const families = (count: number) => `${count} ${count === 1 ? "family" : "families"}`;

type SendResult = { familyCount: number; leftOutCount: number; replayed: boolean };

async function post(url: string, body: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({})) as { message?: string; preview?: YouthMessagePreview; result?: SendResult };
  if (!response.ok) throw new Error(result.message ?? "That could not be done.");
  return result;
}

export function YouthDirectorMessage({ filters, groupDescription }: { filters: Record<string, string>; groupDescription: string }) {
  const router = useRouter();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState<YouthMessagePreview | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "send">("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<"subject" | "body", string>>>({});
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const [done, setDone] = useState("");
  const [dirty, setDirty] = useState(false);
  const requestId = useRef(newRequestId());
  useUnsavedChangesGuard(dirty, "You have an unsent message. Leave this page and discard it?");

  const base = "/api/admin/youth-directory/messages";
  const payload = () => ({ filters, subject, body });
  const edited = (field?: "subject" | "body") => {
    setDirty(true); setPreview(null); setDone(""); setError("");
    if (field) { setFieldErrors((current) => ({ ...current, [field]: undefined })); clearSummaryField(`youth-message-${field}`); }
  };

  function validate() {
    const found: Partial<Record<"subject" | "body", string>> = {};
    if (!subject.trim()) found.subject = "Enter a subject.";
    if (!body.trim()) found.body = "Write a message.";
    setFieldErrors(found);
    const labels = { subject: "Subject", body: "Message" } as const;
    showSummary((Object.keys(found) as Array<keyof typeof found>).map((key) => ({ targetId: `youth-message-${key}`, message: summaryMessage(labels[key], found[key]!) })));
    return Object.keys(found).length === 0;
  }

  async function runPreview(event: FormEvent) {
    event.preventDefault();
    setError("");
    setDone("");
    clearSummary();
    if (!validate()) return;
    setBusy("preview");
    try {
      const result = await post(`${base}/preview`, payload());
      setPreview(result.preview ?? null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy("");
    }
  }

  async function send() {
    setError("");
    if (!validate()) return;
    setBusy("send");
    try {
      const result = await post(base, { ...payload(), familyCount: preview?.familyCount ?? 0, requestId: requestId.current });
      setDone(`Sent to ${families(result.result?.familyCount ?? 0)}.`);
      setDirty(false);
      setPreview(null);
      setSubject("");
      setBody("");
      requestId.current = newRequestId();
      router.refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "That could not be sent.";
      // The group grew since the preview: the old preview no longer says who is reached, so ask for a new one.
      if (message === "The group changed. Preview again.") setPreview(null);
      setError(notSavedMessage(message));
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <form className={styles.form} noValidate onSubmit={(event) => void runPreview(event)}>
        {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
        <p className={styles.help}>Group: {groupDescription}</p>
        <div className={styles.field}>
          <label htmlFor="youth-message-subject">Subject</label>
          <input {...fieldErrorProps("youth-message-subject-error", fieldErrors.subject)} id="youth-message-subject" maxLength={CLUB_MESSAGE_SUBJECT_MAX} onChange={(event) => { setSubject(event.target.value); edited("subject"); }} value={subject} />
          <FieldError id="youth-message-subject-error">{fieldErrors.subject}</FieldError>
        </div>
        <div className={styles.field}>
          <label htmlFor="youth-message-body">Message</label>
          <textarea {...fieldErrorProps("youth-message-body-error", fieldErrors.body, "youth-message-body-help")} id="youth-message-body" maxLength={CLUB_MESSAGE_BODY_MAX} onChange={(event) => { setBody(event.target.value); edited("body"); }} value={body} />
          <FieldError id="youth-message-body-error">{fieldErrors.body}</FieldError>
          <small className={styles.help} id="youth-message-body-help">Plain text. Blank lines start a new paragraph. Anything you type is sent as written, never as formatting code. Up to {CLUB_MESSAGE_BODY_MAX} characters.</small>
        </div>
        <div className={styles.actions}>
          <SubmitButton disabled={busy !== ""} icon={<Eye aria-hidden="true" size={16} />} label="Preview" submitting={busy === "preview"} submittingLabel="Checking…" />
        </div>
      </form>
      <FormMessage message={error} tone="error" />
      <FormMessage message={done} tone="success" />
      {preview ? (
        <section aria-labelledby="youth-message-preview-heading" className={styles.preview}>
          <h3 className={styles.previewHeading} id="youth-message-preview-heading">Preview</h3>
          <p aria-live="polite">
            This will reach <strong>{families(preview.familyCount)}</strong>, for {preview.youthReached} youth whose families agreed to direct contact.
            {preview.youthNotAgreed > 0 ? ` ${preview.youthNotAgreed} youth in this group will not be reached: their family declined, removed it, or was not asked.` : ""}
            {preview.youthWithoutEmail > 0 ? ` ${preview.youthWithoutEmail} ${preview.youthWithoutEmail === 1 ? "youth has" : "youth have"} no parent email on the roster.` : ""}
            {preview.leftOutCount > 0 ? ` Some addresses (${preview.leftOutCount}) will be left out: they opted out of announcements, or can't receive email.` : ""}
            {" "}You won&apos;t see anyone&apos;s address. Consent is checked again when you press Send.
          </p>
          <p className={styles.meta}>Subject: {preview.email.subject}</p>
          <pre className={styles.previewText}>{preview.email.bodyText}</pre>
          <div className={styles.actions}>
            <button className="primary-button" disabled={busy !== "" || preview.familyCount === 0 || !subject.trim() || !body.trim()} onClick={() => void send()} type="button">
              <Send aria-hidden="true" size={16} /> {busy === "send" ? "Sending…" : `Send to ${families(preview.familyCount)}`}
            </button>
          </div>
          <p className={styles.help}>Nothing is sent until you press Send. Each send is recorded, with counts only.</p>
        </section>
      ) : null}
    </>
  );
}
