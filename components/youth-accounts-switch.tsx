"use client";

import { useState } from "react";
import { Users } from "lucide-react";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./youth-accounts-switch.module.css";

export type YouthAccountsSwitchState = { enabled: boolean; setAt: string | null };

/**
 * The conference-wide youth accounts switch on Platform settings. Saves at once and the server audits each
 * change with the old and new value. Only a system administrator reaches this page; the route checks again.
 */
export function YouthAccountsSwitch({ initial }: { initial: YouthAccountsSwitchState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/youth-accounts", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      setState({ enabled: body.enabled, setAt: body.setAt ?? null });
      setNotice(body.enabled ? "Youth accounts are on." : "Youth accounts are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="youth-accounts-switch-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><Users aria-hidden="true" size={14} /> Young members</p>
          <h2 id="youth-accounts-switch-heading">TLT youth accounts</h2>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={state.enabled} disabled={busy} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        <span>Youth accounts are {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. When on, a club director can give a TLT aged 13 to 17 a code to make their own account, which works only after a parent approves it. Turning this off stops all youth accounts until it is on again.
      </p>
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
    </section>
  );
}
