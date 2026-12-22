"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import styles from "@/components/networking.module.css";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { SAFETY_REPORT_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { meetingLengths, REPORT_REASON_MAX } from "@/modules/networking/domain";

type Message = { tone: "success" | "error"; text: string } | null;
type Target = { profileId: string } | { meetingId: string };

/** Accept, decline or cancel one meeting. */
export function MeetingActions({ eventId, meetingId, actions }: { eventId: string; meetingId: string; actions: Array<"accept" | "decline" | "cancel"> }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const labels = { accept: "Accept", decline: "Decline", cancel: "Cancel meeting" };

  async function act(action: "accept" | "decline" | "cancel") {
    if (action === "cancel" && !await confirm({ title: "Cancel this meeting", body: "The other person will see it as cancelled.", confirmLabel: "Cancel meeting", cancelLabel: "Keep it", destructive: true })) return;
    setBusy(true);
    setMessage(null);
    const result = await submitJson("/api/attendee/networking/meetings", { eventId, meetingId, action }, { method: "PATCH", fallbackMessage: "That was not saved." });
    setBusy(false);
    setMessage(result.ok ? { tone: "success", text: savedMessage() } : { tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
    router.refresh();
  }

  return (
    <div className={styles.actions}>
      {actions.map((action) => (
        <button className={action === "accept" ? "primary-button" : "secondary-button"} disabled={busy} key={action} onClick={() => { void act(action); }} type="button">{labels[action]}</button>
      ))}
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      {confirmDialog}
    </div>
  );
}

/** Ask to meet: a time, a length and a place from the event's list. No message goes with it. */
export function MeetingRequestForm({ eventId, profileId, spots, earliest, latest, timeZone }: {
  eventId: string;
  profileId: string;
  spots: Array<{ id: string; name: string }>;
  earliest: string;
  latest: string;
  timeZone: string;
}) {
  const router = useRouter();
  const [startsAt, setStartsAt] = useState("");
  const [minutes, setMinutes] = useState<number>(meetingLengths[1]);
  const [spotId, setSpotId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  useUnsavedChangesGuard(Boolean(startsAt || spotId) && !busy, "Your meeting request isn't sent. Leave this page?");
  const prefix = `meet-${profileId}`;

  async function send(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    clearSummary();
    const result = await submitJson("/api/attendee/networking/meetings", { eventId, profileId, spotId, startsAt, minutes }, { fallbackMessage: "Your request was not sent." });
    setBusy(false);
    if (result.ok) {
      setStartsAt("");
      setSpotId("");
      setMessage({ tone: "success", text: savedMessage("Your request is sent.") });
      router.refresh();
      return;
    }
    const issues = result.body.issues as Array<{ field: string; message: string }> | undefined;
    const labels: Record<string, string> = { startsAt: "Date and time", spotId: "Place" };
    const known = issues?.filter((issue) => labels[issue.field]) ?? [];
    if (known.length) showSummary(known.map((issue) => ({ targetId: `${prefix}-${issue.field}`, message: summaryMessage(labels[issue.field]!, issue.message) })));
    else setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => { void send(event); }}>
      {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} action="sending" />}
      <label>
        Date and time (event time, {timeZone.replace(/_/g, " ")})
        <input id={`${prefix}-startsAt`} max={latest} min={earliest} onChange={(event) => { setStartsAt(event.target.value); clearSummary(); }} type="datetime-local" value={startsAt} />
      </label>
      <label>
        Length
        <select onChange={(event) => setMinutes(Number(event.target.value))} value={minutes}>
          {meetingLengths.map((length) => <option key={length} value={length}>{length} minutes</option>)}
        </select>
      </label>
      <label>
        Place
        <select id={`${prefix}-spotId`} onChange={(event) => { setSpotId(event.target.value); clearSummary(); }} value={spotId}>
          <option value="">Pick a place</option>
          {spots.map((spot) => <option key={spot.id} value={spot.id}>{spot.name}</option>)}
        </select>
      </label>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Sending…" : "Send request"}</button>
      </div>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
    </form>
  );
}

/** Block (hide each other, cancel meetings) or report to the event's administrators. Past meetings offer only the report. */
export function SafetyActions({ eventId, target, name, reportOnly = false }: { eventId: string; target: Target; name: string; reportOnly?: boolean }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [reason, setReason] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [reasonError, setReasonError] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const reasonId = `report-${"profileId" in target ? target.profileId : target.meetingId}`;
  useUnsavedChangesGuard(Boolean(reason) && !busy, "Your report isn't sent. Leave this page?");

  async function send(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    setReasonError("");
    clearSummary();
    const result = await submitJson("/api/attendee/networking/safety", { eventId, ...target, ...body }, { fallbackMessage: "That was not saved." });
    setBusy(false);
    if (result.ok) {
      setReason("");
      setMessage({ tone: "success", text: savedMessage(done) });
      router.refresh();
      return;
    }
    const issues = result.body.issues as Array<{ field: string; message: string }> | undefined;
    const issue = issues?.find((item) => item.field === "reason");
    if (issue) {
      setReasonError(issue.message);
      showSummary([{ targetId: reasonId, message: summaryMessage("What happened", issue.message) }]);
      return;
    }
    setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
  }

  async function block() {
    if (!await confirm({ title: `Block ${name}`, body: "You won't see each other in networking, and meetings between you are cancelled. They aren't told why. This can't be undone here.", confirmLabel: "Block", destructive: true })) return;
    await send({ action: "block" }, "Blocked.");
  }

  return (
    <details className={styles.more}>
      <summary>{reportOnly ? "Report" : "Block or report"}</summary>
      <form className={styles.form} noValidate onSubmit={(event) => { event.preventDefault(); void send({ action: "report", reason, alsoBlock }, "Your report is sent to the event team."); }}>
        {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} action="sending" />}
        <label>
          What happened
          <textarea aria-invalid={reasonError ? true : undefined} id={reasonId} maxLength={REPORT_REASON_MAX} onChange={(event) => { setReason(event.target.value); setReasonError(""); clearSummary(); }} rows={3} value={reason} />
        </label>
        {reasonError && <p className="field-error">{reasonError}</p>}
        <label className={styles.check}>
          <input checked={alsoBlock} onChange={(event) => setAlsoBlock(event.target.checked)} type="checkbox" />
          Also block this person
        </label>
        <p className={`field-help ${styles.help}`}>The event team sees your report and both names. If someone is in danger, call 911. {SAFETY_REPORT_RETENTION_TEXT}</p>
        <div className={styles.actions}>
          <button className="primary-button" disabled={busy} type="submit">{busy ? "Sending…" : "Send report"}</button>
          {!reportOnly && <button className="secondary-button" disabled={busy} onClick={() => { void block(); }} type="button">Block</button>}
        </div>
      </form>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      {confirmDialog}
    </details>
  );
}
