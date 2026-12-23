"use client";

import Link from "next/link";
import { useState } from "react";
import { MessagesSquare } from "lucide-react";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./youth-accounts-switch.module.css";

export type ClubChatSwitchState = { enabled: boolean; setAt: string | null };

/** The club groups switch on Platform settings. Saves at once; the server audits each change. */
export function ClubChatSwitch({ initial }: { initial: ClubChatSwitchState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/club-chat", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      setState({ enabled: body.enabled, setAt: body.setAt ?? null });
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
          <h2 id="club-chat-switch-heading">Club groups (adults only)</h2>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={state.enabled} disabled={busy} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        <span>Club groups are {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. When on, Clubs Administrators can create groups and approve adult club leaders and staff who have passed screening (docs/CLUB-GROUP-CHAT.md).
      </p>
      {state.enabled && <p><Link className="secondary-button" href="/admin/clubs/groups">Manage club groups</Link></p>}
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
    </section>
  );
}
