"use client";

import { Download, Printer, Tags } from "lucide-react";
import { useState } from "react";
import { AttendeeGroupWaitlist, AttendeeGroupWaitlistHistory } from "@/components/attendee-group-waitlist";
import { assignWithReason, rememberFocus } from "@/components/attendee-group-assign";
import { AttendeeGroupPreferences, AttendeeGroupProblems } from "@/components/attendee-group-rules";
import { AttendeeExtraLines, AttendeeRosterLine } from "@/components/attendee-group-type-roster";
import { EmailGroupButton } from "@/components/email-group-button";
import { ExportLink } from "@/components/export-link";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { NavigationLink as Link } from "@/components/navigation-link";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { sendJson } from "@/components/use-field-errors";
import { dateTimeInZone } from "@/lib/format-date-time";
import { sortOrderText, sortRows, type SortState } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import { ruleKindText, spacesText, type RosterMember, type RosterView } from "@/modules/attendee-groups/domain";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import styles from "@/components/attendee-groups.module.css";

const COLUMNS = ["name", "code"] as const;
type Column = (typeof COLUMNS)[number];
const DEFAULT_SORT: SortState<Column> = { key: "name", dir: "asc" };
const accessors: Record<Column, (member: RosterMember) => string> = {
  name: (member) => [member.attendee.lastName, member.attendee.firstName].join(" "),
  code: (member) => member.attendee.confirmationCode,
};
const sortWords: Record<Column, string> = { name: "last name", code: "registration code" };
const PAGE_SIZE = 25;
const HISTORY_PAGE_SIZE = 10;

