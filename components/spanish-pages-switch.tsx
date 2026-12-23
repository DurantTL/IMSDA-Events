"use client";

import { useState } from "react";
import { Languages } from "lucide-react";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./youth-accounts-switch.module.css";

export type SpanishPagesSwitchState = { enabled: boolean; setAt: string | null };

/** The Spanish pages switch (#2057) on Platform settings. Saves at once; the server audits each change. */
export function SpanishPagesSwitch({ initial }: { initial: SpanishPagesSwitchState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/spanish-pages", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      setState({ enabled: body.enabled, setAt: body.setAt ?? null });
      setNotice(body.enabled ? "Spanish pages are on." : "Spanish pages are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="spanish-pages-switch-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><Languages aria-hidden="true" size={14} /> Languages</p>
          <h2 id="spanish-pages-switch-heading">Spanish pages (draft wording)</h2>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={state.enabled} disabled={busy} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        <span>Spanish pages are {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. When on, visitors can choose Spanish on the sign-in pages and the account home. The Spanish wording is a machine draft: have a fluent speaker review it (docs/SPANISH-PAGES.md) before turning this on.
      </p>
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
    </section>
  );
}
