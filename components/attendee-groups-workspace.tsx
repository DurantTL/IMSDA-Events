"use client";

import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { assignWithReason, rememberFocus, sendWithReason } from "@/components/attendee-group-assign";
import { AttendeeGroupFill } from "@/components/attendee-group-fill";
import { AttendeeGroupPreferences, AttendeeGroupProblems, AttendeeGroupRules } from "@/components/attendee-group-rules";
import { EditorDialog } from "@/components/editor-dialog";
import { EmptyState } from "@/components/empty-state";
import { FormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { NavigationLink as Link } from "@/components/navigation-link";
import { useAddressParam, useClientSearch } from "@/components/search-as-you-type";
import { SearchClearButton } from "@/components/search-clear-button";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { fieldMessages, sendJson, useFieldErrors } from "@/components/use-field-errors";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { sortOrderText, sortRows, type SortState } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import {
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_TEXT_LENGTH,
  groupInputSchema,
  groupTypeInputSchema,
  spacesText,
  unassignedAttendees,
  type AttendeeView,
  type AttendeeTypeChoice,
  type GroupTypeView,
  type GroupView,
  type GroupsState,
} from "@/modules/attendee-groups/domain";
import styles from "@/components/attendee-groups.module.css";

/** Where on the page a result is said: by the section whose button caused it, so nothing above it moves (rules B9 and B17). */
type Section = "types" | "groups" | "clubs" | "people";
type Dialog = { kind: "type"; type: GroupTypeView | null } | { kind: "group"; group: GroupView | null; type: GroupTypeView } | null;

const GROUP_COLUMNS = ["name", "location", "leader", "members"] as const;
type GroupColumn = (typeof GROUP_COLUMNS)[number];
const GROUP_SORT: SortState<GroupColumn> = { key: "name", dir: "asc" };
const groupAccessors: Record<GroupColumn, (group: GroupView) => string | number> = {
  name: (group) => group.name,
  location: (group) => group.locationText,
  leader: (group) => group.leaderName,
  members: (group) => group.memberCount,
};
const groupWords: Record<GroupColumn, string> = { name: "group name", location: "location", leader: "leader", members: "number of members" };

const PEOPLE_COLUMNS = ["name", "code", "attendeeType"] as const;
type PeopleColumn = (typeof PEOPLE_COLUMNS)[number];
const PEOPLE_SORT: SortState<PeopleColumn> = { key: "name", dir: "asc" };
const peopleAccessors: Record<PeopleColumn, (attendee: AttendeeView) => string> = {
  name: (attendee) => [attendee.lastName, attendee.firstName].join(" "),
  code: (attendee) => attendee.confirmationCode,
  attendeeType: (attendee) => attendee.attendeeType,
};
const peopleWords: Record<PeopleColumn, string> = { name: "last name", code: "registration code", attendeeType: "attendee type" };
const PAGE_SIZE = 25;

/** Group types, groups and unassigned attendees (#89). The server checks permission, the module switch and capacity on every call. */
export function AttendeeGroupsWorkspace({ eventId, initial, initialType, initialQuery, canConfigure }: { eventId: string; initial: GroupsState; initialType: string; initialQuery: string; canConfigure: boolean }) {
  const base = `/api/events/${encodeURIComponent(eventId)}/attendee-groups`;
  const [state, setState] = useState(initial);
  const [typeParam, setTypeParam] = useAddressParam("type", initialType);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ at: Section; tone: "success" | "error"; text: string } | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [clubChoice, setClubChoice] = useState({ clubId: "", groupId: "" });
  const [groupPage, setGroupPage] = useState(1);
  const [page, setPage] = useState(1);
  const search = useClientSearch(initialQuery, undefined, "q");
  const groupSort = useAddressSort(GROUP_COLUMNS, GROUP_SORT, () => setGroupPage(1), "group");
  const peopleSort = useAddressSort(PEOPLE_COLUMNS, PEOPLE_SORT, () => setPage(1));
  const { confirm, ask, confirmDialog } = useConfirm();
  useUnsavedChangesGuard(dirty);

  const type = state.types.find((row) => row.id === typeParam) ?? state.types[0] ?? null;
  const groups = useMemo(() => sortRows(state.groups.filter((group) => group.groupTypeId === type?.id), groupSort.key, groupSort.dir, groupAccessors), [state.groups, type?.id, groupSort.key, groupSort.dir]);
  const unassigned = useMemo(() => (type ? unassignedAttendees(state, type.id) : []), [state, type]);
  const words = search.term.trim().toLocaleLowerCase("en-US").split(/\s+/).filter(Boolean);
  const found = sortRows(
    unassigned.filter((attendee) => {
      const haystack = [attendee.name, attendee.confirmationCode, attendee.attendeeType].join(" ").toLocaleLowerCase("en-US");
      return words.every((word) => haystack.includes(word));
    }),
    peopleSort.key, peopleSort.dir, peopleAccessors,
  );
  const groupSlice = paginate(groups, groupPage, PAGE_SIZE);
  const slice = paginate(found, page, PAGE_SIZE);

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
      if (response.ok) { setState(await response.json() as GroupsState); return; }
    } catch { /* said below */ }
    setMessage({ at, tone: "error", text: "The list could not be refreshed. Reload the page." });
  }

  async function saved(text: string, selectType?: string) {
    const at: Section = dialog?.kind === "group" ? "groups" : "types";
    setDirty(false);
    setDialog(null);
    setMessage({ at, tone: "success", text: savedMessage(text) });
    await reload(at);
    if (selectType) setTypeParam(selectType);
  }

  async function assign(attendee: AttendeeView) {
    const group = groups.find((row) => row.id === choice[attendee.id]);
    if (!group) { setMessage({ at: "people", tone: "error", text: notSavedMessage(`Choose a group for ${attendee.name} first.`) }); return; }
    const restoreFocus = rememberFocus();
    setBusy(attendee.id);
    setMessage(null);
    const result = await assignWithReason(`${base}/groups/${encodeURIComponent(group.id)}/members`, attendee.id, attendee.name, ask);
    if (!result) { setBusy(""); restoreFocus(); return; }
    setMessage("error" in result ? { at: "people", tone: "error", text: result.error } : { at: "people", tone: "success", text: savedMessage(`${attendee.name} was added to ${group.name}.`) });
    await reload("people");
    setBusy("");
    if ("error" in result) restoreFocus();
  }

  async function assignRegistration(attendee: AttendeeView) {
    const group = groups.find((row) => row.id === choice[attendee.id]);
    if (!group) { setMessage({ at: "people", tone: "error", text: notSavedMessage(`Choose a group for ${attendee.name} first.`) }); return; }
    const household = state.attendees.filter((row) => row.registrationId === attendee.registrationId);
    const moving = household.filter((row) => state.memberships.some((membership) => membership.groupTypeId === group.groupTypeId && membership.personId === row.personId && membership.groupId !== group.id));
    const restoreFocus = rememberFocus();
    if (moving.length > 0 && !(await confirm({ title: `Move the whole registration to ${group.name}?`, body: `${moving.map((row) => row.name).join(", ")} will leave another group.`, confirmLabel: "Move them" }))) return;
    setBusy(`registration:${attendee.id}`);
    setMessage(null);
    const result = await sendWithReason(`${base}/groups/${encodeURIComponent(group.id)}/registrations`, { registrationId: attendee.registrationId, expectedMoveIds: moving.map((row) => row.id) }, `Add registration ${attendee.confirmationCode} anyway?`, ask);
    if (!result) { setBusy(""); restoreFocus(); return; }
    setMessage("error" in result ? { at: "people", tone: "error", text: result.error } : { at: "people", tone: "success", text: savedMessage(`Registration ${attendee.confirmationCode} was added to ${group.name}.`) });
    await reload("people");
    setBusy("");
    if ("error" in result) restoreFocus();
  }

  async function assignClub(event: React.FormEvent) {
    event.preventDefault();
    const club = state.clubs.find((row) => row.id === clubChoice.clubId);
    const group = groups.find((row) => row.id === clubChoice.groupId);
    if (!club || !group) { setMessage({ at: "clubs", tone: "error", text: notSavedMessage("Choose a club and a group first.") }); return; }
    const registrations = new Set(club.registrationIds);
    const members = state.attendees.filter((row) => registrations.has(row.registrationId));
    const moving = members.filter((row) => state.memberships.some((membership) => membership.groupTypeId === group.groupTypeId && membership.personId === row.personId && membership.groupId !== group.id));
    const restoreFocus = rememberFocus();
    if (moving.length > 0 && !(await confirm({ title: `Move the whole club to ${group.name}?`, body: `${moving.map((row) => row.name).join(", ")} will leave another group.`, confirmLabel: "Move them" }))) return;
    setBusy("club");
    setMessage(null);
    const result = await sendWithReason(`${base}/groups/${encodeURIComponent(group.id)}/clubs`, { organizationId: club.id, expectedMoveIds: moving.map((row) => row.id) }, `Add ${club.name} anyway?`, ask);
    if (!result) { setBusy(""); restoreFocus(); return; }
    if ("error" in result) {
      setMessage({ at: "clubs", tone: "error", text: result.error });
    } else {
      const { added } = result.data as { added: number };
      setMessage({ at: "clubs", tone: "success", text: savedMessage(added === 0 ? `Everyone in ${club.name} is already in ${group.name}.` : `${added} ${added === 1 ? "person" : "people"} from ${club.name} ${added === 1 ? "was" : "were"} added to ${group.name}.`) });
    }
    await reload("clubs");
    setBusy("");
    restoreFocus();
  }

  async function remove(kind: "type" | "group", id: string, name: string, members: number) {
    const where = kind === "type" ? "its groups" : "it";
    const who = members === 0 ? `Nobody is in ${where} now.` : members === 1 ? `1 person in ${where} becomes unassigned.` : `${members} people in ${where} become unassigned.`;
    const body = `${kind === "type" ? "Its groups are deleted too. " : ""}${who} The history of who was in ${kind === "type" ? "them" : "it"} is kept in the records.`;
    if (!(await confirm({ title: `Delete ${name}?`, body, confirmLabel: kind === "type" ? "Delete group type" : "Delete group", destructive: true }))) return;
    setBusy(id);
    const result = await sendJson(`${base}/${kind === "type" ? "types" : "groups"}/${encodeURIComponent(id)}`, "DELETE", {});
    const at: Section = kind === "type" ? "types" : "groups";
    setMessage("error" in result ? { at, tone: "error", text: result.error } : { at, tone: "success", text: savedMessage(`${name} was deleted.`) });
    await reload(at);
    setBusy("");
  }

  return (
    <div className={styles.stack}>
      {confirmDialog}
      <section aria-labelledby="attendee-group-types-heading" className="panel page-stack">
        <h2 id="attendee-group-types-heading">Group types</h2>
        {!type ? (
          <EmptyState announce={false} className="empty-state" title="No group types yet">A group type is a kind of group, such as Team, Bus or Crew. Add one, then add its groups.</EmptyState>
        ) : null}
        <div className={styles.toolbar}>
          {type && (
            <label className={styles.field}>Group type
              <select onChange={(event) => { setTypeParam(event.target.value); setGroupPage(1); setPage(1); setMessage(null); }} translate="no" value={type.id}>
                {state.types.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </select>
            </label>
          )}
          <button className={type ? "secondary-button" : "primary-button"} onClick={() => open({ kind: "type", type: null })} type="button">Add group type</button>
          {type && <button className="secondary-button" onClick={() => open({ kind: "type", type })} type="button">Edit group type</button>}
          {type && <button className="secondary-button" disabled={busy === type.id} onClick={() => void remove("type", type.id, type.name, state.memberships.filter((row) => row.groupTypeId === type.id).length)} type="button">Delete group type</button>}
        </div>
        {messageFor("types")}
      </section>

      {type && (
        <section aria-labelledby="attendee-groups-heading" className="panel page-stack">
          <h2 id="attendee-groups-heading">Groups: <span translate="no">{type.name}</span></h2>
          <div className={styles.toolbar}>
            <button className="primary-button" onClick={() => open({ kind: "group", group: null, type })} type="button">Add group</button>
            <Link className="secondary-button" href={`/more/attendee-groups/types/${encodeURIComponent(type.id)}?event=${encodeURIComponent(eventId)}`}>Lists for all groups</Link>
          </div>
          {messageFor("groups")}
          {groups.length === 0 ? (
            <p className={styles.muted}>No groups of this type yet. Choose Add group to make the first one.</p>
          ) : (
            <div className="report-table-wrap">
              <SortOrderNote>{sortOrderText(groupWords[groupSort.key ?? "name"], groupSort.dir, groupSort.key === "members" ? "number" : "text")}</SortOrderNote>
              <table className="report-table table-cards" role="table">
                <caption className="sr-only">Groups</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    <SortableHeader active={groupSort.key === "name"} direction={groupSort.dir} label="Group" onSort={() => groupSort.toggle("name")} />
                    <SortableHeader active={groupSort.key === "location"} direction={groupSort.dir} label="Location" onSort={() => groupSort.toggle("location")} />
                    <SortableHeader active={groupSort.key === "leader"} direction={groupSort.dir} label="Leader" onSort={() => groupSort.toggle("leader")} />
                    <SortableHeader active={groupSort.key === "members"} direction={groupSort.dir} label="Members" onSort={() => groupSort.toggle("members")} />
                    <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {groupSlice.items.map((group) => (
                    <tr key={group.id} role="row">
                      <th role="rowheader" scope="row" translate="no">{group.name}</th>
                      <td {...cardCell("Location")} translate="no">{group.locationText}</td>
                      <td {...cardCell("Leader")} translate="no">{group.leaderName}</td>
                      <td {...cardCell("Members")}>{spacesText(group)}</td>
                      <td {...cardCell(null)}>
                        <div className={`${styles.actions} ${styles.rowActions}`}>
                          <Link aria-label={`Open the list for ${group.name}`} className="secondary-button" href={`/more/attendee-groups/${encodeURIComponent(group.id)}?event=${encodeURIComponent(eventId)}`}>Open list</Link>
                          <button aria-label={`Edit ${group.name}`} className="secondary-button" onClick={() => open({ kind: "group", group, type })} type="button">Edit</button>
                          <button aria-label={`Delete ${group.name}`} className="secondary-button" disabled={busy === group.id} onClick={() => void remove("group", group.id, group.name, group.memberCount)} type="button">Delete</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ListPager label="Group pages" noun="groups" nounOne="group" onPage={setGroupPage} slice={groupSlice} />
        </section>
      )}

      {type && state.clubs.length > 0 && groups.length > 0 && (
        <section aria-labelledby="attendee-group-club-heading" className="panel page-stack">
          <h2 id="attendee-group-club-heading">Add a whole club</h2>
          <p className={styles.muted}>Everyone the club registered, on all its teams, goes into one group. If the group has a hard limit and they don&rsquo;t all fit, nobody is added.</p>
          <form className={styles.toolbar} onSubmit={(event) => void assignClub(event)}>
            <label className={styles.field}>Club
              <select onChange={(event) => { setClubChoice((current) => ({ ...current, clubId: event.target.value })); setMessage(null); }} value={clubChoice.clubId}>
                <option value="">Choose a club</option>
                {state.clubs.map((club) => {
                  const count = state.attendees.filter((row) => club.registrationIds.includes(row.registrationId)).length;
                  return <option key={club.id} translate="no" value={club.id}>{club.name}: {count} {count === 1 ? "person" : "people"}</option>;
                })}
              </select>
            </label>
            <label className={styles.field}>Group
              <select onChange={(event) => { setClubChoice((current) => ({ ...current, groupId: event.target.value })); setMessage(null); }} value={groups.some((group) => group.id === clubChoice.groupId) ? clubChoice.groupId : ""}>
                <option value="">Choose a group</option>
                {groups.map((group) => <option key={group.id} translate="no" value={group.id}>{group.name}: {spacesText(group)}</option>)}
              </select>
            </label>
            <button className="secondary-button" disabled={busy === "club"} type="submit">{busy === "club" ? "Saving…" : "Add club"}</button>
          </form>
          {messageFor("clubs")}
        </section>
      )}

      {type && (
        <section aria-labelledby="attendee-unassigned-heading" className="panel page-stack">
          <h2 id="attendee-unassigned-heading">Not in a group: <span translate="no">{type.name}</span></h2>
          {messageFor("people")}
          {unassigned.length === 0 ? (
            <p className={styles.muted}>{state.attendees.length === 0 ? "No attendees yet. People appear here once their registration is submitted or confirmed." : "Everyone has a group of this type."}</p>
          ) : (
            <>
              <div className={styles.toolbar}>
                <label className="search-field">
                  <Search aria-hidden="true" size={18} />
                  <span className="sr-only">Find an attendee who is not in a group</span>
                  <input {...search.inputProps} autoComplete="off" onChange={(event) => { search.inputProps.onChange(event); setPage(1); }} placeholder="Find by name or code" type="search" />
                  <SearchClearButton onClear={() => { search.setValue(""); setPage(1); }} visible={search.value !== ""} />
                </label>
                {search.value !== "" && <button className="secondary-button" onClick={() => { search.setValue(""); setPage(1); }} type="button">Clear filters</button>}
              </div>
              <p className="sr-only" role="status">{found.length} {found.length === 1 ? "person" : "people"} listed.</p>
              {groups.length === 0 && <p className={styles.muted}>Add a group above before you can put people in one.</p>}
              {found.length === 0 ? (
                <p className={styles.muted}>Nobody not in a group matches that search. Choose Clear filters to see everyone.</p>
              ) : (
                <div className="report-table-wrap">
                  <SortOrderNote>{sortOrderText(peopleWords[peopleSort.key ?? "name"], peopleSort.dir)}</SortOrderNote>
                  <table className="report-table table-cards" role="table">
                    <caption className="sr-only">Attendees not in a group</caption>
                    <thead role="rowgroup">
                      <tr role="row">
                        <SortableHeader active={peopleSort.key === "name"} direction={peopleSort.dir} label="Name" onSort={() => peopleSort.toggle("name")} />
                        <SortableHeader active={peopleSort.key === "code"} direction={peopleSort.dir} label="Registration" onSort={() => peopleSort.toggle("code")} />
                        <SortableHeader active={peopleSort.key === "attendeeType"} direction={peopleSort.dir} label="Type" onSort={() => peopleSort.toggle("attendeeType")} />
                        <th role="columnheader" scope="col">Add to a group</th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup">
                      {slice.items.map((attendee) => (
                        <tr key={attendee.id} role="row">
                          <th role="rowheader" scope="row" translate="no">{attendee.name}</th>
                          <td {...cardCell("Registration")} translate="no">{attendee.confirmationCode}</td>
                          <td {...cardCell("Type")}>{attendee.attendeeType}</td>
                          <td {...cardCell(null)}>
                            <div className={styles.pick}>
                              {state.ineligible[type.id]?.[attendee.id] ? <span className={styles.muted}>Not eligible. {state.ineligible[type.id]![attendee.id]}</span> : (
                              <>
                              <select aria-label={`Group for ${attendee.name}`} disabled={groups.length === 0} onChange={(event) => setChoice((current) => ({ ...current, [attendee.id]: event.target.value }))} value={choice[attendee.id] ?? ""}>
                                <option value="">Choose a group</option>
                                {groups.map((group) => <option disabled={type.capacityHardLimit && group.memberCount >= group.capacity} key={group.id} value={group.id}>{group.name}: {spacesText(group)}</option>)}
                              </select>
                              <button aria-label={`Add ${attendee.name} to the chosen group`} className="secondary-button" disabled={busy === attendee.id || busy === `registration:${attendee.id}` || groups.length === 0} onClick={() => void assign(attendee)} type="button">{busy === attendee.id ? "Saving…" : "Add"}</button>
                              {state.attendees.some((row) => row.id !== attendee.id && row.registrationId === attendee.registrationId) && (
                                <button aria-label={`Add whole registration of ${attendee.name} to the chosen group`} className="secondary-button" disabled={busy === attendee.id || busy === `registration:${attendee.id}` || groups.length === 0} onClick={() => void assignRegistration(attendee)} type="button">{busy === `registration:${attendee.id}` ? "Saving…" : "Add whole registration"}</button>
                              )}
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
              <ListPager label="Attendee pages" noun="people" nounOne="person" onPage={setPage} slice={slice} />
            </>
          )}
        </section>
      )}

      {type && <AttendeeGroupFill base={base} hasGroups={groups.length > 0} key={`fill-${type.id}`} onApplied={() => reload("people")} type={type} />}

      {type && <AttendeeGroupRules attendees={state.attendees} base={base} canConfigure={canConfigure} key={`rules-${type.id}`} onChanged={() => reload("types")} rules={state.rules} type={type} types={state.types} />}

      {/* Last, so a problem appearing after a change never moves the button that caused it (rule B17). */}
      {type && <AttendeeGroupPreferences key={`preferences-${type.id}`} preferences={state.preferences.filter((row) => row.groupTypeId === type.id)} />}
      {type && <AttendeeGroupProblems key={`problems-${type.id}`} violations={state.violations.filter((row) => row.groupTypeId === type.id)} />}

      {dialog?.kind === "type" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the group type form" onRequestClose={requestClose} title={dialog.type ? "Edit group type" : "Add group type"}>
          <TypeForm attendeeTypes={state.attendeeTypes} base={base} canConfigure={canConfigure} onCancel={requestClose} onDirty={() => setDirty(true)} onSaved={saved} type={dialog.type} />
        </EditorDialog>
      )}
      {dialog?.kind === "group" && (
        <EditorDialog className={styles.dialog} closeLabel="Close the group form" eyebrow={dialog.type.name} onRequestClose={requestClose} title={dialog.group ? "Edit group" : "Add group"}>
          <GroupForm base={base} group={dialog.group} onCancel={requestClose} onDirty={() => setDirty(true)} onSaved={saved} type={dialog.type} />
        </EditorDialog>
      )}
    </div>
  );
}

type FormProps = { base: string; onCancel: () => void; onDirty: () => void; onSaved: (message: string, selectType?: string) => Promise<void> };

/** Empty is "none"; anything that isn't digits is refused by the shared schema as not a whole number. */
const wholeNumber = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value.trim()) : Number.NaN);

type TypeField = "name" | "defaultCapacity" | "minimumAge" | "maximumAge";

function TypeForm({ base, type, attendeeTypes, canConfigure, onCancel, onDirty, onSaved }: FormProps & { type: GroupTypeView | null; attendeeTypes: AttendeeTypeChoice[]; canConfigure: boolean }) {
  const [name, setName] = useState(type?.name ?? "");
  const [capacity, setCapacity] = useState(type?.defaultCapacity?.toString() ?? "");
  const [hardLimit, setHardLimit] = useState(type?.capacityHardLimit ?? true);
  const [allowed, setAllowed] = useState<string[]>(type?.eligibleAttendeeTypeIds ?? []);
  const [youngest, setYoungest] = useState(type?.minimumAge?.toString() ?? "");
  const [oldest, setOldest] = useState(type?.maximumAge?.toString() ?? "");
  const [together, setTogether] = useState(type?.keepRegistrationsTogether ?? false);
  const [isPrivate, setPrivate] = useState(type?.isPrivate ?? true);
  const [selfChoice, setSelfChoice] = useState(type?.selfChoice ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { summaryRef, summaryItems, ...fields } = useFieldErrors<TypeField>("attendee-group-type", { name: "Name", defaultCapacity: "Usual capacity", minimumAge: "Youngest age", maximumAge: "Oldest age" });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const optional = (value: string) => (value.trim() === "" ? null : wholeNumber(value));
    const input = {
      name, defaultCapacity: optional(capacity), capacityHardLimit: hardLimit, eligibleAttendeeTypeIds: allowed,
      minimumAge: optional(youngest), maximumAge: optional(oldest), keepRegistrationsTogether: together, isPrivate, selfChoice: !isPrivate && selfChoice,
    };
    const parsed = groupTypeInputSchema.safeParse(input);
    const issues = fieldMessages<TypeField>(parsed.success ? [] : parsed.error.issues);
    for (const key of ["defaultCapacity", "minimumAge", "maximumAge"] as const) {
      if (Number.isNaN(input[key])) issues[key] = "Enter a whole number, or leave it empty.";
    }
    if (!fields.report(issues)) return;
    setBusy(true);
    const result = type
      ? await sendJson(`${base}/types/${encodeURIComponent(type.id)}`, "PATCH", input)
      : await sendJson<{ id: string }>(`${base}/types`, "POST", input);
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved(type ? "The group type was updated." : "The group type was added.", type ? undefined : (result.data as { id: string }).id);
  }

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
      <label className={styles.field}>Name<input {...fields.props("name")} autoComplete="off" maxLength={MAX_GROUP_NAME_LENGTH} onChange={(event) => { fields.changed("name"); setName(event.target.value); onDirty(); }} required value={name} />{fields.message("name")}</label>
      <label className={styles.field}>Usual capacity (optional)<input {...fields.props("defaultCapacity")} autoComplete="off" inputMode="numeric" onChange={(event) => { fields.changed("defaultCapacity"); setCapacity(event.target.value); onDirty(); }} value={capacity} />{fields.message("defaultCapacity")}</label>
      <p className={styles.muted}>Fills in the capacity of each new group of this type.</p>
      <label className={styles.check}><input checked={hardLimit} onChange={(event) => { setHardLimit(event.target.checked); onDirty(); }} type="checkbox" />Capacity is a hard limit: nobody can be added to a full group</label>
      {attendeeTypes.length > 0 && (
        <fieldset className={styles.choices}>
          <legend>Attendee types allowed (none checked allows everyone)</legend>
          {attendeeTypes.map((option) => (
            <label className={styles.check} key={option.id}>
              <input checked={allowed.includes(option.id)} onChange={(event) => { setAllowed((current) => (event.target.checked ? [...current, option.id] : current.filter((id) => id !== option.id))); onDirty(); }} type="checkbox" />
              <span translate="no">{option.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      <label className={styles.field}>Youngest age (optional)<input {...fields.props("minimumAge")} autoComplete="off" inputMode="numeric" onChange={(event) => { fields.changed("minimumAge"); setYoungest(event.target.value); onDirty(); }} value={youngest} />{fields.message("minimumAge")}</label>
      <label className={styles.field}>Oldest age (optional)<input {...fields.props("maximumAge")} autoComplete="off" inputMode="numeric" onChange={(event) => { fields.changed("maximumAge"); setOldest(event.target.value); onDirty(); }} value={oldest} />{fields.message("maximumAge")}</label>
      <p className={styles.muted}>Ages are on the first day of the event. Someone with no age recorded cannot be added when an age is set.</p>
      <label className={styles.check}><input checked={together} onChange={(event) => { setTogether(event.target.checked); onDirty(); }} type="checkbox" />Keep people on the same registration together</label>
      <label className={styles.check}><input checked={isPrivate} disabled={isPrivate && !canConfigure} onChange={(event) => { setPrivate(event.target.checked); onDirty(); }} type="checkbox" />Private</label>
      <p className={styles.muted}>While Private is on, these groups show only to staff who manage registrations, on staff pages and at check-in.</p>
      <p className={styles.muted}>Turning Private off shows each person&rsquo;s group name, location and leader name on their private registration page, to anyone who has that registration&rsquo;s link. Check-in staff also see the group type, group name and location. Other members are never shown. Keep Private on for medical, room or safeguarding groups.</p>
      {!canConfigure && <p className={styles.muted}>Only an event administrator can turn Private off.</p>}
      <label className={styles.check}><input checked={!isPrivate && selfChoice} disabled={isPrivate || (!selfChoice && !canConfigure)} onChange={(event) => { setSelfChoice(event.target.checked); onDirty(); }} type="checkbox" />Let people choose their own group</label>
      <p className={styles.muted}>Needs Private off. Until the event starts, each private registration page lists these groups with their location, leader name and free places. A group you put someone in, and anyone named in a keep-together or keep-apart rule, stays with your team.</p>
      {!canConfigure && !selfChoice && <p className={styles.muted}>Only an event administrator can turn this on.</p>}
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save group type"}</button>
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}

function GroupForm({ base, type, group, onCancel, onDirty, onSaved }: FormProps & { type: GroupTypeView; group: GroupView | null }) {
  const [name, setName] = useState(group?.name ?? "");
  const [capacity, setCapacity] = useState((group?.capacity ?? type.defaultCapacity)?.toString() ?? "");
  const [locationText, setLocationText] = useState(group?.locationText ?? "");
  const [leaderName, setLeaderName] = useState(group?.leaderName ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { summaryRef, summaryItems, ...fields } = useFieldErrors("attendee-group", { name: "Name", capacity: "Capacity", locationText: "Location", leaderName: "Leader name" });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const input = { name, capacity: wholeNumber(capacity), locationText, leaderName };
    const parsed = groupInputSchema.safeParse(input);
    const issues = fieldMessages<"name" | "capacity" | "locationText" | "leaderName">(parsed.success ? [] : parsed.error.issues);
    if (Number.isNaN(input.capacity)) issues.capacity = "Enter a whole number.";
    if (!fields.report(issues)) return;
    setBusy(true);
    const result = group
      ? await sendJson(`${base}/groups/${encodeURIComponent(group.id)}`, "PATCH", input)
      : await sendJson(`${base}/types/${encodeURIComponent(type.id)}/groups`, "POST", input);
    setBusy(false);
    if ("error" in result) {
      if (result.code === "CAPACITY_TOO_LOW") fields.report({ capacity: result.reason });
      else setError(result.error);
      return;
    }
    await onSaved(group ? "The group was updated." : "The group was added.");
  }

  const edit = (key: "name" | "capacity" | "locationText" | "leaderName", set: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
    fields.changed(key);
    set(event.target.value);
    onDirty();
  };

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
      <label className={styles.field}>Name<input {...fields.props("name")} autoComplete="off" maxLength={MAX_GROUP_NAME_LENGTH} onChange={edit("name", setName)} required value={name} />{fields.message("name")}</label>
      <label className={styles.field}>Capacity<input {...fields.props("capacity")} autoComplete="off" inputMode="numeric" onChange={edit("capacity", setCapacity)} required value={capacity} />{fields.message("capacity")}</label>
      <label className={styles.field}>Location (optional)<input {...fields.props("locationText")} autoComplete="off" maxLength={MAX_GROUP_TEXT_LENGTH} onChange={edit("locationText", setLocationText)} value={locationText} />{fields.message("locationText")}</label>
      <label className={styles.field}>Leader name (optional)<input {...fields.props("leaderName")} autoComplete="off" maxLength={MAX_GROUP_TEXT_LENGTH} onChange={edit("leaderName", setLeaderName)} value={leaderName} />{fields.message("leaderName")}</label>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save group"}</button>
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}
