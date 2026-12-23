"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { submitJson } from "@/lib/submit-json";
import { youthAgeProblemText, type YouthState } from "@/modules/youth-accounts/domain";
import type { YouthPanelRow } from "@/modules/youth-accounts/director";
import styles from "./youth-account.module.css";

const stateText: Record<YouthState, string> = {
  WAITING: "Account waiting for a parent",
  ACTIVE: "Account active",
  OFF: "Account off",
};

/** A director or deputy's view of their TLTs' own accounts: make or cancel a code, or switch an account off. */
export function YouthAccountPanel({ organizationId, rows }: { organizationId: string; rows: YouthPanelRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ memberId: string; code: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  async function send(body: Record<string, string>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await submitJson(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/youth-accounts`, body);
      const result = response.body as { code?: string; message?: string } | null;
      if (!response.ok) throw new Error(result?.message ?? "That didn't work. Try again.");
      setMade(result?.code ? { memberId: body.rosterMemberId, code: result.code } : null);
      setConfirming(null);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="youth-accounts-heading">
      <div className="section-heading">
        <h2 id="youth-accounts-heading">TLT accounts</h2>
      </div>
      <p className={styles.note}>
        A TLT aged 13 to 17 can have their own account. Give them a code; they use it at Create an account, and a parent approves it.
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <ul className={styles.list}>
        {rows.map((row) => {
          const key = row.account?.id ?? row.rosterMemberId!;
          return (
            <li className={styles.row} key={key}>
              <div className={styles.who}>
                <span className={styles.name} translate="no">{row.name}</span>
                <span className={styles.note}>
                  {row.account ? stateText[row.account.state]
                    : row.ageProblem ? youthAgeProblemText[row.ageProblem]
                    : row.codeExpiresAt ? "Code not used yet" : "No account"}
                </span>
                {row.account?.parentEmail && (
                  <span className={styles.note}>Parent email: <span translate="no">{row.account.parentEmail}</span></span>
                )}
                {row.account?.parentEmailMismatch && (
                  <span className="inline-notice error">This is not a parent or guardian email on your roster. Check it with the family.</span>
                )}
                {row.account && !row.account.emailConfirmed && <span className={styles.note}>Their own email is not confirmed yet.</span>}
                {row.account && row.ageProblem === "UNDER_13" && <span className={styles.note}>Under 13: the account is held.</span>}
                {made && made.memberId === row.rosterMemberId && (
                  <span role="status">
                    <span className={styles.code} translate="no">{made.code}</span>
                    <span className={styles.note}> Shown once. It works for 7 days, one time.</span>
                  </span>
                )}
              </div>
              <div className={styles.actions}>
                {!row.account && !row.ageProblem && row.rosterMemberId && (
                  <>
                    <button className="secondary-button" disabled={busy} onClick={() => void send({ action: "make-code", rosterMemberId: row.rosterMemberId! })} type="button">
                      {row.codeExpiresAt ? "Make a new code" : "Make a code"}
                    </button>
                    {row.codeExpiresAt && (
                      <button className="secondary-button" disabled={busy} onClick={() => void send({ action: "cancel-code", rosterMemberId: row.rosterMemberId! })} type="button">
                        Cancel code
                      </button>
                    )}
                  </>
                )}
                {row.account && row.account.state !== "OFF" && (
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => (confirming === key ? void send({ action: "switch-off", youthAccountId: row.account!.id }) : setConfirming(key))}
                    type="button"
                  >
                    {confirming === key ? "Confirm: switch off" : "Switch account off"}
                  </button>
                )}
                {row.account?.state === "OFF" && row.account.parentEmail && row.ageProblem !== "UNDER_13" && (
                  <button className="secondary-button" disabled={busy} onClick={() => void send({ action: "restart", youthAccountId: row.account!.id })} type="button">
                    Ask the parent again
                  </button>
                )}
                {row.account && !row.account.everApproved && !row.account.declined && (
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => (confirming === `remove:${key}` ? void send({ action: "remove", youthAccountId: row.account!.id }) : setConfirming(`remove:${key}`))}
                    type="button"
                  >
                    {confirming === `remove:${key}` ? "Confirm: remove, their password is deleted" : "Remove sign-up"}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
