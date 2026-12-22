"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { clubMessageClassLevelsFor, clubMessageClassLabels, type ClubMessageClassLevel } from "@/modules/club-messages/labels";
import type { BlockCheckIssue } from "@/modules/content-blocks/block-send-check";
import { FormMessage } from "@/components/form-message";
import styles from "./block-builder.module.css";

type SendPreview = { emptyClubIds?: string[]; recipientCount: number; groups: { parents: number; staff: number }; leftOutCount: number; issues: BlockCheckIssue[]; hasErrors: boolean; alreadySent: boolean };
type Notice = { tone: "ok" | "error"; text: string } | null;

const people = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

/**
 * The send step of a club's block email draft (#2190, step 5). Pick who it is for, see the exact number of people and how
 * they split into groups (never a list of names or addresses), tick a confirmation, then send. The server counts again
 * when it sends and refuses if the number changed; the press is locked while it works and carries one request id, so a
 * double press cannot send twice.
 *
 * A builder that may send to other clubs (#2248) passes `clubChoices` instead of one fixed club: the sender picks first, the
 * choice is sent with every call and checked again on the server, and a sent draft offers a copy to send it again. The
 * staff builder also passes `multipleClubs` (#2190): tick one or several clubs and send to all of them at once.
 */
export function BlockDraftSend({ apiBase, draftId, clubName, clubKind, clubChoices, multipleClubs = false, copyOpenBase = "/admin/clubs/message-builder", dirty, save, sentAt, onSent, disabled }: {
  apiBase: string; draftId: string; clubName: string; clubKind?: string | null; clubChoices?: { id: string; name: string; clubKind?: string | null }[]; multipleClubs?: boolean; copyOpenBase?: string; dirty: boolean; save: () => Promise<boolean>;
  sentAt: string | null; onSent: (sentAtLabel: string) => void; disabled: boolean;
}) {
  const router = useRouter();
  const [organizationIds, setOrganizationIds] = useState<string[]>([]);
  const chosen = (clubChoices ?? []).filter((club) => organizationIds.includes(club.id));
  const chosenClub = !clubChoices ? clubName : chosen.length > 1 ? `${chosen.length} clubs` : chosen[0]?.name ?? "";
  const clubBody = !clubChoices ? {} : multipleClubs ? { organizationIds } : { organizationId: organizationIds[0] ?? "" };
  const needsClub = clubChoices !== undefined && organizationIds.length === 0;
  const [copying, setCopying] = useState(false);
  const [parents, setParents] = useState(true);
  const [staff, setStaff] = useState(false);
  const [classLevels, setClassLevels] = useState<ClubMessageClassLevel[]>([]);
  const [preview, setPreview] = useState<SendPreview | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<null | "check" | "send">(null);
  const [notice, setNotice] = useState<Notice>(null);
  // One id for this screen's sends, made on the first press and kept, so a retry of the same press is recognised.
  const requestId = useRef<string | null>(null);
  const sending = useRef(false);

  // An edit after a count makes that count stale: drop it and the confirmation, and ask for a fresh check (adjusting state while rendering).
  const [wasDirty, setWasDirty] = useState(dirty);
  if (dirty !== wasDirty) {
    setWasDirty(dirty);
    if (dirty && (preview !== null || confirmed)) { setPreview(null); setConfirmed(false); }
  }

  // The classes of the club, or of every chosen club when their kinds differ (#841).
  const kinds = clubChoices ? (chosen.length > 0 ? chosen.map((club) => club.clubKind) : [null]) : [clubKind];
  const classChoices = [...new Set(kinds.flatMap((kind) => clubMessageClassLevelsFor(kind)))];
  const audience = () => ({ parents, staff, classLevels: parents ? classLevels.filter((level) => classChoices.includes(level)) : [], staffTypes: [], unitIds: [] });
  const changed = () => { setPreview(null); setConfirmed(false); setNotice(null); };
  // A different choice of clubs is a different send, so it gets its own request id.
  const chooseClubs = (ids: string[]) => { setOrganizationIds(ids); requestId.current = null; changed(); };

  async function check(): Promise<SendPreview | null> {
    setBusy("check");
    setNotice(null);
    setConfirmed(false);
    try {
      if (dirty && !(await save())) return null;
      const response = await fetch(`${apiBase}/${encodeURIComponent(draftId)}/send-preview`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...clubBody, audience: audience() }) });
      const body = (await response.json().catch(() => ({}))) as { preview?: SendPreview; message?: string };
      if (!response.ok || !body.preview) {
        setPreview(null);
        setNotice({ tone: "error", text: body.message ?? "We could not count who would get this email. Try again." });
        return null;
      }
      setPreview(body.preview);
      return body.preview;
    } catch {
      setNotice({ tone: "error", text: "We could not count who would get this email. Check your connection and try again." });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    if (!preview || !confirmed || dirty || sending.current) return;
    sending.current = true;
    requestId.current ??= crypto.randomUUID();
    setBusy("send");
    setNotice(null);
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(draftId)}/send`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...clubBody, requestId: requestId.current, audience: audience(), expectedRecipientCount: preview.recipientCount, confirm: true }),
      });
      const body = (await response.json().catch(() => ({}))) as { result?: { recipientCount: number }; error?: string; message?: string; recipientCount?: number };
      if (response.ok && body.result) {
        setNotice({ tone: "ok", text: `Sent to ${people(body.result.recipientCount)}. ${body.result.recipientCount > EMAIL_DELIVERY_BATCH_SIZE ? "A large send goes out in groups, so it can take an hour or more." : "Delivery can take a few minutes."}` });
        setPreview(null);
        setConfirmed(false);
        onSent(new Date().toISOString());
        return;
      }
      setConfirmed(false);
      if (body.error === "ALREADY_SENT") {
        // Another press or tab already sent it: show the sent state instead of offering a second send.
        setPreview(null);
        onSent(new Date().toISOString());
        return;
      }
      if (body.error === "RECIPIENTS_CHANGED") {
        // Nothing was sent. Count again so the screen shows the new number and the person confirms it afresh.
        setNotice({ tone: "error", text: body.message ?? "The number of people changed, so nothing was sent. Check the new number and confirm again." });
        sending.current = false;
        await check();
        return;
      }
      setNotice({ tone: "error", text: body.message ?? "The email could not be sent. Nothing was sent." });
    } catch {
      setNotice({ tone: "error", text: "We could not tell whether the email was sent. Check your connection, then reload this page before trying again." });
      sending.current = false;
      return;
    } finally {
      setBusy(null);
    }
    sending.current = false;
  }

  async function copyDraft() {
    setCopying(true);
    setNotice(null);
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(draftId)}/duplicate`, { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
      if (response.ok && body.id) {
        router.push(`${copyOpenBase}/${encodeURIComponent(body.id)}`);
        return;
      }
      setNotice({ tone: "error", text: body.message ?? "The draft could not be copied. Try again." });
    } catch {
      setNotice({ tone: "error", text: "The draft could not be copied. Check your connection and try again." });
    }
    setCopying(false);
  }

  if (sentAt) {
    return (
      <div className={styles.sendPanel}>
        <p className={styles.sentNote} role="status">
          This draft has been sent, so it can no longer be changed or sent again.{" "}
          {clubChoices ? `Make a copy to send the same email ${multipleClubs ? "again, to other clubs" : "to another club"}.` : "Start a new draft to send another email."}
        </p>
        {clubChoices && <div><button className="secondary-button" disabled={copying} onClick={() => void copyDraft()} type="button">{copying ? "Copying…" : "Copy to a new draft"}</button></div>}
        {notice && <FormMessage message={notice.text} tone={notice.tone === "error" ? "error" : "success"} />}
      </div>
    );
  }
  const blocked = preview?.hasErrors ?? false;
  const none = preview !== null && preview.recipientCount === 0;
  return (
    <div className={styles.sendPanel}>
      {clubChoices && !multipleClubs && (
        <label className={styles.field}>
          Club (one club at a time)
          <select onChange={(event) => chooseClubs(event.target.value ? [event.target.value] : [])} value={organizationIds[0] ?? ""}>
            <option value="">Choose a club</option>
            {clubChoices.map((club) => <option key={club.id} value={club.id}>{club.name}</option>)}
          </select>
          {clubChoices.length === 0 && <span className={styles.help}>No club has Club messages switched on yet.</span>}
        </label>
      )}
      {clubChoices && multipleClubs && (
        <fieldset className={styles.group} disabled={busy !== null}>
          <legend className={styles.legend}>Clubs</legend>
          {clubChoices.length === 0 ? <p className={styles.help}>No club has Club messages switched on yet.</p> : (
            <>
              <div className={styles.clubActions}>
                <button className="text-button" onClick={() => chooseClubs(clubChoices.map((club) => club.id))} type="button">Select all {clubChoices.length}</button>
                <button className="text-button" disabled={organizationIds.length === 0} onClick={() => chooseClubs([])} type="button">Untick all</button>
              </div>
              <p className={styles.help}>{organizationIds.length} chosen. Only clubs with Club messages switched on are listed.</p>
              <div className={`${styles.checks} ${styles.clubList}`}>
                {clubChoices.map((club) => (
                  <label className={styles.check} key={club.id}>
                    <input checked={organizationIds.includes(club.id)} onChange={(event) => chooseClubs(event.target.checked ? [...organizationIds, club.id] : organizationIds.filter((id) => id !== club.id))} type="checkbox" />
                    {club.name}
                  </label>
                ))}
              </div>
            </>
          )}
        </fieldset>
      )}
      <fieldset className={styles.group} disabled={busy !== null}>
        <legend className={styles.legend}>Who gets this email</legend>
        <div className={styles.checks}>
          <label className={styles.check}><input checked={parents} onChange={(event) => { setParents(event.target.checked); changed(); }} type="checkbox" /> Parents or guardians</label>
          <label className={styles.check}><input checked={staff} onChange={(event) => { setStaff(event.target.checked); changed(); }} type="checkbox" /> Club staff and other adults</label>
        </div>
      </fieldset>
      {parents && (
        <fieldset className={styles.group} disabled={busy !== null}>
          <legend className={styles.legend}>Only parents of these classes (optional)</legend>
          <div className={styles.checks}>
            {classChoices.map((level) => (
              <label className={styles.check} key={level}>
                <input checked={classLevels.includes(level)} onChange={(event) => { setClassLevels((current) => event.target.checked ? [...current, level] : current.filter((item) => item !== level)); changed(); }} type="checkbox" />
                {clubMessageClassLabels[level]}
              </label>
            ))}
          </div>
          <p className={styles.help}>Leave all unticked for the parents of everyone on {chosen.length > 1 ? "those clubs’ rosters" : <>{chosenClub || "the club"}&rsquo;s roster</>}.</p>
        </fieldset>
      )}
      <div>
        <button className="secondary-button" disabled={disabled || busy !== null || needsClub || (!parents && !staff)} onClick={() => void check()} type="button">{busy === "check" ? "Counting…" : "Check who will get this"}</button>
      </div>
      {preview && !none && !blocked && (
        <div className={styles.confirmBox}>
          <p className={styles.confirmCount}>This email will go to {people(preview.recipientCount)}{chosenClub && clubChoices ? ` in ${chosenClub}` : ""}.</p>
          <p className={styles.help}>
            {[preview.groups.parents > 0 ? `${preview.groups.parents} parent${preview.groups.parents === 1 ? "" : "s"} or guardian${preview.groups.parents === 1 ? "" : "s"}` : "", preview.groups.staff > 0 ? `${preview.groups.staff} club staff or other adult${preview.groups.staff === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")}.
            {preview.leftOutCount > 0 ? ` ${people(preview.leftOutCount)} on the roster are left out because they unsubscribed or their address cannot get email.` : ""}
            {" "}Each person gets their own unsubscribe link.
            {chosen.length > 1 ? " Someone on more than one of these clubs gets one email." : ""}
          </p>
          {chosen.length > 1 && <p className={styles.help}>Clubs: {chosen.map((club) => club.name).join(", ")}.</p>}
          {chosen.length > 1 && (preview.emptyClubIds?.length ?? 0) > 0 && (
            <p className={styles.help}>No one to email in: {chosen.filter((club) => preview.emptyClubIds?.includes(club.id)).map((club) => club.name).join(", ")}.</p>
          )}
          <label className={styles.check}>
            <input checked={confirmed} disabled={busy !== null} onChange={(event) => setConfirmed(event.target.checked)} type="checkbox" />
            I have read the email and the Send Check, and I want it sent to these {people(preview.recipientCount)}{chosenClub ? ` in ${chosenClub}` : ""}.
          </label>
          <div>
            <button className="primary-button" disabled={!confirmed || dirty || busy !== null || disabled} onClick={() => void send()} type="button">{busy === "send" ? "Sending…" : `Send to ${people(preview.recipientCount)}`}</button>
          </div>
        </div>
      )}
      {dirty && <p className={styles.note} role="status">You changed the email after the last check. Save and check again before sending.</p>}
      {preview && none && <p className={styles.note} role="status">No one in that choice can get an email, so there is nothing to send.</p>}
      {blocked && <p className={styles.note} role="alert">Fix the items marked &ldquo;Fix before sending&rdquo; in the Send Check first. Nothing can be sent until they are fixed.</p>}
      {notice && <FormMessage message={notice.text} tone={notice.tone === "error" ? "error" : "success"} />}
    </div>
  );
}
