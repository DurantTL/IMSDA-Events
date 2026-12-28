"use client";

import { useRef, useState } from "react";
import { assignWithReason, rememberFocus } from "@/components/attendee-group-assign";
import { AttendeeExtraLines } from "@/components/attendee-group-type-roster";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { useConfirm } from "@/components/use-confirm";
import { sendJson } from "@/components/use-field-errors";
import { dateTimeInZone } from "@/lib/format-date-time";
import { compareByName } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import { formatPersonName } from "@/lib/person-name";
import { type RosterView, type WaitlistHistoryEntry, type WaitlistView } from "@/modules/attendee-groups/domain";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import styles from "@/components/attendee-groups.module.css";

const HISTORY_PAGE_SIZE = 10;

/** Who is waiting for this group, first in line first (#89). Moving someone in follows the same rules as adding them. */
export function AttendeeGroupWaitlist({ eventId, base, view, onChanged }: { eventId: string; base: string; view: RosterView; onChanged: () => Promise<void> }) {
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState("");
  // Which of a row's two buttons is working, so only that one says "Saving…".
  const [action, setAction] = useState<"move" | "remove">("move");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { confirm, ask, confirmDialog } = useConfirm();
  const { group, type, waitlist, waitCandidates } = view;
  const full = group.memberCount >= group.capacity;
  const blocked = type.capacityHardLimit && full;

  /** A button that was disabled or removed drops focus, so it goes back to it on failure, else to the heading. */
  async function finish(result: { data: unknown } | { error: string }, done: string, restoreFocus: () => void) {
    setMessage("error" in result ? { tone: "error", text: result.error } : { tone: "success", text: savedMessage(done) });
    await onChanged();
    setBusy("");
    if ("error" in result) restoreFocus();
    else requestAnimationFrame(() => heading.current?.focus());
  }

  async function add() {
    const person = waitCandidates.find((row) => row.id === chosen);
    if (!person) { setMessage({ tone: "error", text: notSavedMessage("Choose who should wait first.") }); return; }
    const restoreFocus = rememberFocus();
    setBusy("add");
    const result = await sendJson(`${base}/waitlist`, "POST", { attendeeId: person.id });
    // A failed add keeps who was chosen, to try again.
    if (!("error" in result)) setChosen("");
    await finish(result, `${person.name} was added to the waiting list.`, restoreFocus);
  }

  async function moveIn(entry: WaitlistView) {
    const restoreFocus = rememberFocus();
    const { name, id } = entry.attendee;
    if (entry.currentGroupName && !(await confirm({ title: `Move ${name} into ${group.name}?`, body: `They will leave ${entry.currentGroupName}.`, confirmLabel: "Move them" }))) return;
    setBusy(entry.id);
    setAction("move");
    const url = `/api/events/${encodeURIComponent(eventId)}/attendee-groups/groups/${encodeURIComponent(group.id)}/members`;
    const result = await assignWithReason(url, id, name, ask);
    if (!result) { setBusy(""); restoreFocus(); return; }
    await finish(result, `${name} was moved into ${group.name}.`, restoreFocus);
  }

  async function remove(entry: WaitlistView) {
    const restoreFocus = rememberFocus();
    if (!(await confirm({ title: `Take ${entry.attendee.name} off the waiting list?`, body: "Their place in line is lost. The history is kept.", confirmLabel: "Take off the list", destructive: true }))) return;
    setBusy(entry.id);
    setAction("remove");
    await finish(await sendJson(`${base}/waitlist/${encodeURIComponent(entry.id)}`, "DELETE", {}), `${entry.attendee.name} was taken off the waiting list.`, restoreFocus);
  }

  if (!full && waitlist.length === 0 && !message) return null;
  return (
    <section aria-labelledby="attendee-group-waitlist-heading" className={`panel page-stack ${styles.noPrint}`}>
      {confirmDialog}
      <h2 id="attendee-group-waitlist-heading" ref={heading} tabIndex={-1}>Waiting list</h2>
      <p className={styles.muted}>
        {waitlist.length === 0 ? "Nobody is waiting." : "First in line is first."}
        {blocked && waitlist.length > 0 && " The group is full: move someone out before moving anyone in."}
      </p>
      {full && waitCandidates.length > 0 && (
        <div className={styles.toolbar}>
          <label className={styles.field}>Add to the waiting list
            <select onChange={(event) => setChosen(event.target.value)} value={chosen}>
              <option value="">Choose a person</option>
              {[...waitCandidates].sort(compareByName).map((person) => <option key={person.id} translate="no" value={person.id}>{formatPersonName(person, "sorted")} ({person.confirmationCode})</option>)}
            </select>
          </label>
          <button className="secondary-button" disabled={busy === "add"} onClick={() => void add()} type="button">{busy === "add" ? "Saving…" : "Add to list"}</button>
        </div>
      )}
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      {waitlist.length > 0 && (
        <ol className={`${styles.roster} ${styles.line}`}>
          {waitlist.map((entry) => (
            <li key={entry.id}>
              <span><strong translate="no">{entry.attendee.name}</strong>, <span translate="no">{entry.attendee.confirmationCode}</span></span>
              <span className={styles.extra}>Waiting since {dateTimeInZone(entry.addedAt, CONFERENCE_TIME_ZONE)}{entry.currentGroupName && <>, now in <span translate="no">{entry.currentGroupName}</span></>}.</span>
              <AttendeeExtraLines extra={view.extras.byAttendee[entry.attendee.id]} />
              <div className={styles.actions}>
                <button aria-label={`Move ${entry.attendee.name} into ${group.name}`} className="secondary-button" disabled={blocked || busy === entry.id} onClick={() => void moveIn(entry)} type="button">{busy === entry.id && action === "move" ? "Saving…" : "Move in"}</button>
                <button aria-label={`Take ${entry.attendee.name} off the waiting list`} className="secondary-button" disabled={busy === entry.id} onClick={() => void remove(entry)} type="button">{busy === entry.id && action === "remove" ? "Saving…" : "Take off list"}</button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function AttendeeGroupWaitlistHistory({ entries }: { entries: WaitlistHistoryEntry[] }) {
  const [page, setPage] = useState(1);
  const slice = paginate(entries, page, HISTORY_PAGE_SIZE);
  if (entries.length === 0) return null;
  return (
    <>
      <h3 className={styles.previewHeading}>Waiting list history</h3>
      <ul className={styles.history}>
        {slice.items.map((entry) => (
          <li key={entry.id}>
            <strong translate="no">{entry.name}</strong>
            <span>Put on the list {dateTimeInZone(entry.addedAt, CONFERENCE_TIME_ZONE)} by <span translate="no">{entry.addedBy}</span></span>
            {entry.endedAt && (
              <span>{entry.joined ? "Joined the group" : "Left the list"} {dateTimeInZone(entry.endedAt, CONFERENCE_TIME_ZONE)}
                {entry.endedBy ? <>, changed by <span translate="no">{entry.endedBy}</span></> : ", removed from the registration"}
              </span>
            )}
          </li>
        ))}
      </ul>
      <ListPager label="Waiting list history pages" noun="entries" nounOne="entry" onPage={setPage} slice={slice} />
    </>
  );
}
