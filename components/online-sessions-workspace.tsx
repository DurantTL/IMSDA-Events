"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary, type ErrorSummaryItem } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  containsWebAddress,
  DEFAULT_WINDOW_MINUTES,
  DESCRIPTION_MAX,
  FALLBACK_MAX,
  LINK_MAX,
  linkKindLabels,
  linkKinds,
  meetingLinkSchema,
  NO_LINKS_IN_TITLE,
  onlineEventFormatLabels,
  onlineEventFormats,
  TITLE_MAX,
  type LinkKind,
  type OnlineEventFormat,
} from "@/modules/online-sessions/domain";
import type { StaffOnlineSetup, StaffSessionView } from "@/modules/online-sessions/repository";
import styles from "@/components/online-sessions-workspace.module.css";

type Message = { tone: "success" | "error"; text: string } | null;

const phaseText = { UPCOMING: "Joining is not open yet", OPEN: "Joining is open now", ENDED: "Joining has closed" } as const;

const SETUP_CHECKLIST = [
  "Turn the waiting room on, so you let people in.",
  "Start attendees with cameras and microphones off.",
  "Turn private chat off.",
  "Hide participant names from other attendees.",
  "Turn automatic recording off.",
];

async function callApi(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof data.message === "string" ? data.message : "The request could not be completed.");
  return data;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "Check your connection and try again.");

