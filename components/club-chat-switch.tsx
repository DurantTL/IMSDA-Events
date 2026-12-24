"use client";

import Link from "next/link";
import { useState } from "react";
import { MessagesSquare } from "lucide-react";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./youth-accounts-switch.module.css";

export type ClubChatSwitchState = { enabled: boolean; setAt: string | null; pushEnabled: boolean; teensEnabled: boolean };

/** The club groups switch on Platform settings. Saves at once; the server audits each change. */
export function ClubChatSwitch({ initial }: { initial: ClubChatSwitchState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function changePush(pushEnabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/club-chat", { pushEnabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { pushEnabled?: boolean; message?: string } | null;
      if (!response.ok || typeof body?.pushEnabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      const next = body.pushEnabled;
      setState((current) => ({ ...current, pushEnabled: next }));
      setNotice(next ? "Club group notifications are on." : "Club group notifications are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  async function changeTeens(teensEnabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/club-chat", { teensEnabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { teensEnabled?: boolean; message?: string } | null;
      if (!response.ok || typeof body?.teensEnabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      const next = body.teensEnabled;
      setState((current) => ({ ...current, teensEnabled: next }));
      setNotice(next ? "Teens in club groups are on." : "Teens in club groups are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/club-chat", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      const next = { enabled: body.enabled, setAt: body.setAt ?? null };
      setState((current) => ({ ...current, ...next }));
      setNotice(body.enabled ? "Club groups are on." : "Club groups are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="club-chat-switch-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><MessagesSquare aria-hidden="true" size={14} /> Clubs</p>
          <h2 id="club-chat-switch-heading">Club groups</h2>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={state.enabled} disabled={busy} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        <span>Club groups are {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. When on, Clubs Administrators can create groups and approve adult club leaders and staff who have passed screening (docs/CLUB-GROUP-CHAT.md).
      </p>
      <label className={styles.check}>
        <input checked={state.pushEnabled} disabled={busy || !state.enabled} onChange={(event) => void changePush(event.target.checked)} type="checkbox" />
        <span>Phone and browser notifications are {state.pushEnabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default, and works only while club groups is on. Each member chooses on each device. A notification says only that there is something new.
      </p>
      <label className={styles.check}>
        <input checked={state.teensEnabled} disabled={busy || !state.enabled} onChange={(event) => void changeTeens(event.target.checked)} type="checkbox" />
        <span>Teens in club groups are {state.teensEnabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default, and works only while club groups and youth accounts are on. Teens aged 13 to 17 need a parent&apos;s permission. Have the parent wording checked by a lawyer first (docs/CLUB-GROUP-CHAT.md).
      </p>
      {state.enabled && <p><Link className="secondary-button" href="/admin/clubs/groups">Manage club groups</Link></p>}
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
    </section>
  );
}
