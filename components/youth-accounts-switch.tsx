"use client";

import { useRef, useState } from "react";
import { Users } from "lucide-react";
import { useConfirm } from "@/components/use-confirm";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./youth-accounts-switch.module.css";

export type YouthAccountsSwitchState = {
  enabled: boolean;
  setAt: string | null;
  matched?: { accountId: string; name: string; email: string; clubName: string }[];
};

/**
 * The conference-wide youth accounts switch on Platform settings. Saves at once and the server audits each
 * change with the old and new value. Only a system administrator reaches this page; the route checks again.
 */
export function YouthAccountsSwitch({ initial }: { initial: YouthAccountsSwitchState }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const [matched, setMatched] = useState(initial.matched ?? []);
  const { confirm, confirmDialog } = useConfirm();

  async function clearMatch(row: { accountId: string; name: string }) {
    if (!(await confirm({ title: `${row.name} is not that child?`, body: <p>The youth limits come off this account for good. Only do this when you know it belongs to an adult.</p>, confirmLabel: "Remove the limits" }))) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/youth-accounts/matches", { accountId: row.accountId });
      if (!response.ok) throw new Error((response.body as { message?: string } | null)?.message ?? "The match could not be cleared.");
      setMatched((rows) => rows.filter((item) => item.accountId !== row.accountId));
      setNotice(`The limits are off ${row.name}'s account.`);
      // The pressed button is gone: keep the keyboard on the message about it.
      requestAnimationFrame(() => noticeRef.current?.focus());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The match could not be cleared.");
    } finally {
      setBusy(false);
    }
  }

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/youth-accounts", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      setState({ enabled: body.enabled, setAt: body.setAt ?? null });
      if (body.enabled) {
        const current = await fetch("/api/admin/platform-settings/youth-accounts", { cache: "no-store" });
        if (current.ok) setMatched(((await current.json()) as YouthAccountsSwitchState).matched ?? []);
      }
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
          <h2 id="youth-accounts-switch-heading">Youth accounts</h2>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={state.enabled} disabled={busy} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        <span>Youth accounts are {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. When on, a club director can give a Pathfinder or TLT aged 13 to 17 a code to make their own account, which works only after a parent approves it. Turning this off stops all youth accounts until it is on again.
      </p>
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {state.enabled && matched.length > 0 && (
        <>
          <h3 className={styles.matchedHeading}>Accounts limited because they match a roster child</h3>
          <ul className={styles.matched}>
            {matched.map((row) => (
              <li key={row.accountId}>
                <span><strong>{row.name}</strong> · {row.email} · {row.clubName}</span>
                <button aria-label={`Not this child: ${row.name}, ${row.email}`} className="secondary-button" disabled={busy} onClick={() => void clearMatch(row)} type="button">Not this child</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {confirmDialog}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" ref={noticeRef} role="status" tabIndex={-1}>{notice}</p>}
    </section>
  );
}
