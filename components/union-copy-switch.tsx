"use client";

import { useState } from "react";
import { Landmark } from "lucide-react";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./youth-accounts-switch.module.css";

export type UnionCopySwitchState = { enabled: boolean; setAt: string | null };

/** The union's copy switch (#2365) on Platform settings. Saves at once; the server audits each change. */
export function UnionCopySwitch({ initial }: { initial: UnionCopySwitchState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/union-copy", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      setState({ enabled: body.enabled, setAt: body.setAt ?? null });
      setNotice(body.enabled ? "This is a union's copy." : "This is not a union's copy.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="union-copy-switch-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><Landmark aria-hidden="true" size={14} /> Organization</p>
          <h2 id="union-copy-switch-heading">Union&apos;s copy</h2>
        </div>
      </div>
      <label className={styles.check}>
        {/* Not `disabled` while saving: that would drop keyboard focus. */}
        <input aria-disabled={busy} checked={state.enabled} onChange={(event) => { if (!busy) void change(event.target.checked); }} type="checkbox" />
        <span>This copy belongs to a union: {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. Turn it on only when a union runs this copy of the app. It adds the Union Admin role: someone who creates events, is Event Admin on every event and works as a Clubs Administrator. When off, the role is not offered and does nothing.
      </p>
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
    </section>
  );
}
