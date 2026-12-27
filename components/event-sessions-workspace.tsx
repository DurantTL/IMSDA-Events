"use client";

import { useState } from "react";
import { EditorDialog } from "@/components/editor-dialog";
import { EmptyState } from "@/components/empty-state";
import { NavigationLink as Link } from "@/components/navigation-link";
import { ExportLink } from "@/components/export-link";
import { FormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, savedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { fieldMessages, sendJson, useFieldErrors } from "@/components/use-field-errors";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { sortOrderText, sortRows, type SortState } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import {
  MAX_INSTRUCTIONS_LENGTH,
  MAX_SESSION_TEXT_LENGTH,
  MAX_SESSION_TITLE_LENGTH,
  audienceText,
  capacityText,
  feeCentsFromText,
  feeText,
  occurrenceInputSchema,
  occurrenceTimeProblem,
  scheduleRows,
  sessionInputSchema,
  signedUpText,
  visibilityText,
  whenText,
  type AttendeeTypeOption,
  type OccurrenceView,
  type ScheduleState,
  type SessionView,
} from "@/modules/event-sessions/domain";
import styles from "@/components/event-sessions.module.css";

/** A result is said by the section whose button caused it, so nothing above it moves (rules B9 and B17). */
type Section = "signup" | "sessions" | "times";
type Dialog = { kind: "session"; session: SessionView | null } | { kind: "time"; session: SessionView; occurrence: OccurrenceView | null } | null;
type Row = ReturnType<typeof scheduleRows>[number];

const SESSION_COLUMNS = ["title", "times", "fee", "visibility"] as const;
type SessionColumn = (typeof SESSION_COLUMNS)[number];
const SESSION_SORT: SortState<SessionColumn> = { key: "title", dir: "asc" };
const sessionWords: Record<SessionColumn, string> = { title: "title", times: "number of times", fee: "fee", visibility: "visibility" };

const TIME_COLUMNS = ["when", "session", "location", "leader", "signups"] as const;
type TimeColumn = (typeof TIME_COLUMNS)[number];
const TIME_SORT: SortState<TimeColumn> = { key: "when", dir: "asc" };
const timeAccessors: Record<Exclude<TimeColumn, "signups">, (row: Row) => string | number> = {
  when: (row) => row.startsAt,
  session: (row) => row.session.title,
  location: (row) => row.locationText,
  leader: (row) => row.leaderName,
};
const timeWords: Record<TimeColumn, string> = { when: "start time", session: "session", location: "location", leader: "leader", signups: "number signed up" };
const PAGE_SIZE = 25;

/** The sessions and the schedule of their times (#207). The server checks permission, the module switch and the times on every call. */
export function EventSessionsWorkspace({ eventId, eventName, initial, canConfigure, canSetFees }: { eventId: string; eventName: string; initial: ScheduleState; canConfigure: boolean; canSetFees: boolean }) {
  const base = `/api/events/${encodeURIComponent(eventId)}/sessions`;
  const [state, setState] = useState(initial);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ at: Section; tone: "success" | "error"; text: string } | null>(null);
  const [sessionPage, setSessionPage] = useState(1);
  const [timePage, setTimePage] = useState(1);
  const sessionSort = useAddressSort(SESSION_COLUMNS, SESSION_SORT, () => setSessionPage(1), "session");
  const timeSort = useAddressSort(TIME_COLUMNS, TIME_SORT, () => setTimePage(1), "time");
  const { confirm, confirmDialog } = useConfirm();
  useUnsavedChangesGuard(dirty);

  const timeCount = (sessionId: string) => state.occurrences.filter((row) => row.sessionId === sessionId).length;
  const sessions = sortRows(state.sessions, sessionSort.key, sessionSort.dir, {
    title: (session) => session.title,
    times: (session) => timeCount(session.id),
    fee: (session) => session.feeCents,
    visibility: (session) => visibilityText(session.isVisible),
  });
  const all = scheduleRows(state);
  const signedUp = (occurrenceId: string) => state.signupCounts[occurrenceId] ?? 0;
  const times = sortRows(all, timeSort.key, timeSort.dir, { ...timeAccessors, signups: (row: Row) => signedUp(row.id) });
  const sessionSlice = paginate(sessions, sessionPage, PAGE_SIZE);
  const timeSlice = paginate(times, timePage, PAGE_SIZE);

  const messageFor = (at: Section) => <FormMessage alwaysMounted message={message?.at === at ? message.text : ""} tone={message?.tone ?? "success"} />;

  function open(next: Dialog) {
    setMessage(null);
    setDirty(false);
    setDialog(next);
  }

  async function requestClose() {
    if (dirty && !(await confirm({ title: "Discard your changes?", body: "What you typed will be lost.", confirmLabel: "Discard changes", destructive: true }))) return;
    setDirty(false);
    setDialog(null);
  }

  async function reload(at: Section) {
    try {
      const response = await fetch(base, { cache: "no-store" });
      if (response.ok) { setState(await response.json() as ScheduleState); return; }
    } catch { /* said below */ }
    setMessage({ at, tone: "error", text: "The list could not be refreshed. Reload the page." });
  }

  async function saved(text: string) {
    const at: Section = dialog?.kind === "time" ? "times" : "sessions";
    setDirty(false);
    setDialog(null);
    setMessage({ at, tone: "success", text: savedMessage(text) });
    await reload(at);
  }

  async function setCancelled(at: Section, id: string, url: string, name: string, cancelled: boolean, feeCents: number) {
    const what = at === "sessions" ? "session" : "time";
    const money = feeCents > 0 ? " Session fees for its sign-ups come off their balances, and go back on if you restore it. Nothing is refunded automatically." : "";
    if (cancelled && !(await confirm({ title: `Cancel ${name}?`, body: `The ${what} stays on the schedule marked Cancelled. You can restore it.${money}`, confirmLabel: `Cancel ${what}`, cancelLabel: "Keep it", destructive: true }))) return;
    setBusy(id);
    setMessage(null);
    const result = await sendJson(url, "PUT", { cancelled });
    setMessage("error" in result ? { at, tone: "error", text: result.error } : { at, tone: "success", text: savedMessage(`${name} was ${cancelled ? "cancelled" : "restored"}.`) });
    await reload(at);
    setBusy("");
  }

  async function setOpen(open: boolean) {
    if (open && !(await confirm({ title: "Open sign-up?", body: "Registrants with a submitted or confirmed registration can then pick visible sessions from their private registration page. The event must also be published.", confirmLabel: "Open sign-up" }))) return;
    setBusy("signup");
    setMessage(null);
    const result = await sendJson(`${base}/signup-setting`, "PUT", { open });
    setMessage("error" in result ? { at: "signup", tone: "error", text: result.error } : { at: "signup", tone: "success", text: savedMessage(open ? "Sign-up is open." : "Sign-up is closed.") });
    await reload("signup");
    setBusy("");
  }

  const sessionUrl = (id: string) => `${base}/${encodeURIComponent(id)}`;
  const status = (cancelled: boolean) => (cancelled ? <span className="status-chip coral">Cancelled</span> : "Active");

  return (
    <div className={styles.stack}>
      {confirmDialog}
      <div className={styles.printOnly} data-testid="session-schedule-print">
        <p><span translate="no">{eventName}</span></p>
        <ul>
          {all.map((row) => (
            <li key={row.id}>
              <strong>{whenText(row, state.timeZone)}</strong>: <span translate="no">{row.session.title}</span>
              {row.off && " (Cancelled)"}
              {row.locationText && <>. Location: <span translate="no">{row.locationText}</span></>}
              {row.leaderName && <>. Leader: <span translate="no">{row.leaderName}</span></>}
              . Capacity: {capacityText(row.capacity)}. Fee: {feeText(row.session.feeCents)}. Open to: <span translate="no">{audienceText(row.session, state.attendeeTypes)}</span>.
              {row.session.instructions && <><br /><span translate="no">{row.session.instructions}</span></>}
            </li>
          ))}
        </ul>
      </div>

      <section aria-labelledby="event-session-signup-heading" className={`panel page-stack ${styles.noPrint}`}>
        <h2 id="event-session-signup-heading">Registrant sign-up</h2>
        <p className={styles.muted}>
          {state.signupOpen
            ? "Open. Registrants pick visible sessions from their private registration page."
            : "Closed. Registrants don't see sessions. Sign-ups already made are kept, and staff can still add or remove people."}
        </p>
        {canConfigure ? (
          <div className={styles.toolbar}>
            <button className="secondary-button" disabled={busy === "signup"} onClick={() => void setOpen(!state.signupOpen)} type="button">{busy === "signup" ? "Saving…" : state.signupOpen ? "Close sign-up" : "Open sign-up"}</button>
          </div>
        ) : (
          <p className={styles.muted}>Ask an event administrator to open or close it.</p>
        )}
        {messageFor("signup")}
      </section>

      <section aria-labelledby="event-sessions-heading" className={`panel page-stack ${styles.noPrint}`}>
        <h2 id="event-sessions-heading">Sessions</h2>
        <div className={styles.toolbar}>
          <button className="primary-button" onClick={() => open({ kind: "session", session: null })} type="button">Add session</button>
        </div>
        {messageFor("sessions")}
        {sessions.length === 0 ? (
          <EmptyState announce={false} className="empty-state" title="No sessions yet">A session is a seminar, workshop or activity. Choose Add session, then add the times it happens.</EmptyState>
        ) : (
          <div className="report-table-wrap">
            <SortOrderNote>{sortOrderText(sessionWords[sessionSort.key ?? "title"], sessionSort.dir, sessionSort.key === "times" || sessionSort.key === "fee" ? "number" : "text")}</SortOrderNote>
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">Sessions</caption>
              <thead role="rowgroup">
                <tr role="row">
                  <SortableHeader active={sessionSort.key === "title"} direction={sessionSort.dir} label="Title" onSort={() => sessionSort.toggle("title")} />
                  <th role="columnheader" scope="col">Open to</th>
                  <SortableHeader active={sessionSort.key === "times"} direction={sessionSort.dir} label="Times" onSort={() => sessionSort.toggle("times")} />
                  <SortableHeader active={sessionSort.key === "fee"} direction={sessionSort.dir} label="Fee" onSort={() => sessionSort.toggle("fee")} />
                  <SortableHeader active={sessionSort.key === "visibility"} direction={sessionSort.dir} label="Visibility" onSort={() => sessionSort.toggle("visibility")} />
                  <th role="columnheader" scope="col">Status</th>
                  <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {sessionSlice.items.map((session) => (
                  <tr key={session.id} role="row">
                    <th className={styles.wrap} role="rowheader" scope="row" translate="no">{session.title}</th>
                    <td {...cardCell("Open to")} translate="no">{audienceText(session, state.attendeeTypes)}</td>
                    <td {...cardCell("Times")}>{timeCount(session.id)}</td>
                    <td {...cardCell("Fee")}>{feeText(session.feeCents)}</td>
                    <td {...cardCell("Visibility")}>{visibilityText(session.isVisible)}</td>
                    <td {...cardCell("Status")}>{status(session.cancelled)}</td>
                    <td {...cardCell(null)}>
                      <div className={`${styles.actions} ${styles.rowActions}`}>
                        {session.cancelled ? (
                          <button aria-label={`Restore ${session.title}`} className="secondary-button" disabled={busy === session.id} onClick={() => void setCancelled("sessions", session.id, `${sessionUrl(session.id)}/status`, session.title, false, session.feeCents)} type="button">{busy === session.id ? "Saving…" : "Restore"}</button>
                        ) : (
                          <>
                            <button aria-label={`Add a time for ${session.title}`} className="secondary-button" onClick={() => open({ kind: "time", session, occurrence: null })} type="button">Add time</button>
                            <button aria-label={`Edit ${session.title}`} className="secondary-button" onClick={() => open({ kind: "session", session })} type="button">Edit</button>
                            <button aria-label={`Cancel the session ${session.title}`} className="secondary-button" disabled={busy === session.id} onClick={() => void setCancelled("sessions", session.id, `${sessionUrl(session.id)}/status`, session.title, true, session.feeCents)} type="button">{busy === session.id ? "Saving…" : "Cancel session"}</button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ListPager label="Session pages" noun="sessions" nounOne="session" onPage={setSessionPage} slice={sessionSlice} />
      </section>

      {sessions.length > 0 && (
        <section aria-labelledby="event-session-times-heading" className={`panel page-stack ${styles.noPrint}`}>
          <h2 id="event-session-times-heading">Schedule</h2>
          <p className={styles.muted}>Times are in the event&rsquo;s time zone, <span translate="no">{state.timeZone}</span>.</p>
          {times.length > 0 && (
            <div className={styles.toolbar}>
              <button className="secondary-button" onClick={() => window.print()} type="button">Print schedule</button>
              <ExportLink className="secondary-button" href={`${base}/export`}>Download CSV</ExportLink>
            </div>
          )}
          {messageFor("times")}
          {times.length === 0 ? (
            <p className={styles.muted}>No times yet. Choose Add time beside a session above.</p>
          ) : (
            <div className="report-table-wrap">
              <SortOrderNote>{sortOrderText(timeWords[timeSort.key ?? "when"], timeSort.dir, timeSort.key === "signups" ? "number" : (timeSort.key ?? "when") === "when" ? "date" : "text")}</SortOrderNote>
              <table className="report-table table-cards" role="table">
                <caption className="sr-only">Session times</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    <SortableHeader active={timeSort.key === "when"} direction={timeSort.dir} label="When" onSort={() => timeSort.toggle("when")} />
                    <SortableHeader active={timeSort.key === "session"} direction={timeSort.dir} label="Session" onSort={() => timeSort.toggle("session")} />
                    <SortableHeader active={timeSort.key === "location"} direction={timeSort.dir} label="Location" onSort={() => timeSort.toggle("location")} />
                    <SortableHeader active={timeSort.key === "leader"} direction={timeSort.dir} label="Leader" onSort={() => timeSort.toggle("leader")} />
                    <SortableHeader active={timeSort.key === "signups"} direction={timeSort.dir} label="Signed up" onSort={() => timeSort.toggle("signups")} />
                    <th role="columnheader" scope="col">Status</th>
                    <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {timeSlice.items.map((row) => {
                    const name = `${row.session.title}, ${whenText(row, state.timeZone)}`;
                    const url = `${sessionUrl(row.sessionId)}/occurrences/${encodeURIComponent(row.id)}/status`;
                    return (
                      <tr key={row.id} role="row">
                        <th role="rowheader" scope="row">{whenText(row, state.timeZone)}</th>
                        <td {...cardCell("Session")} className={styles.wrap} translate="no">{row.session.title}</td>
                        <td {...cardCell("Location")} className={styles.wrap} translate="no">{row.locationText}</td>
                        <td {...cardCell("Leader")} className={styles.wrap} translate="no">{row.leaderName}</td>
                        <td {...cardCell("Signed up")}>
                          <Link aria-label={`${signedUpText(signedUp(row.id), row.capacity)} signed up: see the list for ${name}`} className={styles.rosterLink} href={`/more/sessions/${encodeURIComponent(row.id)}?event=${encodeURIComponent(eventId)}`}>
                            {signedUpText(signedUp(row.id), row.capacity)}
                          </Link>
                        </td>
                        <td {...cardCell("Status")}>{status(row.off)}</td>
                        <td {...cardCell(null)}>
                          <div className={`${styles.actions} ${styles.rowActions}`}>
                            {row.session.cancelled ? (
                              <span className={styles.muted}>Session cancelled</span>
                            ) : row.cancelled ? (
                              <button aria-label={`Restore ${name}`} className="secondary-button" disabled={busy === row.id} onClick={() => void setCancelled("times", row.id, url, name, false, row.session.feeCents)} type="button">{busy === row.id ? "Saving…" : "Restore"}</button>
                            ) : (
                              <>
                                <button aria-label={`Edit ${name}`} className="secondary-button" onClick={() => open({ kind: "time", session: row.session, occurrence: row })} type="button">Edit</button>
                                <button aria-label={`Cancel the time ${name}`} className="secondary-button" disabled={busy === row.id} onClick={() => void setCancelled("times", row.id, url, name, true, row.session.feeCents)} type="button">{busy === row.id ? "Saving…" : "Cancel time"}</button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <ListPager label="Schedule pages" noun="times" nounOne="time" onPage={setTimePage} slice={timeSlice} />
        </section>
      )}

      {dialog?.kind === "session" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the session form" onRequestClose={requestClose} title={dialog.session ? "Edit session" : "Add session"}>
          <SessionForm base={base} canSetFees={canSetFees} onCancel={requestClose} onDirty={() => setDirty(true)} onSaved={saved} session={dialog.session} types={state.attendeeTypes} />
        </EditorDialog>
      )}
      {dialog?.kind === "time" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the time form" eyebrow={dialog.session.title} onRequestClose={requestClose} title={dialog.occurrence ? "Edit time" : "Add time"}>
          <TimeForm base={base} occurrence={dialog.occurrence} onCancel={requestClose} onDirty={() => setDirty(true)} onSaved={saved} previous={state.occurrences.filter((row) => row.sessionId === dialog.session.id).at(-1) ?? null} sessionId={dialog.session.id} timeZone={state.timeZone} />
        </EditorDialog>
      )}
    </div>
  );
}

type FormProps = { base: string; onCancel: () => void; onDirty: () => void; onSaved: (message: string) => Promise<void> };

function SessionForm({ base, canSetFees, session, types, onCancel, onDirty, onSaved }: FormProps & { canSetFees: boolean; session: SessionView | null; types: AttendeeTypeOption[] }) {
  const [title, setTitle] = useState(session?.title ?? "");
  const [instructions, setInstructions] = useState(session?.instructions ?? "");
  const [typeIds, setTypeIds] = useState(session?.attendeeTypeIds ?? []);
  const [isVisible, setIsVisible] = useState(session?.isVisible ?? false);
  const [fee, setFee] = useState(session?.feeCents ? (session.feeCents / 100).toFixed(2) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { summaryRef, summaryItems, ...fields } = useFieldErrors("event-session", { title: "Title", instructions: "Instructions", feeCents: "Fee" });
  const offered = types.filter((type) => type.isActive || typeIds.includes(type.id));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    // Someone who can't change prices sends no fee, so the one on file is kept.
    const input = { title, instructions, isVisible, attendeeTypeIds: typeIds, ...(canSetFees ? { feeCents: feeCentsFromText(fee) } : {}) };
    const parsed = sessionInputSchema.safeParse(input);
    if (!fields.report(fieldMessages<"title" | "instructions" | "feeCents">(parsed.success ? [] : parsed.error.issues))) return;
    setBusy(true);
    const result = session
      ? await sendJson(`${base}/${encodeURIComponent(session.id)}`, "PATCH", { ...input, updatedAt: session.updatedAt })
      : await sendJson(base, "POST", input);
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved(session ? "The session was updated." : "The session was added.");
  }

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
      <label className={styles.field}>Title<input {...fields.props("title")} autoComplete="off" maxLength={MAX_SESSION_TITLE_LENGTH} onChange={(event) => { fields.changed("title"); setTitle(event.target.value); onDirty(); }} required value={title} />{fields.message("title")}</label>
      <label className={styles.field}>Instructions (optional)<textarea {...fields.props("instructions")} maxLength={MAX_INSTRUCTIONS_LENGTH} onChange={(event) => { fields.changed("instructions"); setInstructions(event.target.value); onDirty(); }} rows={3} value={instructions} />{fields.message("instructions")}</label>
      {offered.length > 0 && (
        <fieldset className={styles.choices}>
          <legend>Limit to attendee types (optional)</legend>
          {offered.map((type) => (
            <label className={styles.check} key={type.id}>
              <input checked={typeIds.includes(type.id)} onChange={(event) => { setTypeIds((current) => (event.target.checked ? [...current, type.id] : current.filter((id) => id !== type.id))); onDirty(); }} type="checkbox" />
              <span translate="no">{type.label}</span>
            </label>
          ))}
          <p className={styles.muted}>Check none to leave it open to everyone. Changing this keeps sign-ups already made.</p>
        </fieldset>
      )}
      {canSetFees ? (
        <>
          <label className={styles.field}>Fee in dollars (optional)<input {...fields.props("feeCents")} autoComplete="off" inputMode="decimal" onChange={(event) => { fields.changed("feeCents"); setFee(event.target.value); onDirty(); }} value={fee} />{fields.message("feeCents")}</label>
          <p className={styles.muted}>Charged to the registration for each person who signs up. Leave it empty for no fee. A change applies to new sign-ups only.</p>
        </>
      ) : (
        <p className={styles.muted}>Fee: {feeText(session?.feeCents ?? 0)}. Setting a fee needs permission to change prices; ask your event administrator.</p>
      )}
      <label className={styles.check}><input checked={isVisible} onChange={(event) => { setIsVisible(event.target.checked); onDirty(); }} type="checkbox" />Mark as visible to attendees</label>
      <p className={styles.muted}>Registrants see it only while sign-up is open.</p>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save session"}</button>
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}

type TimeKey = "startsAt" | "endsAt" | "locationText" | "leaderName" | "capacity";

/** A new time starts with the location, leader and capacity of the session's last one. */
function TimeForm({ base, sessionId, occurrence, previous, timeZone, onCancel, onDirty, onSaved }: FormProps & { sessionId: string; occurrence: OccurrenceView | null; previous: OccurrenceView | null; timeZone: string }) {
  const from = occurrence ?? previous;
  const [startsAt, setStartsAt] = useState(occurrence?.startsAt ?? "");
  const [endsAt, setEndsAt] = useState(occurrence?.endsAt ?? "");
  const [locationText, setLocationText] = useState(from?.locationText ?? "");
  const [leaderName, setLeaderName] = useState(from?.leaderName ?? "");
  const [capacity, setCapacity] = useState(from?.capacity?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { summaryRef, summaryItems, ...fields } = useFieldErrors<TimeKey>("event-session-time", { startsAt: "Starts", endsAt: "Ends", locationText: "Location", leaderName: "Leader name", capacity: "Capacity" });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const typed = capacity.trim();
    // Anything that isn't digits is refused by the shared schema as not a whole number.
    const input = { startsAt, endsAt, locationText, leaderName, capacity: typed === "" ? null : /^\d+$/.test(typed) ? Number(typed) : Number.NaN };
    const parsed = occurrenceInputSchema.safeParse(input);
    const issues = fieldMessages<TimeKey>(parsed.success ? [] : parsed.error.issues);
    if (Number.isNaN(input.capacity)) issues.capacity = "Enter a whole number, or leave it empty.";
    if (!issues.startsAt && !issues.endsAt) {
      const problem = occurrenceTimeProblem(startsAt, endsAt, timeZone);
      if (problem) issues[problem.field] = problem.message;
    }
    if (!fields.report(issues)) return;
    setBusy(true);
    const url = `${base}/${encodeURIComponent(sessionId)}/occurrences`;
    const result = occurrence
      ? await sendJson(`${url}/${encodeURIComponent(occurrence.id)}`, "PATCH", { ...input, updatedAt: occurrence.updatedAt })
      : await sendJson(url, "POST", input);
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved(occurrence ? "The time was updated." : "The time was added.");
  }

  const edit = (key: TimeKey, set: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
    fields.changed(key);
    set(event.target.value);
    onDirty();
  };

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
      <label className={styles.field}>Starts<input {...fields.props("startsAt")} onChange={edit("startsAt", setStartsAt)} required type="datetime-local" value={startsAt} />{fields.message("startsAt")}</label>
      <label className={styles.field}>Ends<input {...fields.props("endsAt")} onChange={edit("endsAt", setEndsAt)} required type="datetime-local" value={endsAt} />{fields.message("endsAt")}</label>
      <p className={styles.muted}>Times are in <span translate="no">{timeZone}</span>.</p>
      <label className={styles.field}>Location (optional)<input {...fields.props("locationText")} autoComplete="off" maxLength={MAX_SESSION_TEXT_LENGTH} onChange={edit("locationText", setLocationText)} value={locationText} />{fields.message("locationText")}</label>
      <label className={styles.field}>Leader or speaker name (optional)<input {...fields.props("leaderName")} autoComplete="off" maxLength={MAX_SESSION_TEXT_LENGTH} onChange={edit("leaderName", setLeaderName)} value={leaderName} />{fields.message("leaderName")}</label>
      <p className={styles.muted}>Naming someone gives them no access.</p>
      <label className={styles.field}>Capacity (optional)<input {...fields.props("capacity")} autoComplete="off" inputMode="numeric" onChange={edit("capacity", setCapacity)} value={capacity} />{fields.message("capacity")}</label>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save time"}</button>
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}
