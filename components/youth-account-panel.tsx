"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { useConfirm } from "@/components/use-confirm";
import { paginate } from "@/lib/pagination";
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

/** A director or deputy's view of their teens' own accounts: codes, and each account's state. */
export function YouthAccountPanel({ organizationId, rows, signUpAddress }: { organizationId: string; rows: YouthPanelRow[]; signUpAddress: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  // Shown in the row that was acted on: on a long list a message at the end would be out of sight.
  const [result, setResult] = useState<{ tone: "success" | "error"; message: string; key: string; memberId?: string } | null>(null);
  const [page, setPage] = useState(1);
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
      setResult({ tone: "success", message: savedText[action], key, memberId: body.rosterMemberId });
      router.refresh();
    } catch (caught) {
      setResult({ tone: "error", message: notSavedMessage(caught instanceof Error ? caught.message : "Try again."), key, memberId: body.rosterMemberId });
    } finally {
      setBusy("");
    }
  }

  const slice = paginate(rows, page, 25);
  const rowKey = (row: YouthPanelRow) => row.account?.id ?? row.rosterMemberId!;
  // A row can go away with its action (a removed sign-up): then the message shows under the list.
  const resultRow = result && slice.items.find((row) => rowKey(row) === result.key || (!row.account && row.rosterMemberId === result.memberId));

  const button = (action: PanelAction, key: string, name: string, label: string, onClick: () => void) => (
    <button aria-busy={busy === `${action}:${key}` || undefined} className="secondary-button" disabled={Boolean(busy)} onClick={onClick} type="button">
      {busy === `${action}:${key}` ? "Saving…" : label}<span className="sr-only"> for {name}</span>
    </button>
  );

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="youth-accounts-heading">
      <div className="section-heading">
        <h2 id="youth-accounts-heading">Youth accounts</h2>
      </div>
      <p className={styles.note}>
        A Pathfinder or TLT aged 13 to 17 can have their own account. Give them a code and send them to the sign-up page below, on their own device. A parent approves the account.
      </p>
      <p className={styles.note}>
        Sign-up page: <strong>{signUpAddress}</strong>
      </p>
      <ul className={styles.list}>
        {slice.items.map((row) => {
          const key = rowKey(row);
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
                {!account && made && made.memberId === memberId && (
                  <span role="status">
                    <span className={styles.code} translate="no">{made.code}</span>
                    <span className={styles.note}> Shown once. It works for 7 days, one time.</span>
                  </span>
                )}
              </div>
              <div className={styles.actions}>
                {!account && !row.ageProblem && memberId && (
                  <>
                    {button("make-code", key, row.name, row.codeExpiresAt ? "Make a new code" : "Make a code", () => void send("make-code", key, { rosterMemberId: memberId }))}
                    {row.codeExpiresAt && button("cancel-code", key, row.name, "Cancel code", async () => {
                      if (!(await confirm({ title: `Cancel the code for ${row.name}`, body: <p>The code stops working. You can make a new one.</p>, confirmLabel: "Cancel the code", cancelLabel: "Keep the code", destructive: true }))) return;
                      await send("cancel-code", key, { rosterMemberId: memberId });
                    })}
                  </>
                )}
                {account && account.state !== "OFF" && button("switch-off", key, row.name, "Switch account off", async () => {
                  if (!(await confirm({ title: `Switch off the account of ${row.name}`, body: <p>They can&apos;t use it until a parent approves it again.</p>, confirmLabel: "Switch it off", destructive: true }))) return;
                  await send("switch-off", key, { youthAccountId: account.id });
                })}
                {account?.state === "OFF" && account.parentEmail && row.ageProblem !== "UNDER_13"
                  && button("restart", key, row.name, "Ask the parent again", () => void send("restart", key, { youthAccountId: account.id }))}
                {account?.removable && button("remove", key, row.name, "Remove sign-up", async () => {
                  if (!(await confirm({ title: `Remove the sign-up of ${row.name}`, body: <p>Their password is deleted and they have to sign up again with a new code.</p>, confirmLabel: "Remove the sign-up", destructive: true }))) return;
                  await send("remove", key, { youthAccountId: account.id });
                })}
              </div>
              {result && resultRow === row && <div className={styles.result}><FormMessage message={result.message} tone={result.tone} /></div>}
            </li>
          );
        })}
      </ul>
      <ListPager label="Youth accounts pages" noun="teens" nounOne="teen" onPage={(next) => { setPage(next); setResult(null); }} slice={slice} />
      {result && !resultRow && <FormMessage message={result.message} tone={result.tone} />}
      {confirmDialog}
    </section>
  );
}
