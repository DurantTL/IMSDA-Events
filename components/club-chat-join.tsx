"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { submitJson } from "@/lib/submit-json";
import type { JoinChatAction } from "@/modules/club-chat/domain";
import type { ClubChatHome } from "@/modules/club-chat/requests";
import styles from "./club-chat.module.css";

/** Decline or removal notices, the usage agreement and requests to join, on the Groups page. */
export function ClubChatJoin({ home }: { home: ClubChatHome }) {
  const router = useRouter();
  const [agreed, setAgreed] = useState(home.accepted);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const { agreement, askable, notices } = home;
  const needsAgreement = !home.accepted && (home.member || askable.length > 0);
  const accepting = agreed || home.accepted;

  async function run(action: JoinChatAction, success: string) {
    setBusy(true);
    setError("");
    setDone("");
    const response = await submitJson("/api/attendee/club-chat", action);
    setBusy(false);
    if (!response.ok) setError(typeof response.body.message === "string" ? response.body.message : "That did not work. Try again.");
    else setDone(success);
    router.refresh();
  }

  return (
    <>
      {home.teen && !home.needsParent && (
        <section className={`${styles.card} ${styles.chat}`} aria-labelledby="club-chat-parent-link">
          <h2 id="club-chat-parent-link">Your parent&apos;s link</h2>
          <p className={styles.body}>Your parent can read your groups or withdraw permission from their private link.</p>
          <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy} onClick={() => void run({ action: "ASK_PARENT" }, "Sent. Ask your parent to check their email.")}>Email my parent the link again</button>
        </section>
      )}
      {home.needsParent && (
        <section className={`${styles.card} ${styles.chat}`} aria-labelledby="club-chat-parent">
          <h2 id="club-chat-parent">Ask your parent first</h2>
          <p className={styles.body}>A parent or guardian has to give permission before you can use club groups.</p>
          <button className={`primary-button ${styles.primary}`} type="button" disabled={busy} onClick={() => void run({ action: "ASK_PARENT" }, "Sent. Ask your parent to check their email.")}>Email my parent</button>
        </section>
      )}

      {notices.length > 0 && (
        <section className={`${styles.card} ${styles.chat}`} aria-labelledby="club-chat-notices">
          <h2 id="club-chat-notices">Decisions about your access</h2>
          {notices.map((notice, index) => (
            <p key={index} className={styles.body}>
              {notice.kind === "REMOVED"
                ? `Your access to ${notice.groupName ?? "a club group"} was ended by the conference.`
                : `Your request to join ${notice.groupName ?? "a club group"} was declined.`}
            </p>
          ))}
          <p className={styles.body}>{home.appealText}</p>
        </section>
      )}

      {agreement && (needsAgreement || askable.length > 0) && (
        <section className={`${styles.card} ${styles.chat}`} aria-labelledby="club-chat-agreement">
          <h2 id="club-chat-agreement">Usage agreement</h2>
          <p className={styles.body}>{agreement.body}</p>
          {home.accepted ? <p className={styles.fine}>You accepted this agreement.</p> : (
            <label className={styles.agree}>
              <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
              I accept this agreement
            </label>
          )}
          {needsAgreement && home.member && (
            <button className={`primary-button ${styles.primary}`} type="button" disabled={busy || !accepting} onClick={() => void run({ action: "ACCEPT_AGREEMENT", version: agreement.version }, "Agreement accepted.")}>Accept and open my groups</button>
          )}
        </section>
      )}

      {agreement && askable.length > 0 && (
        <section className={`${styles.card} ${styles.chat}`} aria-labelledby="club-chat-askable">
          <h2 id="club-chat-askable">Groups you can ask to join</h2>
          <ul className={styles.groups}>
            {askable.map((group) => (
              <li key={group.id} className={styles.send}>
                <div>
                  <p className={styles.body}><strong>{group.name}</strong></p>
                  {group.description && <p className={styles.fine}>{group.description}</p>}
                </div>
                {group.requested ? <p className={styles.fine}>Request sent. Conference staff will look at it.</p> : (
                  <button className={`secondary-button ${styles.pill}`} type="button" disabled={busy || !accepting} onClick={() => void run({ action: "REQUEST", groupId: group.id, version: agreement.version }, "Request sent.")}>Ask to join<span className="sr-only">{` ${group.name}`}</span></button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {/* Always in the page, so a new message is announced. */}
      <p className={styles.fine} role="status">{done}</p>
    </>
  );
}