/** One group's members and history (#89). Printing prints every member, whatever page is showing. */
export function AttendeeGroupRoster({ eventId, eventName, initial, canEmail, canPrintLabels }: { eventId: string; eventName: string; initial: RosterView; canEmail: boolean; canPrintLabels: boolean }) {
  const base = `/api/events/${encodeURIComponent(eventId)}/attendee-groups/groups/${encodeURIComponent(initial.group.id)}`;
  const [view, setView] = useState(initial);
  const [page, setPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [busy, setBusy] = useState("");
  // Which of a row's two buttons is working, so only that one says "Saving…".
  const [action, setAction] = useState<"move" | "remove">("move");
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const sort = useAddressSort(COLUMNS, DEFAULT_SORT, () => setPage(1));
  const { confirm, ask, confirmDialog } = useConfirm();
  const { group, type, members, otherGroups } = view;
  const rows = sortRows(members, sort.key, sort.dir, accessors);
  const slice = paginate(rows, page, PAGE_SIZE);
  const history = paginate(view.history, historyPage, HISTORY_PAGE_SIZE);

  async function reload() {
    try {
      const response = await fetch(base, { cache: "no-store" });
      if (response.ok) { setView(await response.json() as RosterView); return; }
    } catch { /* said below */ }
    setMessage({ tone: "error", text: "The list could not be refreshed. Reload the page." });
  }

  async function finish(member: RosterMember, result: { data: unknown } | { error: string }, done: string) {
    setMessage("error" in result ? { tone: "error", text: result.error } : { tone: "success", text: savedMessage(done) });
    await reload();
    setBusy("");
  }

  async function move(member: RosterMember) {
    const target = otherGroups.find((row) => row.id === moveTo[member.membershipId]);
    if (!target) { setMessage({ tone: "error", text: notSavedMessage(`Choose where to move ${member.attendee.name} first.`) }); return; }
    const restoreFocus = rememberFocus();
    setBusy(member.membershipId);
    setAction("move");
    const url = `/api/events/${encodeURIComponent(eventId)}/attendee-groups/groups/${encodeURIComponent(target.id)}/members`;
    const result = await assignWithReason(url, member.attendee.id, member.attendee.name, ask);
    if (!result) { setBusy(""); restoreFocus(); return; }
    await finish(member, result, `${member.attendee.name} was moved to ${target.name}.`);
    if ("error" in result) restoreFocus();
  }

  async function remove(member: RosterMember) {
    if (!(await confirm({ title: `Remove ${member.attendee.name} from ${group.name}?`, body: "They become unassigned. The history is kept.", confirmLabel: "Remove from group", destructive: true }))) return;
    setBusy(member.membershipId);
    setAction("remove");
    await finish(member, await sendJson(`${base}/members/${encodeURIComponent(member.membershipId)}`, "DELETE", {}), `${member.attendee.name} was removed.`);
  }

  const details = (
    <p className={styles.muted}>
      <span translate="no">{type.name}</span>. Members: {spacesText(group)}.
      {group.locationText && <> Location: <span translate="no">{group.locationText}</span>.</>}
      {group.leaderName && <> Leader: <span translate="no">{group.leaderName}</span>.</>}
    </p>
  );

  return (
    <div className={styles.stack}>
      {confirmDialog}
      <div className={styles.printOnly} data-testid="attendee-group-print">
        <p><span translate="no">{eventName}</span></p>
        {details}
        <ol>
          {sortRows(members, "name", "asc", accessors).map((member) => (
            <AttendeeRosterLine attendee={member.attendee} extra={view.extras.byAttendee[member.attendee.id]} key={member.membershipId} />
          ))}
        </ol>
      </div>
      <section aria-labelledby="attendee-group-members-heading" className={`panel page-stack ${styles.noPrint}`}>
        <h2 id="attendee-group-members-heading">Members</h2>
        {details}
        <div className={styles.toolbar}>
          <button className="secondary-button" onClick={() => window.print()} type="button"><Printer aria-hidden="true" size={15} /> Print list</button>
          <ExportLink className="secondary-button" href={`${base}/export`}><Download aria-hidden="true" size={15} /> Download CSV</ExportLink>
          {canPrintLabels && <Link className="secondary-button" href={`/check-in/badges?event=${encodeURIComponent(eventId)}&group=${encodeURIComponent(group.id)}`}><Tags aria-hidden="true" size={15} /> Name labels</Link>}
          {canEmail && rows.length > 0 && <EmailGroupButton attendeeGroupId={group.id} eventId={eventId} />}
        </div>
        <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
        {rows.length === 0 ? (
          <p className={styles.muted}>Nobody is in this group yet. Go back to Attendee groups and add people from the list of those not in a group.</p>
        ) : (
          <div className="report-table-wrap">
            <SortOrderNote>{sortOrderText(sortWords[sort.key ?? "name"], sort.dir)}</SortOrderNote>
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">Group members</caption>
              <thead role="rowgroup">
                <tr role="row">
                  <SortableHeader active={sort.key === "name"} direction={sort.dir} label="Name" onSort={() => sort.toggle("name")} />
                  <SortableHeader active={sort.key === "code"} direction={sort.dir} label="Registration" onSort={() => sort.toggle("code")} />
                  <th role="columnheader" scope="col">Move or remove</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {slice.items.map((member) => (
                  <tr key={member.membershipId} role="row">
                    <th role="rowheader" scope="row"><span translate="no">{member.attendee.name}</span><AttendeeExtraLines extra={view.extras.byAttendee[member.attendee.id]} /></th>
                    <td {...cardCell("Registration")} translate="no">{member.attendee.confirmationCode}</td>
                    <td {...cardCell(null)}>
                      <div className={styles.pick}>
                        {otherGroups.length > 0 && (
                          <>
                            <select aria-label={`Move ${member.attendee.name} to`} onChange={(event) => setMoveTo((current) => ({ ...current, [member.membershipId]: event.target.value }))} value={moveTo[member.membershipId] ?? ""}>
                              <option value="">Move to…</option>
                              {otherGroups.map((row) => <option disabled={type.capacityHardLimit && row.memberCount >= row.capacity} key={row.id} value={row.id}>{row.name}: {spacesText(row)}</option>)}
                            </select>
                            <button aria-label={`Move ${member.attendee.name}`} className="secondary-button" disabled={busy === member.membershipId} onClick={() => void move(member)} type="button">{busy === member.membershipId && action === "move" ? "Saving…" : "Move"}</button>
                          </>
                        )}
                        <button aria-label={`Remove ${member.attendee.name} from this group`} className="secondary-button" disabled={busy === member.membershipId} onClick={() => void remove(member)} type="button">{busy === member.membershipId && action === "remove" ? "Saving…" : "Remove"}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ListPager label="Member pages" noun="members" nounOne="member" onPage={setPage} slice={slice} />
      </section>
      <AttendeeGroupWaitlist base={base} eventId={eventId} onChanged={reload} view={view} />
      <AttendeeGroupPreferences preferences={view.preferences} />
      <AttendeeGroupProblems violations={view.violations} />
      <section aria-labelledby="attendee-group-history-heading" className={`panel page-stack ${styles.noPrint}`}>
        <h2 id="attendee-group-history-heading">History</h2>
        {view.history.length === 0 && view.waitlistHistory.length === 0 ? (
          <p className={styles.muted}>Nothing yet. Each time someone is added, moved or removed it is listed here.</p>
        ) : (
          <ul className={styles.history}>
            {history.items.map((entry) => (
              <li key={entry.id}>
                <strong translate="no">{entry.name}</strong>
                <span>Added {dateTimeInZone(entry.startedAt, CONFERENCE_TIME_ZONE)} by <span translate="no">{entry.startedBy}</span></span>
                {entry.endedAt && (entry.endedBy
                  ? <span>Left {dateTimeInZone(entry.endedAt, CONFERENCE_TIME_ZONE)}, changed by <span translate="no">{entry.endedBy}</span></span>
                  : <span>Left {dateTimeInZone(entry.endedAt, CONFERENCE_TIME_ZONE)}, removed from the registration</span>)}
                {entry.overrode.length > 0 && <span>Added against a {entry.overrode.map((kind) => ruleKindText(kind).toLowerCase()).join(" and ")} rule. Reason: <span translate="no">{entry.overrideReason}</span></span>}
                {!entry.endedAt && !entry.counted && <span>Not counted now: the attendee changed or the registration is not active.</span>}
              </li>
            ))}
          </ul>
        )}
        <ListPager label="History pages" noun="entries" nounOne="entry" onPage={setHistoryPage} slice={history} />
        <AttendeeGroupWaitlistHistory entries={view.waitlistHistory} />
      </section>
    </div>
  );
}
