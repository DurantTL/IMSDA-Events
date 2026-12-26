"use client";

import { isRemovedMessage, MESSAGE_RETENTION_NOTE, REMOVED_CONTENT_NOTE } from "@/modules/communications/message-retention-domain";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { writeAddressParams } from "@/components/search-as-you-type";
import { Mail, Send } from "lucide-react";
import { messageDeliverySummary, NO_TIMELINE_FILTERS, parseTimelineFilters, REGISTRATION_FILTER_PARAMS, registrationFilterAddress, timelineFilterQuery, type TimelineFilters } from "@/modules/communications/timeline-domain";
import { CommunicationFilterFields } from "@/components/communication-filter-fields";
import { ExportLink } from "@/components/export-link";
import type { RegistrationTimeline, RegistrationTimelineRow } from "@/modules/communications/timeline-repository";
import { dateTimeInZone as dateTime } from "@/lib/format-date-time";
import styles from "@/components/registration-communications-panel.module.css";

const confirmationTemplateKeys = new Set([
  "REGISTRATION_CONFIRMATION_PAID",
  "REGISTRATION_CONFIRMATION_UNPAID",
  "WORKER_CONFIRMATION",
]);

/** The original confirmation, not a resend copy and not one still being delivered: the only row that offers "Resend confirmation". */
export function canResendConfirmationMessage(record: Pick<RegistrationTimelineRow, "templateKey" | "retryOfMessageId" | "status"> & { subject?: string }) {
  return confirmationTemplateKeys.has(record.templateKey)
    && record.retryOfMessageId === null
    && !isRemovedMessage(record)
    && record.status !== "PENDING"
    && record.status !== "PROCESSING";
}

/**
 * A registration's communication timeline (#179): every message recorded for it in this event, newest first, loaded
 * from the staff route. The server decides what each row carries; a health-related message arrives without its subject
 * and text unless the viewer may read health information. Rows are read only. The one action, "Resend confirmation",
 * creates a new message through the existing workflow and leaves the row it repeats unchanged.
 */
