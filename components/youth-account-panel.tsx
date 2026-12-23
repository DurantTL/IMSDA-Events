"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { submitJson } from "@/lib/submit-json";
import { youthAgeProblemText, type YouthState } from "@/modules/youth-accounts/domain";
import type { YouthPanelRow } from "@/modules/youth-accounts/director";
import styles from "./youth-account.module.css";

const stateText: Record<YouthState, string> = {
  WAITING: "Account waiting for a parent",
  ACTIVE: "Account active",
  OFF: "Account off",
};

type PanelAction = "make-code" | "cancel-code" | "switch-off" | "restart" | "remove";

const savedText: Record<PanelAction, string> = {
  "make-code": savedMessage("Write the code down now."),
  "cancel-code": savedMessage("The code no longer works."),
  "switch-off": savedMessage("The account is off."),
  restart: savedMessage("The parent has been emailed."),
  remove: savedMessage("The sign-up was removed."),
};

/** A director or deputy's view of their TLTs' own accounts: codes, and each account's state. */
export function YouthAccountPanel({ organizationId, rows }: { organizationId: string; rows: YouthPanelRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [made, setMade] = useState<{ memberId: string; code: string } | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  async function send(action: PanelAction, key: string, body: Record<string, string>) {
    if (busy) return;
    setBusy(`${action}:${key}`);
    setResult(null);
    try {
      const response = await submitJson(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/youth-accounts`, { action, ...body });
      const answer = response.body as { code?: string; message?: string } | null;
      if (!response.ok) throw new Error(answer?.message ?? "That didn't work. Try again.");
      setMade(answer?.code ? { memberId: body.rosterMemberId, code: answer.code } : null);
      setResult({ tone: "success", message: savedText[action] });
      router.refresh();
    } catch (caught) {
      setResult({ tone: "error", message: notSavedMessage(caught instanceof Error ? caught.message : "Try again.") });
    } finally {
      setBusy("");
    }
  }

  const button = (action: PanelAction, key: string, label: string, onClick: () => void) => (
    <button aria-busy={busy === `${action}:${key}` || undefined} className="secondary-button" disabled={Boolean(busy)} onClick={onClick} type="button">
      {busy === `${action}:${key}` ? "Saving…" : label}
    </button>
  );

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="youth-accounts-heading">
      <div className="section-heading">
        <h2 id="youth-accounts-heading">TLT accounts</h2>
      </div>
      <p className={styles.note}>
        A TLT aged 13 to 17 can have their own account. Give them a code to use on the page below. A parent approves the account.
      </p>
      <p className={styles.note}>
        <Link className="empty-state-link" href="/account/youth-join">Create your TLT account</Link>
      </p>
      <ul className={styles.list}>
        {rows.map((row) => {
          const key = row.account?.id ?? row.rosterMemberId!;
          const account = row.account;
          const memberId = row.rosterMemberId;
          return (
            <li className={styles.row} key={key}>
              <div className={styles.who}>
                <span className={styles.name} translate="no">{row.name}</span>
                <span className={styles.note}>
                  {account ? stateText[account.state]
                    : row.ageProblem === "NO_BIRTH_DATE" ? "To give a code, edit this person on the roster and add their birth date."
                    : row.ageProblem ? youthAgeProblemText[row.ageProblem]
                    : row.codeExpiresAt ? "Code not used yet" : "No account"}
                </span>
                {account?.parentEmail && (
                  <span className={styles.note}>Parent email: <span translate="no">{account.parentEmail}</span></span>
                )}
                {account?.parentEmailMismatch && (
                  <span className="inline-notice error">This is not a parent or guardian email on your roster. Check it with the family.</span>
                )}
                {account && !account.emailConfirmed && <span className={styles.note}>Their own email is not confirmed yet.</span>}
                {account && row.ageProblem === "UNDER_13" && <span className={styles.note}>Under 13: the account is held.</span>}
                {made && made.memberId === memberId && (
                  <span role="status">
                    <span className={styles.code} translate="no">{made.code}</span>
                    <span className={styles.note}> Shown once. It works for 7 days, one time.</span>
                  </span>
                )}
              </div>
              <div className={styles.actions}>
                {!account && !row.ageProblem && memberId && (
                  <>
                    {button("make-code", key, row.codeExpiresAt ? "Make a new code" : "Make a code", () => void send("make-code", key, { rosterMemberId: memberId }))}
                    {row.codeExpiresAt && button("cancel-code", key, "Cancel code", async () => {
                      if (!(await confirm({ title: `Cancel the code for ${row.name}`, body: <p>The code stops working. You can make a new one.</p>, confirmLabel: "Cancel the code", cancelLabel: "Keep the code", destructive: true }))) return;
                      await send("cancel-code", key, { rosterMemberId: memberId });
                    })}
                  </>
                )}
                {account && account.state !== "OFF" && button("switch-off", key, "Switch account off", async () => {
                  if (!(await confirm({ title: `Switch off the account of ${row.name}`, body: <p>They can&apos;t use it until a parent approves it again.</p>, confirmLabel: "Switch it off", destructive: true }))) return;
                  await send("switch-off", key, { youthAccountId: account.id });
                })}
                {account?.state === "OFF" && account.parentEmail && row.ageProblem !== "UNDER_13"
                  && button("restart", key, "Ask the parent again", () => void send("restart", key, { youthAccountId: account.id }))}
                {account && !account.everApproved && !account.declined && button("remove", key, "Remove sign-up", async () => {
                  if (!(await confirm({ title: `Remove the sign-up of ${row.name}`, body: <p>Their password is deleted and they have to sign up again with a new code.</p>, confirmLabel: "Remove the sign-up", destructive: true }))) return;
                  await send("remove", key, { youthAccountId: account.id });
                })}
              </div>
            </li>
          );
        })}
      </ul>
      {result && <FormMessage message={result.message} tone={result.tone} />}
      {confirmDialog}
    </section>
  );
}
