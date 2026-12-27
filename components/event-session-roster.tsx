"use client";

import { useEffect, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { ExportLink } from "@/components/export-link";
import { FormMessage, savedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { sendJson } from "@/components/use-field-errors";
import { sortOrderText, sortRows, type SortState } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import { feeText, signedUpText } from "@/modules/event-sessions/domain";
import type { Roster, RosterEntry } from "@/modules/event-sessions/signup-domain";
import styles from "@/components/event-sessions.module.css";

const COLUMNS = ["name", "code", "type", "addedBy"] as const;
type Column = (typeof COLUMNS)[number];
const DEFAULT_SORT: SortState<Column> = { key: "name", dir: "asc" };
const words: Record<Column, string> = { name: "name", code: "confirmation code", type: "attendee type", addedBy: "who added them" };
const accessors: Record<Column, (row: RosterEntry) => string> = {
  name: (row) => row.name,
  code: (row) => row.confirmationCode,
  type: (row) => row.attendeeType,
  addedBy: (row) => row.addedBy,
};
const PAGE_SIZE = 25;

/** One session time's sign-up list (#207). The server checks every rule again on each add. */
export function EventSessionRoster({ eventId, eventName, initial }: { eventId: string; eventName: string; initial: Roster }) {
  const base = `/api/events/${encodeURIComponent(eventId)}/sessions/signups/${encodeURIComponent(initial.occurrenceId)}`;
  const [roster, setRoster] = useState(initial);
  const [attendeeId, setAttendeeId] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [page, setPage] = useState(1);
  const sort = useAddressSort(COLUMNS, DEFAULT_SORT, () => setPage(1), "person");
  const { confirm, confirmDialog } = useConfirm();
  // The button used is disabled afterwards, or gone with its row, so focus goes to the result.
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (done > 0) document.getElementById("session-roster-result")?.focus();
  }, [done]);
  const rows = sortRows(roster.entries, sort.key, sort.dir, accessors);
  const slice = paginate(rows, page, PAGE_SIZE);
  const count = signedUpText(roster.entries.length, roster.capacity);
  const overFull = roster.capacity !== null && roster.entries.length > roster.capacity;

  async function send(key: string, method: "POST" | "DELETE", body: unknown, done: string) {
    setBusy(key);
    setMessage(null);
    const result = await sendJson(base, method, body);
    if ("error" in result) {
      setMessage({ tone: "error", text: result.error });
      // The list may be what went out of date.
      const response = await fetch(base, { cache: "no-store" }).catch(() => null);
      if (response?.ok) setRoster(await response.json() as Roster);
    } else {
      setRoster(result.data as Roster);
      setAttendeeId("");
      setMessage({ tone: "success", text: savedMessage(done) });
    }
    setBusy("");
    setDone((count) => count + 1);
  }

  async function remove(entry: RosterEntry) {
    if (!(await confirm({ title: `Remove ${entry.name}?`, body: "Their place in this session time is given up.", confirmLabel: "Remove", cancelLabel: "Keep them", destructive: true }))) return;
    await send(entry.signupId, "DELETE", { signupId: entry.signupId }, `${entry.name} was removed.`);
  }

  return (
    <div className={styles.stack}>
      {confirmDialog}
      <div className={styles.printOnly} data-testid="session-roster-print">
        <p><span translate="no">{eventName}</span></p>
        <p><strong translate="no">{roster.title}</strong>, {roster.when}{roster.cancelled && " (Cancelled)"}. Signed up: {count}. Fee: {feeText(roster.feeCents)}.</p>
        <ul>
          {roster.entries.map((entry) => (
            <li key={entry.signupId}><span translate="no">{entry.name}</span> (<span translate="no">{entry.confirmationCode}</span>){entry.feeCents > 0 && `, fee ${feeText(entry.feeCents)}`}{entry.notes.length > 0 && `: ${entry.notes.join("; ")}`}</li>
          ))}
        </ul>
      </div>

      <section aria-labelledby="session-roster-heading" className={`panel page-stack ${styles.noPrint}`}>
        <h2 className={styles.wrap} id="session-roster-heading" translate="no">{roster.title}</h2>
        <p className={styles.muted}>
          {roster.when}
          {roster.location && <>. Location: <span translate="no">{roster.location}</span></>}
          {roster.leader && <>. Leader: <span translate="no">{roster.leader}</span></>}
          . Signed up: {count}. Fee: {feeText(roster.feeCents)}.
        </p>
        {roster.feeCents > 0 && <p className={styles.muted}>Adding someone charges the fee to their registration. Removing them takes off the fee they signed up at; nothing is refunded automatically.</p>}
        {roster.cancelled && <p className={styles.muted}>This time is cancelled, so nobody can be added.</p>}
        {overFull && <p className={styles.muted}>More people are signed up than the capacity. Remove someone or raise the capacity.</p>}
        {roster.entries.length > 0 && (
          <div className={styles.toolbar}>
            <button className="secondary-button" onClick={() => window.print()} type="button">Print list</button>
            <ExportLink className="secondary-button" href={`${base}/export`}>Download CSV</ExportLink>
          </div>
        )}
        {!roster.cancelled && (roster.eligible.length > 0 ? (
          <form className={styles.toolbar} onSubmit={(event) => { event.preventDefault(); if (attendeeId) void send("add", "POST", { attendeeId }, "They were signed up."); }}>
            <label className={styles.picker}>
              Add someone
              <select onChange={(event) => { setMessage(null); setAttendeeId(event.target.value); }} value={roster.eligible.some((row) => row.attendeeId === attendeeId) ? attendeeId : ""}>
                <option value="">Choose a person</option>
                {roster.eligible.map((row) => <option key={row.attendeeId} translate="no" value={row.attendeeId}>{row.name} ({row.confirmationCode})</option>)}
              </select>
            </label>
            <div className={styles.actions}>
              <button className="primary-button" disabled={busy !== "" || !attendeeId} type="submit">{busy === "add" ? "Saving…" : "Add"}</button>
            </div>
          </form>
        ) : (
          <p className={styles.muted}>Nobody can be added: the time is full, or no registered person is eligible and free then.</p>
        ))}
        <div id="session-roster-result" tabIndex={-1}>
          <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
        </div>
        {roster.entries.length === 0 ? (
          <EmptyState announce={false} className="empty-state" title="Nobody is signed up yet">Add someone above, or open sign-up on the schedule page.</EmptyState>
        ) : (
          <div className="report-table-wrap">
            <SortOrderNote>{sortOrderText(words[sort.key ?? "name"], sort.dir, "text")}</SortOrderNote>
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">People signed up</caption>
              <thead role="rowgroup">
                <tr role="row">
                  <SortableHeader active={sort.key === "name"} direction={sort.dir} label="Name" onSort={() => sort.toggle("name")} />
                  <SortableHeader active={sort.key === "code"} direction={sort.dir} label="Confirmation" onSort={() => sort.toggle("code")} />
                  <SortableHeader active={sort.key === "type"} direction={sort.dir} label="Attendee type" onSort={() => sort.toggle("type")} />
                  <SortableHeader active={sort.key === "addedBy"} direction={sort.dir} label="Added by" onSort={() => sort.toggle("addedBy")} />
                  <th role="columnheader" scope="col">Fee</th>
                  <th role="columnheader" scope="col">Needs a look</th>
                  <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {slice.items.map((entry) => (
                  <tr key={entry.signupId} role="row">
                    <th className={styles.wrap} role="rowheader" scope="row" translate="no">{entry.name}</th>
                    <td {...cardCell("Confirmation")} translate="no">{entry.confirmationCode}</td>
                    <td {...cardCell("Attendee type")} translate="no">{entry.attendeeType || "Not set"}</td>
                    <td {...cardCell("Added by")}>{entry.addedBy}</td>
                    <td {...cardCell("Fee")}>{feeText(entry.feeCents)}</td>
                    <td {...cardCell("Needs a look")}>{entry.notes.length > 0 ? <span className="status-chip coral">{entry.notes.join("; ")}</span> : "No"}</td>
                    <td {...cardCell(null)}>
                      <div className={`${styles.actions} ${styles.rowActions}`}>
                        <button aria-label={`Remove ${entry.name}`} className="secondary-button" disabled={busy !== ""} onClick={() => void remove(entry)} type="button">{busy === entry.signupId ? "Saving…" : "Remove"}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ListPager label="Sign-up pages" noun="people" nounOne="person" onPage={setPage} slice={slice} />
      </section>
    </div>
  );
}
