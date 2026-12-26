"use client";

import { CLUB_MESSAGE_RETENTION_NOTE } from "@/modules/communications/message-retention-domain";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Eye, Send } from "lucide-react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  CLUB_MESSAGE_BODY_MAX,
  clubMessageClassLevelsFor,
  CLUB_MESSAGE_STAFF_TYPES,
  CLUB_MESSAGE_SUBJECT_MAX,
  clubMessageClassLabels,
  clubMessageStaffTypeLabels,
  type ClubMessageClassLevel,
  type ClubMessageStaffType,
} from "@/modules/club-messages/labels";
import type { ClubMessageHistoryRow, ClubMessagePreview } from "@/modules/club-messages/repository";
import styles from "./club-messages.module.css";

/**
 * The club messages page body (#1691): who to write to, the subject and text, a preview that shows only how many people
 * it reaches and the words as sent, the send, and the history of what the club already sent. The routes check the role
 * and the feature again; the database holds the one-message-a-day limit. The text is shown as text, never as markup.
 */

const newRequestId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

const people = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

async function post(url: string, body: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({})) as { message?: string; preview?: ClubMessagePreview; result?: { recipientCount: number; leftOutCount: number; replayed: boolean } };
  if (!response.ok) throw new Error(result.message ?? "That could not be done.");
  return result;
}

function toggled<T>(list: T[], value: T, on: boolean) {
  return on ? [...list.filter((item) => item !== value), value] : list.filter((item) => item !== value);
}

