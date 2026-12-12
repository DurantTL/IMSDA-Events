"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { CHURCH_MAX } from "@/modules/constituency-session/shared";
import { MEMBER_COUNT_MAX } from "@/modules/constituency-session/church-shared";
import styles from "@/components/constituency-church.module.css";

const memberProblem = `Enter a whole number of members from 0 to ${MEMBER_COUNT_MAX.toLocaleString("en-US")}, or leave it blank.`;

/** One church's number of members, saved on its own (#2047, slice 4). The server checks it again and refuses anyone who is not a system administrator. */
export function ConstituencyMemberForm({ eventId, churchName, memberCount }: { eventId: string; churchName: string; memberCount: number | null }) {
  const router = useRouter();
  const initial = memberCount === null ? "" : String(memberCount);
  const [value, setValue] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const inputId = `members-${churchName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60)}`;
  useUnsavedChangesGuard(value !== saved && !busy, "A church's number of members has not been saved. Leave this page and discard it?");

  async function save(event: FormEvent) {
    event.preventDefault();
    setError("");
    setMessage(null);
    if (value.trim() !== "" && !/^\d{1,6}$/.test(value.trim())) {
      setError(memberProblem);
      return;
    }
    setBusy(true);
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/churches`, { churchName, memberCount: value.trim() === "" ? null : Number(value.trim()) }, { method: "PUT", fallbackMessage: "The number of members could not be saved." });
    setBusy(false);
    if (!result.ok) {
      const reason = String(result.body.message ?? "Try Save again.");
      if (result.body.field === "memberCount") setError(reason);
      else setMessage({ tone: "error", text: notSavedMessage(reason) });
      return;
    }
    setSaved(value.trim());
    setValue(value.trim());
    setMessage({ tone: "success", text: savedMessage() });
    router.refresh();
  }

  return (
    <form className={styles.rowActions} noValidate onSubmit={save}>
      <label className={styles.memberField} htmlFor={inputId}>Members<span className="sr-only"> of {churchName}</span>
        <input aria-describedby={error ? `${inputId}-error` : undefined} aria-invalid={error ? true : undefined} autoComplete="off" disabled={busy} id={inputId} inputMode="numeric" maxLength={6} onChange={(event) => { setValue(event.target.value); setError(""); }} value={value} />
      </label>
      {error && <small className="field-error-message" id={`${inputId}-error`}>{error}</small>}
      <button className="secondary-button" disabled={busy || value.trim() === saved} type="submit">{busy ? "Saving…" : "Save members"}<span className="sr-only"> for {churchName}</span></button>
      {message && <FormMessage message={message.text} tone={message.tone} />}
    </form>
  );
}

/**
 * Makes, replaces or turns off a church's private link. The link is shown once, here, because only a hash of it is kept: the
 * office copies it and sends it to the church's contact itself. Nothing is emailed from this page.
 */
export function ConstituencyLinkActions({ eventId, churchName, linkActive }: { eventId: string; churchName: string; linkActive: boolean }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const url = `/api/events/${encodeURIComponent(eventId)}/constituency/churches/link`;

  async function issue() {
    if (linkActive && !(await confirm({ title: `Replace the link for ${churchName}`, body: "The link the church has now stops working at once. Anything the church already sent stays.", confirmLabel: `Replace the link for ${churchName}`, destructive: true }))) return;
    setBusy(true);
    setMessage(null);
    setCopied(false);
    const result = await submitJson(url, { churchName, action: "ISSUE" }, { method: "POST", fallbackMessage: "The link could not be made." });
    setBusy(false);
    if (!result.ok) {
      setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
      return;
    }
    setLink(`${window.location.origin}${String(result.body.path)}`);
    setMessage({ tone: "success", text: savedMessage("Copy the link now: it is shown only this once.") });
    router.refresh();
  }

  async function turnOff() {
    if (!(await confirm({ title: `Turn off the link for ${churchName}`, body: "The church can no longer open its form. Anything it already sent stays, and you can make a new link later.", confirmLabel: `Turn off the link for ${churchName}`, destructive: true }))) return;
    setBusy(true);
    setMessage(null);
    const result = await submitJson(url, { churchName, action: "TURN_OFF" }, { method: "POST", fallbackMessage: "The link could not be turned off." });
    setBusy(false);
    if (!result.ok) {
      setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
      return;
    }
    setLink("");
    setMessage({ tone: "success", text: savedMessage("The link is off.") });
    router.refresh();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
      setMessage({ tone: "error", text: "The link could not be copied. Select it and copy it by hand." });
    }
  }

  return (
    <div className={styles.rowActions}>
      <div className={styles.row}>
        <button className="secondary-button" disabled={busy} onClick={() => void issue()} type="button">{linkActive ? "Replace link" : "Make link"}<span className="sr-only"> for {churchName}</span></button>
        {linkActive && <button className="secondary-button" disabled={busy} onClick={() => void turnOff()} type="button">Turn off<span className="sr-only"> the link for {churchName}</span></button>}
      </div>
      {link && (
        <div className={styles.linkBox}>
          <p className={styles.linkValue} data-testid="constituency-church-link" translate="no">{link}</p>
          <div className={styles.row}>
            <button className="secondary-button" onClick={() => void copy()} type="button">{copied ? "Copied" : "Copy link"}</button>
          </div>
          <p className={styles.note}>Send it to the church&apos;s own contact. It is not emailed from here.</p>
        </div>
      )}
      {message && <FormMessage message={message.text} tone={message.tone} />}
      {confirmDialog}
    </div>
  );
}

/** Adds a church to the setup list by choosing or typing its name, with its number of members. */
export function ConstituencyAddChurch({ eventId, choices }: { eventId: string; choices: string[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [members, setMembers] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ name?: string; members?: string }>({});
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  useUnsavedChangesGuard((name.trim() !== "" || members.trim() !== "") && !busy, "A church has not been added yet. Leave this page and discard it?");

  async function save(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    const next: { name?: string; members?: string } = {};
    if (name.trim() === "") next.name = "Choose or type a church.";
    if (members.trim() !== "" && !/^\d{1,6}$/.test(members.trim())) next.members = memberProblem;
    setErrors(next);
    if (next.name || next.members) return;
    setBusy(true);
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/churches`, { churchName: name, memberCount: members.trim() === "" ? null : Number(members.trim()) }, { method: "PUT", fallbackMessage: "The church could not be added." });
    setBusy(false);
    if (!result.ok) {
      const reason = String(result.body.message ?? "Try Add church again.");
      if (result.body.field === "churchName") setErrors({ name: reason });
      else if (result.body.field === "memberCount") setErrors({ members: reason });
      else setMessage({ tone: "error", text: notSavedMessage(reason) });
      return;
    }
    setName("");
    setMembers("");
    setMessage({ tone: "success", text: savedMessage("The church is on the list below.") });
    router.refresh();
  }

  return (
    <form className={`panel ${styles.stack}`} noValidate onSubmit={save}>
      <h2>Add a church</h2>
      <p className={styles.note}>Churches with a delegate on the list are shown already. Add one that is not, to give it a link before any delegate is imported.</p>
      <div className={styles.formGrid}>
        <label className={styles.field} htmlFor="add-church-name">Church
          <input aria-describedby={errors.name ? "add-church-name-error" : undefined} aria-invalid={errors.name ? true : undefined} autoComplete="off" disabled={busy} id="add-church-name" list="add-church-choices" maxLength={CHURCH_MAX} onChange={(event) => { setName(event.target.value); setErrors((current) => ({ ...current, name: undefined })); }} value={name} />
          <datalist id="add-church-choices">{choices.map((choice) => <option key={choice} value={choice} />)}</datalist>
          {errors.name && <small className="field-error-message" id="add-church-name-error">{errors.name}</small>}
        </label>
        <label className={styles.field} htmlFor="add-church-members">Members (optional)
          <input aria-describedby={errors.members ? "add-church-members-error" : undefined} aria-invalid={errors.members ? true : undefined} autoComplete="off" disabled={busy} id="add-church-members" inputMode="numeric" maxLength={6} onChange={(event) => { setMembers(event.target.value); setErrors((current) => ({ ...current, members: undefined })); }} value={members} />
          {errors.members && <small className="field-error-message" id="add-church-members-error">{errors.members}</small>}
        </label>
      </div>
      <div className={styles.row}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Adding…" : "Add church"}</button>
      </div>
      {message && <FormMessage message={message.text} tone={message.tone} />}
    </form>
  );
}