/** The "Show link" control: nothing is in the page until asked, and the request is logged. */
function SavedLink({ base, sessionId, kind, hint }: { base: string; sessionId: string; kind: LinkKind; hint: string | null }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = linkKindLabels[kind];
  if (!hint) return <li><span>{label}: not added. Choose Edit session to add it.</span></li>;
  async function show() {
    setBusy(true);
    setError("");
    try {
      const data = await callApi(`${base}/${encodeURIComponent(sessionId)}/link`, "POST", { kind });
      setUrl(String(data.url));
    } catch (failure) {
      setError(reasonOf(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li>
      <span>{label}: saved, <span translate="no">{hint}</span></span>
      {url
        ? <button className="secondary-button" onClick={() => setUrl("")} type="button">Hide {label.toLowerCase()}</button>
        : <button aria-busy={busy || undefined} className="secondary-button" disabled={busy} onClick={show} type="button">Show {label.toLowerCase()}</button>}
      {url && <input aria-label={label} className={styles.shown} onFocus={(event) => event.currentTarget.select()} readOnly value={url} />}
      {error && <span className={styles.error} role="alert">{error}</span>}
    </li>
  );
}

type LinkDraft = { mode: "keep" | "replace" | "remove"; url: string };
type Draft = {
  title: string;
  description: string;
  startsAt: string;
  endsAt: string;
  opens: string;
  closes: string;
  until: string;
  links: Record<LinkKind, LinkDraft>;
};

function draftFor(session: StaffSessionView | null): Draft {
  const links = Object.fromEntries(linkKinds.map((kind) => [kind, { mode: session?.links[kind] ? "keep" : "replace", url: "" }])) as Draft["links"];
  return {
    title: session?.title ?? "",
    description: session?.description ?? "",
    startsAt: session?.startsLocal ?? "",
    endsAt: session?.endsLocal ?? "",
    opens: String(session?.opensMinutesBefore ?? DEFAULT_WINDOW_MINUTES),
    closes: String(session?.closesMinutesAfter ?? DEFAULT_WINDOW_MINUTES),
    until: session?.recordingAvailableUntil ?? "",
    links,
  };
}

function problemsIn(draft: Draft, prefix: string, kinds: readonly LinkKind[], saved: StaffSessionView["links"] | null) {
  const found: Record<string, string> = {};
  if (!draft.title.trim()) found.title = "Give the session a title.";
  else if (containsWebAddress(draft.title)) found.title = NO_LINKS_IN_TITLE;
  if (!draft.startsAt) found.startsAt = "Enter when it starts.";
  if (!draft.endsAt) found.endsAt = "Enter when it ends.";
  else if (draft.startsAt && draft.endsAt <= draft.startsAt) found.endsAt = "The session must end after it starts.";
  for (const field of ["opens", "closes"] as const) {
    const value = Number(draft[field]);
    if (draft[field].trim() === "" || !Number.isInteger(value) || value < 0 || value > 1440) found[field] = "Use a whole number from 0 to 1440.";
  }
  for (const kind of kinds) {
    const link = draft.links[kind];
    if (link.mode === "keep" || link.mode === "remove") continue;
    if (!link.url.trim()) {
      const name = linkKindLabels[kind].toLowerCase();
      if (saved?.[kind]) found[kind] = `Enter the new ${name}, or choose Keep saved ${name} or Remove ${name}.`;
      continue;
    }
    const parsed = meetingLinkSchema.safeParse(link.url);
    if (!parsed.success) found[kind] = parsed.error.issues[0].message;
  }
  const hasRecording = kinds.includes("recording") && (draft.links.recording.mode === "keep" || (draft.links.recording.mode === "replace" && Boolean(draft.links.recording.url.trim())));
  if (hasRecording && !draft.until) found.until = "Choose the last day the recording is available.";
  const labels: Record<string, string> = {
    title: "Title", startsAt: "Starts", endsAt: "Ends", opens: "Opens before", closes: "Stays open after", until: "Recording available until",
    join: linkKindLabels.join, host: linkKindLabels.host, recording: linkKindLabels.recording,
  };
  const items: ErrorSummaryItem[] = Object.entries(found).map(([field, message]) => ({ targetId: `${prefix}-${field}`, message: summaryMessage(labels[field], message) }));
  return { found, items };
}

function SessionForm({ base, session, youth, onSaved, onCancel, onDirtyChange }: {
  base: string;
  session: StaffSessionView | null;
  youth: boolean;
  onSaved: (setup: StaffOnlineSetup, text: string) => void;
  onCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const prefix = `online-${session?.id ?? "new"}`;
  const kinds = youth ? linkKinds.filter((kind) => kind !== "recording") : linkKinds;
  const [draft, setDraft] = useState(() => draftFor(session));
  const [dirty, setDirtyState] = useState(false);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState("");
  const addedRef = useRef<HTMLDivElement>(null);
  // The new session appears above this form and pushes it down, so bring the confirmation back into view.
  useEffect(() => { if (added) addedRef.current?.scrollIntoView?.({ block: "center" }); }, [added]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const { ref: summaryRef, items, show, clear, clearField } = useFormErrorSummary();
  const { confirm, confirmDialog } = useConfirm();
  useUnsavedChangesGuard(dirty && !busy);

  function setDirty(next: boolean) {
    setDirtyState(next);
    onDirtyChange?.(next);
  }
  function change(field: keyof Omit<Draft, "links">, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
    setDirty(true);
    setAdded("");
    setErrors((current) => ({ ...current, [field]: "" }));
    clearField(`${prefix}-${field}`);
  }
  function changeLink(kind: LinkKind, next: LinkDraft) {
    setDraft((current) => ({ ...current, links: { ...current.links, [kind]: next } }));
    setDirty(true);
    setErrors((current) => ({ ...current, [kind]: "" }));
    clearField(`${prefix}-${kind}`);
  }
  async function removeLink(kind: LinkKind) {
    const label = linkKindLabels[kind].toLowerCase();
    if (!(await confirm({
      title: `Remove the ${label}`,
      body: `The saved ${label} is removed when you save. A link already opened stays valid at the provider until you reset it there.`,
      confirmLabel: `Remove ${label}`,
      destructive: true,
    }))) return;
    changeLink(kind, { mode: "remove", url: "" });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problems = problemsIn(draft, prefix, kinds, session?.links ?? null);
    setErrors(problems.found);
    setMessage("");
    setAdded("");
    if (problems.items.length > 0) return show(problems.items);
    clear();
    const links: Partial<Record<`${LinkKind}Url`, string | null>> = {};
    for (const kind of kinds) {
      const link = draft.links[kind];
      if (link.mode === "remove") links[`${kind}Url`] = null;
      else if (link.mode === "replace" && link.url.trim()) links[`${kind}Url`] = link.url.trim();
    }
    setBusy(true);
    try {
      const body = {
        title: draft.title,
        description: draft.description.trim() || null,
        startsAt: draft.startsAt,
        endsAt: draft.endsAt,
        opensMinutesBefore: Number(draft.opens),
        closesMinutesAfter: Number(draft.closes),
        ...(youth ? {} : { recordingAvailableUntil: draft.until || null }),
        ...links,
      };
      const data = await callApi(session ? `${base}/${encodeURIComponent(session.id)}` : base, session ? "PATCH" : "POST", body);
      setDirty(false);
      if (!session) {
        setDraft(draftFor(null));
        setAdded(savedMessage("The session was added."));
      }
      onSaved(data as unknown as StaffOnlineSetup, savedMessage());
    } catch (failure) {
      setMessage(notSavedMessage(reasonOf(failure)));
    } finally {
      setBusy(false);
    }
  }

  const id = (field: string) => `${prefix}-${field}`;
  const errorProps = (field: string, helpId?: string) => fieldErrorProps(`${id(field)}-error`, errors[field], helpId);
  const errorFor = (field: string) => <FieldError id={`${id(field)}-error`}>{errors[field]}</FieldError>;
  const text = (field: keyof Omit<Draft, "links">, label: string, props: Record<string, unknown>) => (
    <label className={styles.field} htmlFor={id(field)}>
      {label}
      <input {...errorProps(field)} disabled={busy} id={id(field)} onChange={(event) => change(field, event.target.value)} value={draft[field]} {...props} />
      {errorFor(field)}
    </label>
  );

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      {confirmDialog}
      {items.length > 0 && <FormErrorSummary items={items} ref={summaryRef} />}
      <label className={styles.field} htmlFor={id("title")}>
        Title
        <input {...errorProps("title", id("title-help"))} disabled={busy} id={id("title")} maxLength={TITLE_MAX} onChange={(event) => change("title", event.target.value)} required value={draft.title} />
        <small className={styles.help} id={id("title-help")}>No meeting links here. Titles show on the public event page.</small>
        {errorFor("title")}
      </label>
      <label className={styles.field} htmlFor={id("description")}>
        Description (optional)
        <textarea aria-describedby={id("description-help")} disabled={busy} id={id("description")} maxLength={DESCRIPTION_MAX} onChange={(event) => change("description", event.target.value)} rows={3} value={draft.description} />
        <small className={styles.help} id={id("description-help")}>No meeting links here. Use the link fields below.</small>
      </label>
      <div className={styles.pair}>
        {text("startsAt", "Starts", { type: "datetime-local", required: true })}
        {text("endsAt", "Ends", { type: "datetime-local", required: true })}
        {text("opens", "Opens this many minutes before", { type: "number", min: 0, max: 1440, inputMode: "numeric" })}
        {text("closes", "Stays open this many minutes after", { type: "number", min: 0, max: 1440, inputMode: "numeric" })}
      </div>
      {kinds.map((kind) => {
        const link = draft.links[kind];
        const saved = session?.links[kind] ?? null;
        const label = linkKindLabels[kind];
        return (
          <div className={styles.field} key={kind}>
            {link.mode === "replace" ? (
              <label className={styles.field} htmlFor={id(kind)}>
                {label}{saved ? " (new)" : " (optional)"}
                <input {...errorProps(kind)} autoComplete="off" disabled={busy} id={id(kind)} inputMode="url" maxLength={LINK_MAX} onChange={(event) => changeLink(kind, { mode: "replace", url: event.target.value })} spellCheck={false} type="url" value={link.url} />
                {errorFor(kind)}
              </label>
            ) : (
              <p className={styles.line} id={id(kind)}>
                {label}: {link.mode === "remove" ? "removed when you save" : <>saved, <span translate="no">{saved}</span></>}
              </p>
            )}
            {saved && (
              <div className={styles.actions}>
                {link.mode === "keep" && <button className="secondary-button" disabled={busy} onClick={() => changeLink(kind, { mode: "replace", url: "" })} type="button">Replace {label.toLowerCase()}</button>}
                {link.mode === "keep" && <button className="secondary-button" disabled={busy} onClick={() => removeLink(kind)} type="button">Remove {label.toLowerCase()}</button>}
                {link.mode !== "keep" && <button className="secondary-button" disabled={busy} onClick={() => changeLink(kind, { mode: "keep", url: "" })} type="button">Keep saved {label.toLowerCase()}</button>}
              </div>
            )}
          </div>
        );
      })}
      {!youth && text("until", "Recording available until (last day)", { type: "date" })}
      <div className={styles.actions}>
        <button aria-busy={busy || undefined} className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : session ? "Save session" : "Add session"}</button>
        {onCancel && <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>}
      </div>
      <FormMessage message={message} tone="error" />
      {added && <div ref={addedRef}><FormMessage message={added} tone="success" /></div>}
    </form>
  );
}

function DeliveryForm({ base, setup, onSaved }: { base: string; setup: StaffOnlineSetup; onSaved: (setup: StaffOnlineSetup) => void }) {
  const [format, setFormat] = useState<OnlineEventFormat>(setup.format);
  const [fallback, setFallback] = useState(setup.fallbackInstructions ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const dirty = format !== setup.format || fallback.trim() !== (setup.fallbackInstructions ?? "");
  useUnsavedChangesGuard(dirty && !busy);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const data = await callApi(`${base}/settings`, "PUT", { format, fallbackInstructions: fallback.trim() || null });
      setFallback((data.fallbackInstructions as string | null) ?? "");
      onSaved(data as unknown as StaffOnlineSetup);
      setMessage({ tone: "success", text: savedMessage() });
    } catch (failure) {
      setMessage({ tone: "error", text: notSavedMessage(reasonOf(failure)) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={styles.form} onSubmit={submit}>
      <label className={styles.field} htmlFor="online-format">
        How people attend
        <select disabled={busy} id="online-format" onChange={(event) => { setFormat(event.target.value as OnlineEventFormat); setMessage(null); }} value={format}>
          {onlineEventFormats.map((value) => <option key={value} value={value}>{onlineEventFormatLabels[value]}</option>)}
        </select>
      </label>
      <label className={styles.field} htmlFor="online-fallback">
        If the online session fails (optional)
        <textarea aria-describedby="online-fallback-help" disabled={busy} id="online-fallback" maxLength={FALLBACK_MAX} onChange={(event) => { setFallback(event.target.value); setMessage(null); }} rows={4} value={fallback} />
        <small className={styles.help} id="online-fallback-help">Registered attendees can read this at any time. Don&apos;t put a meeting link or password here.</small>
      </label>
      <div className={styles.actions}>
        <button aria-busy={busy || undefined} className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save delivery settings"}</button>
      </div>
      {message && <FormMessage message={message.text} tone={message.tone} />}
    </form>
  );
}

/** Staff setup for online sessions (#86). Links are write-only here: staff see a host name and ask to show one link. */
export function OnlineSessionsWorkspace({ eventId, initial }: { eventId: string; initial: StaffOnlineSetup }) {
  const base = `/api/events/${encodeURIComponent(eventId)}/online-sessions`;
  const [setup, setSetup] = useState(initial);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const { confirm, confirmDialog } = useConfirm();
  const editDirty = useRef(false);

  /** Closes the open edit form (or moves to another session's), asking first when it has unsaved changes. */
  async function editSession(next: string | null) {
    const open = setup.sessions.find((session) => session.id === editing);
    if (open && editDirty.current && !(await confirm({
      title: "Discard your changes",
      body: `Your unsaved changes to ${open.title} will be lost.`,
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      destructive: true,
    }))) return;
    editDirty.current = false;
    setEditing(next);
    setMessage(null);
  }

  async function remove(session: StaffSessionView) {
    if (!(await confirm({
      title: `Delete ${session.title}`,
      body: "The session and its saved links are removed. A link already opened stays valid at the provider until you reset it there.",
      confirmLabel: `Delete ${session.title}`,
      destructive: true,
    }))) return;
    setMessage(null);
    try {
      setSetup(await callApi(`${base}/${encodeURIComponent(session.id)}`, "DELETE") as unknown as StaffOnlineSetup);
      setMessage({ tone: "success", text: "Session deleted." });
    } catch (failure) {
      setMessage({ tone: "error", text: notSavedMessage(reasonOf(failure)) });
    }
  }

  return (
    <div className={styles.stack}>
      {confirmDialog}
      <section aria-labelledby="online-delivery" className="panel">
        <h2 className={styles.heading} id="online-delivery">Delivery</h2>
        <DeliveryForm base={base} onSaved={setSetup} setup={setup} />
      </section>

      <section aria-labelledby="online-checklist" className="panel">
        <h2 className={styles.heading} id="online-checklist">Check these in your meeting provider</h2>
        <ul className={styles.checklist}>{SETUP_CHECKLIST.map((item) => <li key={item}>{item}</li>)}</ul>
        <p className={styles.help}>A link that has already been opened stays valid at the provider. If one leaks, reset it there first, then replace it here.</p>
      </section>

      <section aria-labelledby="online-sessions-list" className="panel">
        <h2 className={styles.heading} id="online-sessions-list">Sessions</h2>
        <p className={styles.help}>Times are in the event&apos;s time zone. Copying an event does not copy its sessions or links.</p>
        {setup.youth && <p className={styles.help}>Recording links aren&apos;t offered for club events or events that check adults&apos; backgrounds.</p>}
        {message && <FormMessage message={message.text} tone={message.tone} />}
        {setup.sessions.length === 0 ? (
          <p className={styles.line}>No sessions yet, so attendees see nothing to join. Add the first one below.</p>
        ) : (
          <ul className={styles.list}>
            {setup.sessions.map((session) => (
              <li className={styles.card} key={session.id}>
                <h3 className={styles.title}>{session.title}</h3>
                <p className={styles.line}>{session.whenLabel}</p>
                <p className={styles.line}>{phaseText[session.phase]} (opens {session.opensMinutesBefore} minutes before, closes {session.closesMinutesAfter} minutes after).</p>
                {session.description && <p className={styles.line}>{session.description}</p>}
                {editing === session.id ? (
                  <SessionForm
                    base={base}
                    onCancel={() => editSession(null)}
                    onDirtyChange={(dirty) => { editDirty.current = dirty; }}
                    onSaved={(next, text) => { editDirty.current = false; setSetup(next); setEditing(null); setMessage({ tone: "success", text }); }}
                    session={session}
                    youth={setup.youth}
                  />
                ) : (
                  <>
                    <ul className={styles.links}>
                      {linkKinds.filter((kind) => kind !== "recording" || !setup.youth).map((kind) => (
                        <SavedLink base={base} hint={session.links[kind]} key={`${session.id}:${kind}:${session.links[kind]}`} kind={kind} sessionId={session.id} />
                      ))}
                    </ul>
                    {session.links.recording && session.recordingUntilLabel && <p className={styles.line}>Recording available through {session.recordingUntilLabel}.</p>}
                    <div className={styles.actions}>
                      <button className="secondary-button" onClick={() => editSession(session.id)} type="button">Edit session</button>
                      <button className="secondary-button" onClick={() => remove(session)} type="button">Delete session</button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="online-add" className="panel">
        <h2 className={styles.heading} id="online-add">Add a session</h2>
        <SessionForm base={base} onSaved={(next) => { setSetup(next); setMessage(null); }} session={null} youth={setup.youth} />
      </section>
    </div>
  );
}