export function ClubMessages({ organizationId, history, sentToday, clubKind }: { organizationId: string; history: ClubMessageHistoryRow[]; sentToday: boolean; clubKind?: string | null }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/messages`;
  const [parents, setParents] = useState(true);
  const [staff, setStaff] = useState(false);
  const [classLevels, setClassLevels] = useState<ClubMessageClassLevel[]>([]);
  const [staffTypes, setStaffTypes] = useState<ClubMessageStaffType[]>([]);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [preview, setPreview] = useState<ClubMessagePreview | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "send">("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<"audience" | "subject" | "body", string>>>({});
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const [done, setDone] = useState("");
  const [dirty, setDirty] = useState(false);
  const requestId = useRef(newRequestId());
  useUnsavedChangesGuard(dirty, "You have an unsent message. Leave this page and discard it?");

  const payload = () => ({ audience: { parents, staff, classLevels, staffTypes, unitIds: [] }, subject, body });
  const edited = (field?: "audience" | "subject" | "body") => {
    setDirty(true); setPreview(null); setDone(""); setError("");
    if (field) { setFieldErrors((current) => ({ ...current, [field]: undefined })); clearSummaryField(`club-message-${field}`); }
  };

  /** Empty fields are shown next to the field and in the shared summary, like the other club forms. */
  function validate() {
    const found: Partial<Record<"audience" | "subject" | "body", string>> = {};
    if (!parents && !staff) found.audience = "Choose parents or guardians, club staff, or both.";
    if (!subject.trim()) found.subject = "Enter a subject.";
    if (!body.trim()) found.body = "Write a message.";
    setFieldErrors(found);
    const labels = { audience: "Send to", subject: "Subject", body: "Message" } as const;
    showSummary((Object.keys(found) as Array<keyof typeof found>).map((key) => ({ targetId: `club-message-${key}`, message: summaryMessage(labels[key], found[key]!) })));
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
      const result = await post(base, { ...payload(), requestId: requestId.current });
      const sent = result.result;
      setDone(`Sent to ${people(sent?.recipientCount ?? 0)}. It is in the history below.`);
      setDirty(false);
      setPreview(null);
      setSubject("");
      setBody("");
      requestId.current = newRequestId();
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be sent."));
    } finally {
      setBusy("");
    }
  }

  const blocked = sentToday || (preview?.alreadySentToday ?? false);
  return (
    <>
      {blocked ? <p className="inline-notice">Your club has already sent its message today. You can write the next one tomorrow (Central time).</p> : null}
      <form className={styles.form} noValidate onSubmit={(event) => void runPreview(event)}>
        {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
        <fieldset className={styles.group} id="club-message-audience">
          <legend className={styles.legend}>Send to</legend>
          <div className={styles.checks}>
            <label className={styles.check}><input checked={parents} onChange={(event) => { setParents(event.target.checked); edited("audience"); }} type="checkbox" /> Parents or guardians</label>
            <label className={styles.check}><input checked={staff} onChange={(event) => { setStaff(event.target.checked); edited("audience"); }} type="checkbox" /> Club staff</label>
          </div>
          <FieldError id="club-message-audience-error">{fieldErrors.audience}</FieldError>
        </fieldset>
        {parents ? (
          <fieldset className={styles.group}>
            <legend className={styles.legend}>Only parents of these classes (optional)</legend>
            <div className={styles.checks}>
              {clubMessageClassLevelsFor(clubKind).map((level) => (
                <label className={styles.check} key={level}>
                  <input checked={classLevels.includes(level)} onChange={(event) => { setClassLevels((current) => toggled(current, level, event.target.checked)); edited(); }} type="checkbox" />
                  {clubMessageClassLabels[level]}
                </label>
              ))}
            </div>
            <p className={styles.help}>Leave all unticked to write to the parents of everyone on the roster.</p>
          </fieldset>
        ) : null}
        {staff ? (
          <fieldset className={styles.group}>
            <legend className={styles.legend}>Only these adults (optional)</legend>
            <div className={styles.checks}>
              {CLUB_MESSAGE_STAFF_TYPES.map((type) => (
                <label className={styles.check} key={type}>
                  <input checked={staffTypes.includes(type)} onChange={(event) => { setStaffTypes((current) => toggled(current, type, event.target.checked)); edited(); }} type="checkbox" />
                  {clubMessageStaffTypeLabels[type]}
                </label>
              ))}
            </div>
            <p className={styles.help}>Leave both unticked to write to every adult on the roster.</p>
          </fieldset>
        ) : null}
        <div className={styles.field}>
          <label htmlFor="club-message-subject">Subject</label>
          <input {...fieldErrorProps("club-message-subject-error", fieldErrors.subject)} id="club-message-subject" maxLength={CLUB_MESSAGE_SUBJECT_MAX} onChange={(event) => { setSubject(event.target.value); edited("subject"); }} value={subject} />
          <FieldError id="club-message-subject-error">{fieldErrors.subject}</FieldError>
        </div>
        <div className={styles.field}>
          <label htmlFor="club-message-body">Message</label>
          <textarea {...fieldErrorProps("club-message-body-error", fieldErrors.body, "club-message-body-help")} id="club-message-body" maxLength={CLUB_MESSAGE_BODY_MAX} onChange={(event) => { setBody(event.target.value); edited("body"); }} value={body} />
          <FieldError id="club-message-body-error">{fieldErrors.body}</FieldError>
          <small className={styles.help} id="club-message-body-help">Plain text. Blank lines start a new paragraph. Anything you type is sent as written, never as formatting code. Up to {CLUB_MESSAGE_BODY_MAX} characters.</small>
        </div>
        <div className={styles.actions}>
          <SubmitButton disabled={busy !== ""} icon={<Eye aria-hidden="true" size={16} />} label="Preview" submitting={busy === "preview"} submittingLabel="Checking…" />
        </div>
      </form>
      <FormMessage message={error} tone="error" />
      <FormMessage message={done} tone="success" />
      {preview ? (
        <section aria-labelledby="club-message-preview-heading" className={styles.preview}>
          <h3 className={styles.previewHeading} id="club-message-preview-heading">Preview</h3>
          <p aria-live="polite">
            This will reach <strong>{people(preview.recipientCount)}</strong>.
            {preview.leftOutCount > 0 ? ` Some addresses in this choice (${preview.leftOutCount}) will be left out: they opted out of announcements, or can't receive email.` : ""}
            {" "}You won&apos;t see anyone&apos;s address.
          </p>
          <p className={styles.meta}>Subject: {preview.email.subject}</p>
          <pre className={styles.previewText}>{preview.email.bodyText}</pre>
          <div className={styles.actions}>
            <button className="primary-button" disabled={blocked || busy !== "" || preview.recipientCount === 0 || !subject.trim() || !body.trim()} onClick={() => void send()} type="button">
              <Send aria-hidden="true" size={16} /> {busy === "send" ? "Sending…" : `Send to ${people(preview.recipientCount)}`}
            </button>
          </div>
          <p className={styles.help}>Your club can send one message a day. Sending uses today&apos;s message for the whole club.</p>
        </section>
      ) : null}
      <h3 className={styles.previewHeading} id="club-message-history-heading">Sent messages</h3>
      <p className={styles.help}>{CLUB_MESSAGE_RETENTION_NOTE}</p>
      {history.length === 0 ? <p className={styles.none}>Your club hasn&apos;t sent a message yet.</p> : (
        <ul aria-labelledby="club-message-history-heading" className={styles.history}>
          {history.map((row) => (
            <li className={styles.entry} key={row.id}>
              <p className={styles.entryTitle}>{row.subject}</p>
              <p className={styles.meta}>{row.sentAtLabel} by {row.sentBy}</p>
              <p className={styles.meta}>
                {[row.audience.parents ? "Parents or guardians" : "", row.audience.staff ? "Club staff" : ""].filter(Boolean).join(" and ")}
                {row.audience.classLevels.length > 0 ? ` (classes: ${row.audience.classLevels.map((level) => clubMessageClassLabels[level as ClubMessageClassLevel] ?? level).join(", ")})` : ""}
                {`. ${people(row.recipientCount)}`}
                {row.leftOutCount > 0 ? `, ${row.leftOutCount} addresses left out.` : "."}
              </p>
              <p className={styles.meta}>
                Delivery: {row.delivery.sent} sent{row.delivery.queued ? `, ${row.delivery.queued} queued` : ""}{row.delivery.failed ? `, ${row.delivery.failed} failed` : ""}{row.delivery.bounced ? `, ${row.delivery.bounced} bounced` : ""}{row.delivery.suppressed ? `, ${row.delivery.suppressed} not sent (opted out or address can't receive email)` : ""}{row.delivery.cancelled ? `, ${row.delivery.cancelled} cancelled` : ""}.
              </p>
              {row.undelivered.length > 0 ? (
                <p className={styles.meta}><strong>Not delivered:</strong> {row.undelivered.join(", ")}. Check their email address on the roster.</p>
              ) : null}
              <details>
                <summary>Show the message<span className="sr-only">{` ${row.subject}`}</span></summary>
                <pre className={styles.previewText}>{row.bodyText}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
