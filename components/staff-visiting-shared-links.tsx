"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CopyApplicationLink } from "@/components/copy-application-link";
import { useConfirm } from "@/components/use-confirm";
import styles from "@/components/staff-visiting-clubs.module.css";
import type { VisitingSharedLinkAction } from "@/modules/visiting-clubs/domain";
import type { VisitingSharedLinkRecord } from "@/modules/visiting-clubs/repository";

const done: Record<VisitingSharedLinkAction, string> = {
  on: "The sign-up link is on.",
  replace: "A new sign-up link was made. The old one no longer works.",
  off: "The sign-up link is off.",
};

/**
 * One shared sign-up link per club event (#2292): off until turned on, then copied and shared with many clubs.
 * The route decides who may use it.
 */
export function StaffVisitingSharedLinks({ links }: { links: VisitingSharedLinkRecord[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: "error" | "success" } | null>(null);
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  // The pressed button is disabled while saving and then replaced, so focus is put back by hand: on the row's new first
  // control once the refreshed row arrives, or on the notice when the change failed.
  const focusAfter = useRef<{ eventId: string; before: string | null } | "notice" | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  useEffect(() => {
    const target = focusAfter.current;
    if (!target || busy) return;
    if (target === "notice") noticeRef.current?.focus();
    else {
      const link = links.find((candidate) => candidate.eventId === target.eventId);
      if (link && link.url === target.before) return;
      rowRefs.current.get(target.eventId)?.querySelector("button")?.focus();
    }
    focusAfter.current = null;
  }, [busy, links]);

  async function change(link: VisitingSharedLinkRecord, action: VisitingSharedLinkAction) {
    if (action !== "on" && !(await askConfirm({
      title: `${action === "off" ? "Turn off" : "Replace"} the sign-up link for ${link.eventName} (starts ${link.startsOn})`,
      body: <p>The link you have shared stops working right away. Requests already sent stay in the list.</p>,
      confirmLabel: action === "off" ? "Turn the link off" : "Replace the link",
      destructive: true,
    }))) return;
    setBusy(true);
    setMessage(null);
    focusAfter.current = null;
    try {
      const response = await fetch("/api/admin/visiting-clubs/shared-link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ eventId: link.eventId, action }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "The link could not be changed.");
      setMessage({ text: done[action], tone: "success" });
      focusAfter.current = { eventId: link.eventId, before: link.url };
      router.refresh();
    } catch (caught) {
      setMessage({ text: caught instanceof Error ? caught.message : "The link could not be changed.", tone: "error" });
      focusAfter.current = "notice";
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="visiting-shared-title" className="panel">
      {confirmDialog}
      <div className="section-heading"><div><h2 id="visiting-shared-title">Shared sign-up link</h2></div></div>
      <p className={styles.help}>
        One link per event to share with many visiting clubs. Each director signs in and asks for their club, and you approve each request. The link by itself gives no access.
      </p>
      {message && <p className={`inline-notice ${message.tone}`} ref={noticeRef} role="status" tabIndex={-1}>{message.text}</p>}
      {links.length === 0 ? (
        <p className="report-empty">No club events are open for visiting clubs right now. An event must be published, open to clubs, billed to the church or club, and not over yet. Ask the event administrator to set that up, then come back here.</p>
      ) : (
        <ul className={styles.list}>
          {links.map((link) => (
            <li className={styles.requestRow} data-shared-link={link.eventId} key={link.eventId} ref={(node) => { if (node) rowRefs.current.set(link.eventId, node); else rowRefs.current.delete(link.eventId); }}>
              <div className={styles.cardHead}>
                <span className={styles.rowText}>
                  <strong translate="no">{link.eventName}</strong>
                  <small>Starts {link.startsOn}</small>
                </span>
                <span className={`status-chip ${link.url ? "green" : "neutral"}`}>{link.url ? "On" : "Off"}</span>
              </div>
              {link.url ? (
                <>
                  <div className={styles.sharedUrl}>
                    <CopyApplicationLink key={link.url} label="Copy link" noun="sign-up link" url={link.url} />
                  </div>
                  <div className={styles.actions}>
                    <button className="secondary-button" disabled={busy} onClick={() => void change(link, "replace")} type="button">Replace link<span className="sr-only">{` for ${link.eventName}, starts ${link.startsOn}`}</span></button>
                    <button className="secondary-button" disabled={busy} onClick={() => void change(link, "off")} type="button">Turn off<span className="sr-only">{` the link for ${link.eventName}, starts ${link.startsOn}`}</span></button>
                  </div>
                </>
              ) : (
                <div className={styles.actions}>
                  <button className="primary-button" disabled={busy} onClick={() => void change(link, "on")} type="button">Turn on link<span className="sr-only">{` for ${link.eventName}, starts ${link.startsOn}`}</span></button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
