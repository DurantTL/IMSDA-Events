"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { EmailInput } from "@/components/email-input";
import { useConfirm } from "@/components/use-confirm";
import { savedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import type { ChatAgreement } from "@/modules/club-chat/agreement";
import { AGREEMENT_MAX, APPEAL_MAX, chatMinistries, chatMinistryLabels, chatReportReasonLabels, type StaffChatAction } from "@/modules/club-chat/domain";
import type { getStaffChatGroup, listOpenChatReports, listPendingChatRequests, listStaffChatGroups } from "@/modules/club-chat/staff-repository";
import styles from "./club-groups-admin.module.css";

type Groups = Awaited<ReturnType<typeof listStaffChatGroups>>;
type Group = Awaited<ReturnType<typeof getStaffChatGroup>>;
type Reports = Awaited<ReturnType<typeof listOpenChatReports>>;
type Requests = Awaited<ReturnType<typeof listPendingChatRequests>>;
type Ministry = (typeof chatMinistries)[number];
type FoundRecords = { accountName: string; records: { personId: string; name: string; ties: string[]; nameDiffers: boolean }[] };

const api = "/api/admin/club-groups";
const message = (body: Record<string, unknown> | null, fallback: string) => typeof body?.message === "string" ? body.message : fallback;

/** Club groups for conference staff: create, set up, approve and remove members, and act on reports. */
export function ClubGroupsAdmin({ initialGroups, initialReports, initialRequests, initialAgreement, teensOn = false }: {
  teensOn?: boolean;
  initialGroups: Groups;
  initialReports: Reports;
  initialRequests: Requests;
  initialAgreement: ChatAgreement;
}) {
  const [groups, setGroups] = useState(initialGroups);
  const [reports, setReports] = useState(initialReports);
  const [requests, setRequests] = useState(initialRequests);
  const [agreement, setAgreement] = useState(initialAgreement);
  // The email of the request being reviewed, filled into the add-member form.
  const [reviewEmail, setReviewEmail] = useState("");
  const { confirm, confirmDialog } = useConfirm();
  const [selected, setSelected] = useState<string | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newAnnouncementsOnly, setNewAnnouncementsOnly] = useState(false);
  const [newTeens, setNewTeens] = useState(false);
  const [newMinistry, setNewMinistry] = useState<Ministry>("PATHFINDER");
  useUnsavedChangesGuard(newName !== "" || newDescription !== "" || newAnnouncementsOnly || newTeens);

  const reload = useCallback(async (groupId: string | null) => {
    const list = await fetch(api, { cache: "no-store" });
    if (list.ok) {
      const body = await list.json() as { groups: Groups; reports: Reports; requests: Requests; agreement: ChatAgreement };
      setGroups(body.groups);
      setReports(body.reports);
      setRequests(body.requests);
      setAgreement(body.agreement);
    }
    if (!groupId) return;
    const one = await fetch(`${api}/${encodeURIComponent(groupId)}`, { cache: "no-store" });
    if (one.ok) setGroup(await one.json() as Group);
    else setError("That group could not be loaded.");
  }, []);

  function manage(groupId: string, email = "") {
    setReviewEmail(email);
    setSelected(groupId);
    setGroup(null);
    void reload(groupId);
  }

  async function act(groupId: string, action: StaffChatAction, done: string) {
    setBusy(true);
    setError("");
    setNotice("");
    const response = await submitJson(`${api}/${encodeURIComponent(groupId)}`, action);
    setBusy(false);
    if (!response.ok) { setError(message(response.body, "That could not be saved.")); return false; }
    setNotice(done);
    await reload(selected);
    return true;
  }

  async function decline(request: Requests[number]) {
    if (await confirm({ title: `Decline ${request.name}`, body: `They are told their request to join ${request.groupName} was declined, and cannot ask again for this group.`, confirmLabel: "Decline request", destructive: true })) {
      await act(request.groupId, { action: "DECLINE_REQUEST", requestId: request.id }, "Request declined. They are told on their Groups page.");
    }
  }

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    const response = await submitJson(api, { name: newName, description: newDescription, ministry: newMinistry, announcementsOnly: newAnnouncementsOnly, teensAllowed: newTeens });
    setBusy(false);
    if (!response.ok || typeof response.body.id !== "string") { setError(message(response.body, "The group could not be created.")); return; }
    setNewName("");
    setNewDescription("");
    setNewAnnouncementsOnly(false);
    setNewTeens(false);
    setNotice("Group created. Add its members.");
    manage(response.body.id);
  }

  return (
    <>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}

      {confirmDialog}

      <section className="panel" aria-labelledby="club-group-requests">
        <h2 id="club-group-requests">Requests to join</h2>
        {requests.length === 0 ? <p>No requests are waiting.</p> : (
          <ul className={styles.list}>
            {requests.map((request) => (
              <li key={request.id}>
                <div className={styles.who}>
                  <strong>{`${request.name}${request.minor ? " (under 18)" : ""} asks to join ${request.groupName}`}</strong>
                  <span>{request.email}</span>
                  <span>{formatInConferenceTime(request.requestedAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                </div>
                <div className={styles.actions}>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => manage(request.groupId, request.email)}>Review<span className="sr-only">{`: ${request.name}`}</span></button>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => void decline(request)}>Decline<span className="sr-only">{`: ${request.name}`}</span></button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="club-group-reports">
        <h2 id="club-group-reports">Reported messages</h2>
        {reports.length === 0 ? <p>No open reports.</p> : (
          <ul className={styles.list}>
            {reports.map((report) => (
              <li key={report.id}>
                <div className={styles.who}>
                  <strong>{`${report.message.authorName} in ${report.message.groupName}`}</strong>
                  <span>{formatInConferenceTime(report.message.createdAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                  {report.message.deleted && <span>The author deleted this message. It is erased when the report is closed.</span>}
                  {report.message.body && <p className={styles.quote}>{report.message.body}</p>}
                  <span>{`Reported by ${report.reporterName}: ${chatReportReasonLabels[report.reason]}${report.detail ? `. ${report.detail}` : ""}`}</span>
                  {report.message.hidden && <span>Hidden from members.</span>}
                </div>
                <div className={styles.actions}>
                  {!report.message.deleted && (
                    <button className="secondary-button" type="button" disabled={busy} onClick={() => void act(report.message.groupId, { action: "SET_HIDDEN", messageId: report.message.id, hidden: !report.message.hidden }, report.message.hidden ? "Message shown again." : "Message hidden.")}>
                      {report.message.hidden ? "Show again" : "Hide message"}
                    </button>
                  )}
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => void act(report.message.groupId, { action: "RESOLVE_REPORT", reportId: report.id, status: "RESOLVED" }, "Report resolved.")}>Resolve</button>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => void act(report.message.groupId, { action: "RESOLVE_REPORT", reportId: report.id, status: "DISMISSED" }, "Report dismissed.")}>Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="club-group-list">
        <h2 id="club-group-list">Groups</h2>
        {groups.length === 0 ? <p>No groups yet.</p> : (
          <ul className={styles.list}>
            {groups.map((row) => (
              <li key={row.id}>
                <span>{`${row.name} · ${chatMinistryLabels[row.ministry]} · ${row.members} ${row.members === 1 ? "member" : "members"}${row.closed ? " · Closed" : ""}`}</span>
                <button className="secondary-button" type="button" aria-pressed={selected === row.id} onClick={() => manage(row.id)}>Manage<span className="sr-only">{` ${row.name}`}</span></button>
              </li>
            ))}
          </ul>
        )}
        <form className={styles.fields} onSubmit={(event) => void create(event)}>
          <label>New group name<input type="text" value={newName} onChange={(event) => setNewName(event.target.value)} minLength={2} maxLength={80} /></label>
          <label>Description (optional)<input type="text" value={newDescription} onChange={(event) => setNewDescription(event.target.value)} maxLength={300} /></label>
          <label>Ministry<MinistrySelect value={newMinistry} onChange={setNewMinistry} /></label>
          <label className={styles.check}><input type="checkbox" checked={newAnnouncementsOnly} onChange={(event) => setNewAnnouncementsOnly(event.target.checked)} />Announcements only</label>
          {teensOn && <label className={styles.check}><input type="checkbox" checked={newTeens} onChange={(event) => setNewTeens(event.target.checked)} />Teens may join (13 to 17, with a parent&apos;s permission)</label>}
          <button className="primary-button" type="submit" disabled={busy}>Create group</button>
        </form>
      </section>

      {group && <ManageGroup key={`${group.id} ${reviewEmail}`} teensOn={teensOn} group={group} busy={busy} act={act} initialEmail={reviewEmail} />}

      <AgreementEditor key={`${agreement.version} ${agreement.appealText}`} agreement={agreement} onSaved={(saved) => { setAgreement(saved); setNotice(savedMessage("Members are shown the current wording.")); }} />
    </>
  );
}

function MinistrySelect({ value, onChange }: { value: Ministry; onChange: (value: Ministry) => void }) {
  return (
    <select value={value} onChange={(event) => onChange(event.target.value as Ministry)}>
      {chatMinistries.map((ministry) => <option key={ministry} value={ministry}>{chatMinistryLabels[ministry]}</option>)}
    </select>
  );
}

/** The usage agreement every member accepts, and who declined or removed people write to. */
function AgreementEditor({ agreement, onSaved }: { agreement: ChatAgreement; onSaved: (saved: ChatAgreement) => void }) {
  const [body, setBody] = useState(agreement.body);
  const [appealText, setAppealText] = useState(agreement.appealText);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState("");
  const { confirm, confirmDialog } = useConfirm();
  useUnsavedChangesGuard(body !== agreement.body || appealText !== agreement.appealText);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (body.trim() !== agreement.body && !(await confirm({ title: "Change the agreement", body: "Every member will have to accept the new wording before they can read or post again.", confirmLabel: "Save new wording" }))) return;
    setSaving(true);
    setFailed("");
    const response = await submitJson(`${api}/agreement`, { version: agreement.version, baseAppealText: agreement.appealText, body, appealText });
    setSaving(false);
    if (!response.ok) { setFailed(message(response.body, "The agreement could not be saved.")); return; }
    onSaved(response.body as unknown as ChatAgreement);
  }

  return (
    <section className="panel" aria-labelledby="club-group-agreement">
      <h2 id="club-group-agreement">Usage agreement and appeals</h2>
      <form className={styles.fields} onSubmit={(event) => void save(event)}>
        <label>{`Agreement, version ${agreement.version}`}<textarea value={body} onChange={(event) => setBody(event.target.value)} rows={10} minLength={20} maxLength={AGREEMENT_MAX} /></label>
        <label>Who declined or removed people write to<textarea value={appealText} onChange={(event) => setAppealText(event.target.value)} rows={3} minLength={10} maxLength={APPEAL_MAX} /></label>
        {failed && <p className="form-error" role="alert">{failed}</p>}
        <button className="secondary-button" type="submit" disabled={saving}>Save agreement</button>
      </form>
      {confirmDialog}
    </section>
  );
}

function ManageGroup({ group, busy, act, initialEmail, teensOn }: { teensOn: boolean; group: Group; busy: boolean; act: (groupId: string, action: StaffChatAction, done: string) => Promise<boolean>; initialEmail: string }) {
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [announcementsOnly, setAnnouncementsOnly] = useState(group.announcementsOnly);
  const [ministry, setMinistry] = useState<Ministry>(group.ministry);
  const [teens, setTeens] = useState(group.teensAllowed);
  const [email, setEmail] = useState(initialEmail);
  const [admin, setAdmin] = useState(false);
  const [found, setFound] = useState<FoundRecords | null>(null);
  const [personId, setPersonId] = useState("");
  const [findError, setFindError] = useState("");
  const [finding, setFinding] = useState(false);
  const results = useRef<HTMLDivElement>(null);
  const latestEmail = useRef(initialEmail);
  // Move to what was found, so it is not missed below the button.
  useEffect(() => { results.current?.focus(); }, [found]);
  const { confirm, confirmDialog } = useConfirm();
  // Opened from a request to join: bring the add-member form to the reviewer.
  const addForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!initialEmail) return;
    addForm.current?.scrollIntoView({ block: "center" });
    addForm.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [initialEmail]);
  useUnsavedChangesGuard(name !== group.name || description !== group.description || announcementsOnly !== group.announcementsOnly || ministry !== group.ministry || teens !== group.teensAllowed || (email !== "" && email !== initialEmail));

  async function findRecords() {
    setFinding(true);
    setFindError("");
    setFound(null);
    setPersonId("");
    const asked = email;
    const response = await submitJson(`${api}/${encodeURIComponent(group.id)}`, { action: "FIND_RECORDS", email: asked });
    setFinding(false);
    // The box changed while this was looking: these results belong to another address.
    if (latestEmail.current !== asked) return;
    if (!response.ok) { setFindError(message(response.body, "The records could not be looked up.")); return; }
    setFound(response.body as unknown as FoundRecords);
  }

  async function addMember() {
    const record = found?.records.find((row) => row.personId === personId);
    if (!found || !record) return;
    if (!(await confirm({ title: `Add ${found.accountName}`, body: `Age and screening will be checked against the record for ${record.name}. Add only if this is the same person.`, confirmLabel: "Approve and add" }))) return;
    if (await act(group.id, { action: "ADD_MEMBER", email, personId, role: admin ? "ADMIN" : "MEMBER" }, "Member added.")) {
      setEmail("");
      setAdmin(false);
      setFound(null);
      setPersonId("");
    }
  }

  async function removeMember(member: Group["members"][number]) {
    if (await confirm({ title: `Remove ${member.name}`, body: "They lose access to this group at once.", confirmLabel: "Remove member", destructive: true })) {
      await act(group.id, { action: "REMOVE_MEMBER", membershipId: member.id }, "Member removed.");
    }
  }

  async function changeTeens(next: boolean) {
    if (!next && group.teensAllowed && !(await confirm({ title: "Stop teens joining", body: "When you save, members under 18 are taken out of this group and their requests are dropped.", confirmLabel: "Untick", destructive: true }))) return;
    setTeens(next);
  }

  async function toggleClosed() {
    if (!group.closed && !(await confirm({ title: `Close ${group.name}`, body: "Members can still read it, but not post.", confirmLabel: "Close group", destructive: true }))) return;
    await act(group.id, { action: "SET_CLOSED", closed: !group.closed }, group.closed ? "Group reopened." : "Group closed.");
  }

  return (
    <section className="panel" aria-labelledby="club-group-manage">
      <h2 id="club-group-manage">{group.name}</h2>
      <form className={styles.fields} onSubmit={(event) => { event.preventDefault(); void act(group.id, { action: "UPDATE", name, description, ministry, announcementsOnly, ...(teens === group.teensAllowed ? {} : { teensAllowed: teens }) }, "Group details updated."); }}>
        <label>Group name<input type="text" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={80} /></label>
        <label>Description<input type="text" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={300} /></label>
        <label>Ministry<MinistrySelect value={ministry} onChange={setMinistry} /></label>
        <label className={styles.check}><input type="checkbox" checked={announcementsOnly} onChange={(event) => setAnnouncementsOnly(event.target.checked)} />Announcements only</label>
        {(teensOn || group.teensAllowed) && <label className={styles.check}><input type="checkbox" checked={teens} onChange={(event) => void changeTeens(event.target.checked)} />Teens may join (13 to 17, with a parent&apos;s permission). Turning this off takes them out.</label>}
        <button className="secondary-button" type="submit" disabled={busy}>Save group</button>
      </form>

      <h3 className={styles.subheading}>Members</h3>
      {group.members.length === 0 ? <p>No members yet.</p> : (
        <ul className={styles.list}>
          {group.members.map((member) => (
            <li key={member.id}>
              <div className={styles.who}>
                <strong>{`${member.name}${member.admin ? " (group admin)" : ""}${member.minor ? " (under 18)" : ""}`}</strong>
                <span>{member.email}</span>
                <span>{`Person record: ${member.record}`}</span>
                {member.noAccess && <span>{`No access right now. ${member.noAccess}`}</span>}
              </div>
              <div className={styles.actions}>
                {!member.minor && <button className="secondary-button" type="button" disabled={busy} onClick={() => void act(group.id, { action: "SET_ROLE", membershipId: member.id, role: member.admin ? "MEMBER" : "ADMIN" }, "Role changed.")}>{member.admin ? "Make member" : "Make admin"}<span className="sr-only">{`: ${member.name}`}</span></button>}
                <button className="secondary-button" type="button" disabled={busy} onClick={() => void removeMember(member)}>Remove<span className="sr-only">{` ${member.name}`}</span></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!group.closed && (
        <form ref={addForm} className={styles.fields} noValidate onSubmit={(event) => { event.preventDefault(); void (found ? addMember() : findRecords()); }}>
          <label>Add a member by account email<EmailInput label="Email" value={email} onValueChange={(value) => { latestEmail.current = value; setEmail(value); setFound(null); setPersonId(""); }} autoComplete="off" /></label>
          {findError && <p className="form-error" role="alert">{findError}</p>}
          <p className="sr-only" role="status">
            {finding ? "Looking for their record." : !found ? "" : found.records.length === 0 ? `No person record found for ${found.accountName}.` : `${found.records.length} person ${found.records.length === 1 ? "record" : "records"} found for ${found.accountName}. Choose one.`}
          </p>
          {found && (
            <div ref={results} tabIndex={-1}>
              {found.records.length === 0 ? <p>{`No person record is tied to ${found.accountName}. Add them to a club roster or link their account first.`}</p> : (
                <fieldset className={styles.records}>
                  <legend>{`Which record is ${found.accountName}?`}</legend>
                  {found.records.map((record) => (
                    <label key={record.personId} className={styles.check}>
                      <input type="radio" name="record" disabled={record.nameDiffers} checked={personId === record.personId} onChange={() => setPersonId(record.personId)} />
                      <span><strong>{record.name}</strong>{` · ${record.ties.join(" · ")}${record.nameDiffers ? " · Cannot be added until this name matches the account" : ""}`}</span>
                    </label>
                  ))}
                </fieldset>
              )}
            </div>
          )}
          {found && found.records.length > 0 && (
            <label className={styles.check}><input type="checkbox" checked={admin} onChange={(event) => setAdmin(event.target.checked)} />Group admin (can pin and post announcements)</label>
          )}
          {found && found.records.length > 0
            ? <button className="secondary-button" type="submit" disabled={busy || !personId}>Approve and add</button>
            : <button className="secondary-button" type="submit" disabled={busy || finding || !email}>Find their record</button>}
        </form>
      )}
      {confirmDialog}

      <div className={styles.actions}>
        <button className="secondary-button" type="button" disabled={busy} onClick={() => void toggleClosed()}>
          {group.closed ? "Reopen group" : "Close group"}
        </button>
      </div>
    </section>
  );
}
