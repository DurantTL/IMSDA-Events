"use client";

import { useCallback, useState } from "react";
import { EmailInput } from "@/components/email-input";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { chatReportReasonLabels, type StaffChatAction } from "@/modules/club-chat/domain";
import type { getStaffChatGroup, listOpenChatReports, listStaffChatGroups } from "@/modules/club-chat/staff-repository";
import styles from "./club-groups-admin.module.css";

type Groups = Awaited<ReturnType<typeof listStaffChatGroups>>;
type Group = Awaited<ReturnType<typeof getStaffChatGroup>>;
type Reports = Awaited<ReturnType<typeof listOpenChatReports>>;

const api = "/api/admin/club-groups";
const message = (body: Record<string, unknown> | null, fallback: string) => typeof body?.message === "string" ? body.message : fallback;

/** Club groups for conference staff: create, set up, approve and remove members, and act on reports. */
export function ClubGroupsAdmin({ initialGroups, initialReports }: { initialGroups: Groups; initialReports: Reports }) {
  const [groups, setGroups] = useState(initialGroups);
  const [reports, setReports] = useState(initialReports);
  const [selected, setSelected] = useState<string | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const reload = useCallback(async (groupId: string | null) => {
    const list = await fetch(api, { cache: "no-store" });
    if (list.ok) {
      const body = await list.json() as { groups: Groups; reports: Reports };
      setGroups(body.groups);
      setReports(body.reports);
    }
    if (!groupId) return;
    const one = await fetch(`${api}/${encodeURIComponent(groupId)}`, { cache: "no-store" });
    if (one.ok) setGroup(await one.json() as Group);
    else setError("That group could not be loaded.");
  }, []);

  function manage(groupId: string) {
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

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError("");
    setNotice("");
    const response = await submitJson(api, { name: String(data.get("name") ?? ""), description: String(data.get("description") ?? ""), announcementsOnly: data.get("announcementsOnly") === "on" });
    setBusy(false);
    if (!response.ok || typeof response.body.id !== "string") { setError(message(response.body, "The group could not be created.")); return; }
    form.reset();
    setNotice("Group created. Add its members.");
    manage(response.body.id);
  }

  return (
    <>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}

      <section className="panel" aria-labelledby="club-group-reports">
        <h2 id="club-group-reports">Reported messages</h2>
        {reports.length === 0 ? <p>No open reports.</p> : (
          <ul className={styles.list}>
            {reports.map((report) => (
              <li key={report.id}>
                <div className={styles.who}>
                  <strong>{`${report.message.authorName} in ${report.message.groupName}`}</strong>
                  <span>{formatInConferenceTime(report.message.createdAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                  {report.message.deleted ? <p className={styles.quote}>The author deleted this message.</p> : <p className={styles.quote}>{report.message.body}</p>}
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
                <span>{`${row.name} · ${row.members} ${row.members === 1 ? "member" : "members"}${row.closed ? " · Closed" : ""}`}</span>
                <button className="secondary-button" type="button" aria-pressed={selected === row.id} onClick={() => manage(row.id)}>Manage<span className="sr-only">{` ${row.name}`}</span></button>
              </li>
            ))}
          </ul>
        )}
        <form className={styles.fields} onSubmit={(event) => void create(event)}>
          <label>New group name<input name="name" type="text" minLength={2} maxLength={80} /></label>
          <label>Description (optional)<input name="description" type="text" maxLength={300} /></label>
          <label className={styles.check}><input name="announcementsOnly" type="checkbox" />Announcements only</label>
          <button className="primary-button" type="submit" disabled={busy}>Create group</button>
        </form>
      </section>

      {group && <ManageGroup key={group.id} group={group} busy={busy} act={act} />}
    </>
  );
}

function ManageGroup({ group, busy, act }: { group: Group; busy: boolean; act: (groupId: string, action: StaffChatAction, done: string) => Promise<boolean> }) {
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [announcementsOnly, setAnnouncementsOnly] = useState(group.announcementsOnly);
  const [email, setEmail] = useState("");
  const [admin, setAdmin] = useState(false);
  const { confirm, confirmDialog } = useConfirm();
  useUnsavedChangesGuard(name !== group.name || description !== group.description || announcementsOnly !== group.announcementsOnly || email !== "");

  async function removeMember(member: Group["members"][number]) {
    if (await confirm({ title: `Remove ${member.name}`, body: "They lose access to this group at once.", confirmLabel: "Remove member", destructive: true })) {
      await act(group.id, { action: "REMOVE_MEMBER", membershipId: member.id }, "Member removed.");
    }
  }

  async function toggleClosed() {
    if (!group.closed && !(await confirm({ title: `Close ${group.name}`, body: "Members can still read it, but not post.", confirmLabel: "Close group", destructive: true }))) return;
    await act(group.id, { action: "SET_CLOSED", closed: !group.closed }, group.closed ? "Group reopened." : "Group closed.");
  }

  return (
    <section className="panel" aria-labelledby="club-group-manage">
      <h2 id="club-group-manage">{group.name}</h2>
      <form className={styles.fields} onSubmit={(event) => { event.preventDefault(); void act(group.id, { action: "UPDATE", name, description, announcementsOnly }, "Group details updated."); }}>
        <label>Group name<input type="text" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={80} /></label>
        <label>Description<input type="text" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={300} /></label>
        <label className={styles.check}><input type="checkbox" checked={announcementsOnly} onChange={(event) => setAnnouncementsOnly(event.target.checked)} />Announcements only</label>
        <button className="secondary-button" type="submit" disabled={busy}>Save group</button>
      </form>

      <h3 className={styles.subheading}>Members</h3>
      {group.members.length === 0 ? <p>No members yet.</p> : (
        <ul className={styles.list}>
          {group.members.map((member) => (
            <li key={member.id}>
              <div className={styles.who}>
                <strong>{`${member.name}${member.admin ? " (group admin)" : ""}`}</strong>
                <span>{member.email}</span>
                {member.noAccess && <span>{`No access right now. ${member.noAccess}`}</span>}
              </div>
              <div className={styles.actions}>
                <button className="secondary-button" type="button" disabled={busy} onClick={() => void act(group.id, { action: "SET_ROLE", membershipId: member.id, role: member.admin ? "MEMBER" : "ADMIN" }, "Role changed.")}>{member.admin ? "Make member" : "Make admin"}<span className="sr-only">{`: ${member.name}`}</span></button>
                <button className="secondary-button" type="button" disabled={busy} onClick={() => void removeMember(member)}>Remove<span className="sr-only">{` ${member.name}`}</span></button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!group.closed && (
        <form className={styles.fields} noValidate onSubmit={(event) => { event.preventDefault(); void act(group.id, { action: "ADD_MEMBER", email, role: admin ? "ADMIN" : "MEMBER" }, "Member added.").then((ok) => { if (ok) { setEmail(""); setAdmin(false); } }); }}>
          <label>Add a member by account email<EmailInput label="Email" value={email} onValueChange={setEmail} autoComplete="off" /></label>
          <label className={styles.check}><input type="checkbox" checked={admin} onChange={(event) => setAdmin(event.target.checked)} />Group admin (can pin and post announcements)</label>
          <button className="secondary-button" type="submit" disabled={busy}>Approve and add</button>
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
