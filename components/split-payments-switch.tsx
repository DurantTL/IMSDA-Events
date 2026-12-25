"use client";

import { useState } from "react";
import { Banknote } from "lucide-react";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./youth-accounts-switch.module.css";

export type SplitPaymentsSwitchState = { enabled: boolean; setAt: string | null };

/** The shared payments switch (#118) on Platform settings. Saves at once; the server audits each change. */
export function SplitPaymentsSwitch({ initial }: { initial: SplitPaymentsSwitchState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/split-payments", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      setState({ enabled: body.enabled, setAt: body.setAt ?? null });
      setNotice(body.enabled ? "Shared payments are on." : "Shared payments are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="split-payments-switch-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><Banknote aria-hidden="true" size={14} /> Payments</p>
          <h2 id="split-payments-switch-heading">One payment for several registrations</h2>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={state.enabled} disabled={busy} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        <span>Shared payments are {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. When on, finance staff can record one check or cash payment across several registrations of an event on the Payments page. Turning it off stops new ones; recorded payments stay. A recorded payment cannot be edited or deleted, and there is no way here to fix a mistyped amount received or to record that left-over money was given back. Check the amount before recording; a share can only be refunded on its own registration.
      </p>
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
    </section>
  );
}
