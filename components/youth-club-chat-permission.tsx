"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/use-confirm";
import { submitJson } from "@/lib/submit-json";
import type { ParentChat } from "@/modules/club-chat/parent-access";
import styles from "./youth-account.module.css";

/** Club chat on the parent's private page: the separate permission, and links to read the child's groups. */
export function YouthClubChatPermission({ token, chat }: { token: string; chat: ParentChat }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(body: { action: "allow"; version: number } | { action: "withdraw" }) {
    setBusy(true);
    setError("");
    const response = await submitJson(`/api/public/youth-approval/${encodeURIComponent(token)}/club-chat`, body);
    setBusy(false);
    if (!response.ok) setError((response.body as { message?: string } | null)?.message ?? "That didn't work. Try again.");
    else {
      // Giving permission again takes a new tick.
      setAgreed(false);
      router.refresh();
    }
  }

  async function withdraw() {
    if (await confirm({ title: "Withdraw permission", body: <p>Your child is taken out of club groups at once. Messages already sent stay in the groups for up to one year.</p>, confirmLabel: "Withdraw permission", destructive: true })) await send({ action: "withdraw" });
  }

  return (
    <section className={`${styles.stack} ${styles.chat}`} aria-labelledby="parent-chat">
      <h2 id="parent-chat">Club group chat</h2>
      {chat.permitted ? (
        <>
          <p role="status">You have given permission.</p>
          {chat.open && (chat.groups.length === 0 ? <p>Your child is not in a group yet.</p> : (
            <ul className={styles.chatGroups}>
              {chat.groups.map((group) => (
                <li key={group.id}>
                  <Link className="secondary-button full-button" href={`/youth-approval/${encodeURIComponent(token)}/groups/${encodeURIComponent(group.id)}`} prefetch={false}>Read {group.name}</Link>
                </li>
              ))}
            </ul>
          ))}
          <button className="secondary-button full-button" type="button" disabled={busy} onClick={() => void withdraw()}>Withdraw permission</button>
        </>
      ) : (
        <>
          {chat.text.split("\n").map((line) => <p key={line}>{line}</p>)}
          <label className={styles.agree}>
            <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
            <span>I am the parent or guardian, and I give permission</span>
          </label>
          <button className="primary-button full-button" type="button" disabled={busy || !agreed} onClick={() => void send({ action: "allow", version: chat.version })}>Allow club chat</button>
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {confirmDialog}
    </section>
  );
}