export function RegistrationCommunicationsPanel({
  eventId,
  registrationId,
  timeZone,
  refreshKey,
  canResend,
  resendingMessageId,
  onResend,
}: {
  eventId: string;
  registrationId: string;
  timeZone: string;
  /** Changes when something happened that adds a message (a resend), so the timeline is read again. */
  refreshKey: number;
  canResend: boolean;
  resendingMessageId: string | null;
  onResend: (message: RegistrationTimelineRow) => void;
}) {
  // "Send again" for a failed message other than the confirmation. The outcome is said here, beside the history.
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [sendNotice, setSendNotice] = useState("");
  // A refusal is shown in its own row, beside the button that was pressed.
  const [sendError, setSendError] = useState<{ id: string; text: string } | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  // The button was disabled while sending and so lost focus; the refusal takes it.
  useEffect(() => { if (sendError) errorRef.current?.focus(); }, [sendError]);
  const [sent, setSent] = useState(0);
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  // One request id per failed message, so pressing again after a lost answer repeats the same request.
  const sendRequests = useRef(new Map<string, string>());
  const [state, setState] = useState<{ status: "loading" } | { status: "error" } | { status: "ready"; data: RegistrationTimeline & { canExport?: boolean } }>({ status: "loading" });
  // The filters live in the web address (rule B2), so Back and a shared link keep them.
  const searchParams = useSearchParams();
  const filters = parseTimelineFilters((name) => searchParams.get(REGISTRATION_FILTER_PARAMS[name]));
  const setFilters = (next: TimelineFilters) => writeAddressParams({ event: eventId, registration: registrationId, ...registrationFilterAddress(next) }, "push");
  const toolsRef = useRef<HTMLDivElement>(null);
  // The type list comes from the whole history, so it is kept while a filtered answer is on its way.
  const [types, setTypes] = useState<RegistrationTimeline["types"]>([]);
  const query = timelineFilterQuery(filters);
  const base = `/api/events/${encodeURIComponent(eventId)}/registrations/${encodeURIComponent(registrationId)}/communications`;
  useEffect(() => {
    let live = true;
    fetch(`${base}${query ? `?${query}` : ""}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("not ok");
        return await response.json() as RegistrationTimeline & { canExport?: boolean };
      })
      .then((data) => {
        if (!live) return;
        setTypes(data.types ?? []);
        setState({ status: "ready", data });
      })
      .catch(() => { if (live) setState({ status: "error" }); });
    return () => { live = false; };
  }, [base, query, refreshKey, sent]);

  async function sendAgain(message: RegistrationTimelineRow) {
    const clientRequestId = sendRequests.current.get(message.id) ?? crypto.randomUUID();
    sendRequests.current.set(message.id, clientRequestId);
    setSendingId(message.id);
    setSendNotice("");
    setSendError(null);
    try {
      const response = await fetch(`${base}/${encodeURIComponent(message.id)}/resend`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientRequestId }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; operation?: { status: string } };
      if (!response.ok || !result.operation) throw new Error(result.message ?? "The email could not be sent again.");
      sendRequests.current.delete(message.id);
      const status = result.operation.status;
      setSendNotice(status === "CAPTURED" ? "A new copy was captured locally. No email was sent."
        : status === "SENT" ? "A new copy was sent."
          : status === "FAILED" || status === "SUPPRESSED" ? "A new copy was recorded, but it was not sent. Open it to see why."
            : "A new copy is queued to send.");
      setSent((value) => value + 1);
      // The button goes away once there is a newer copy, so focus moves to what happened.
      outcomeRef.current?.focus();
    } catch (caught) {
      setSendError({ id: message.id, text: caught instanceof Error ? caught.message : "The email could not be sent again." });
    } finally {
      setSendingId(null);
    }
  }

  const rows = state.status === "ready" ? state.data.rows : [];
  return (
    <section className="registration-related-panel" aria-labelledby="registration-email-history">
      <header>
        <span><Mail aria-hidden="true" size={17} /></span>
        <div><p className="eyebrow">Communication</p><h3 id="registration-email-history">Email history</h3><p className="quiet-copy">{MESSAGE_RETENTION_NOTE}</p></div>
        <strong>{state.status === "ready" ? rows.length : ""}</strong>
      </header>
      {(types.length > 0 || query !== "") && (
        <div className={styles.tools} ref={toolsRef}>
          <CommunicationFilterFields types={types} values={filters} onChange={setFilters} />
          <div className={styles.actions}>
            {query !== "" && <button className="text-button" type="button" onClick={() => {
              // This button goes away, so focus moves to the first filter.
              toolsRef.current?.querySelector("select")?.focus();
              setFilters(NO_TIMELINE_FILTERS);
            }}>Clear filters</button>}
            {state.status === "ready" && state.data.canExport && <ExportLink className={styles.link} href={`${base}/export${query ? `?${query}` : ""}`} />}
          </div>
          <p className="sr-only" role="status">{state.status === "ready" ? `${rows.length} ${rows.length === 1 ? "message" : "messages"} shown` : ""}</p>
        </div>
      )}
      <p className={styles.outcome} ref={outcomeRef} role="status" tabIndex={-1}>{sendNotice}</p>
      <div className="registration-related-list">
        {state.status === "loading" && <p className="quiet-copy" role="status">Loading email history…</p>}
        {state.status === "error" && <p className="quiet-copy" role="status">The email history could not be loaded.</p>}
        {rows.map((message) => {
          const delivery = messageDeliverySummary(message);
          return (
            <details className="registration-message" key={message.id} id={`message-${message.id}`}>
              <summary>
                <span>
                  <strong>{message.subject}</strong>
                  <small>{message.messageType} · To {message.recipientName ? `${message.recipientName} · ` : ""}<span translate="no">{message.recipientEmail}</span> ({message.recipientRole}) · {dateTime(delivery.date, timeZone)}</small>
                </span>
                <span className={`status-chip ${delivery.tone}`}>{delivery.label}</span>
              </summary>
              <div className="registration-message-body">
                {message.bodyText !== null
                  ? <p>{isRemovedMessage(message) ? REMOVED_CONTENT_NOTE : message.bodyText}</p>
                  : <p className={styles.withheld}>This message is about a health record, so its subject and text are shown only to staff who can view health information.</p>}
                <dl className={styles.facts}>
                  <div><dt>Message type</dt><dd>{message.messageType}</dd></div>
                  <div><dt>Template</dt><dd>{message.templateVersionLabel}</dd></div>
                  <div><dt>Recipient</dt><dd>{message.recipientName ? `${message.recipientName}, ` : ""}<span translate="no">{message.recipientEmail}</span> ({message.recipientRole})</dd></div>
                  <div><dt>Sent as</dt><dd>{message.senderName}</dd></div>
                  <div><dt>Replies go to</dt><dd>{message.replyTo ?? "Not set"}</dd></div>
                  {message.batch && <div><dt>Scheduled email</dt><dd>{message.batch.name}</dd></div>}
                  {message.documents?.length > 0 && (
                    <div>
                      <dt>Documents</dt>
                      <dd>{message.documents.map((item) => (
                        <span className={styles.document} key={`${item.filename}-${item.versionNumber}`}>
                          {item.filename}, version {item.versionNumber}, {item.sentAs}{item.linkExpiresAt ? ` until ${dateTime(item.linkExpiresAt, timeZone)}` : ""}
                        </span>
                      ))}</dd>
                    </div>
                  )}
                  <div><dt>Delivery</dt><dd>{delivery.label}, {message.attemptCount} {message.attemptCount === 1 ? "attempt" : "attempts"}</dd></div>
                  <div><dt>Created</dt><dd>{dateTime(message.createdAt, timeZone)}</dd></div>
                  {message.sentAt && <div><dt>Sent</dt><dd>{dateTime(message.sentAt, timeZone)}</dd></div>}
                  {message.deliveredAt && <div><dt>Delivered</dt><dd>{dateTime(message.deliveredAt, timeZone)}</dd></div>}
                  {message.failedAt && <div><dt>Failed</dt><dd>{dateTime(message.failedAt, timeZone)}</dd></div>}
                </dl>
                {message.retryOfMessageId && (
                  <p className={styles.note}>This message is a resend of an earlier one. <a className={styles.link} href={`#message-${message.retryOfMessageId}`}>Go to the original</a></p>
                )}
                {message.resentByMessageIds.length > 0 && (
                  <p className={styles.note}>
                    This message was resent {message.resentByMessageIds.length === 1 ? "once" : `${message.resentByMessageIds.length} times`}.{" "}
                    {message.resentByMessageIds.map((id, index) => <a className={styles.link} key={id} href={`#message-${id}`}>{index === 0 ? "Go to the resend" : `Resend ${index + 1}`}{" "}</a>)}
                  </p>
                )}
                {message.links?.length > 0 && (
                  <p className={styles.note}>
                    {message.links.map((link) => <a className={styles.link} href={link.href} key={link.href}>{`Open ${link.label.toLowerCase()}`}</a>)}
                  </p>
                )}
                {message.lastError && <p className="form-error">Delivery issue: {message.lastError}</p>}
                {(message.canSendAgain || (canResend && canResendConfirmationMessage(message))) && (
                  <div className={styles.rowActions}>
                    {message.canSendAgain && (
                      <button className={`text-button ${styles.rowButton}`} type="button" disabled={sendingId !== null} onClick={() => sendAgain(message)}>
                        <Send aria-hidden="true" size={14} />
                        {sendingId === message.id ? "Sending…" : "Send again"}
                      </button>
                    )}
                    {canResend && canResendConfirmationMessage(message) && (
                      <button
                        className={`text-button ${styles.rowButton}`}
                        type="button"
                        disabled={resendingMessageId === message.id}
                        onClick={() => onResend(message)}
                      >
                        <Send aria-hidden="true" size={14} />
                        {resendingMessageId === message.id ? "Resending…" : "Resend confirmation"}
                      </button>
                    )}
                  </div>
                )}
                {sendError?.id === message.id && <p className="form-error" ref={errorRef} role="alert" tabIndex={-1}>{sendError.text}</p>}
              </div>
            </details>
          );
        })}
        {state.status === "ready" && rows.length === 0 && <p className="quiet-copy">{query === "" ? "No emails are linked to this registration yet." : "No emails match these filters."}</p>}
        {state.status === "ready" && state.data.hasMore && <p className="quiet-copy">Only the newest {state.data.limit} messages are listed here. Older ones are not shown.</p>}
      </div>
    </section>
  );
}
