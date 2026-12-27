"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useUi } from "@/components/i18n/shared-words";
import type { AttendeeOnlineView } from "@/modules/online-sessions/attendee-view";
import styles from "@/components/online-sessions-card.module.css";

/**
 * The attendee's "Online sessions" card (#86), shared by the registration page and the event hub. No link is ever in the
 * page: pressing Join asks the server, which checks again and answers only an allowed request, and the browser goes there.
 * `disabledReason` shows the schedule without working buttons (staff preview).
 */
export function OnlineSessionsCard({ view, endpointBase, disabledReason }: {
  view: AttendeeOnlineView;
  endpointBase: string;
  disabledReason?: string;
}) {
  const router = useRouter();
  const { w, lang } = useUi();
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);

  // What shows was read when the page loaded: read it again when joining opens or closes and when the tab comes back.
  // The server still checks every click.
  useEffect(() => {
    const readAt = Date.parse(view.readAt);
    const next = Math.min(...view.sessions.flatMap((session) => session.changesAt.map((at) => Date.parse(at))).filter((at) => at > readAt));
    const timer = Number.isFinite(next)
      ? window.setTimeout(() => router.refresh(), // A few random seconds, so a whole audience does not ask at the same instant.
        Math.min(next - readAt + 1000 + Math.random() * 5000, 2_147_000_000))
      : undefined;
    const onVisible = () => { if (document.visibilityState === "visible") router.refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view, router]);

  async function open(sessionId: string, kind: "join" | "recording") {
    setBusy(`${sessionId}:${kind}`);
    setProblem(null);
    try {
      const response = await fetch(`${endpointBase}/${encodeURIComponent(sessionId)}`, {
        method: "POST",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const data = await response.json().catch(() => ({})) as { url?: string; message?: string };
      if (response.ok && data.url) {
        window.location.assign(data.url);
        return;
      }
      setProblem({ id: sessionId, text: data.message ?? w("The link could not be opened. Try again.") });
      if (response.status === 409) router.refresh();
    } catch {
      setProblem({ id: sessionId, text: w("The link could not be opened. Check your connection and try again.") });
    } finally {
      setBusy("");
    }
  }

  return (
    <section aria-labelledby="online-sessions-title" className="public-manage-card">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow" lang={lang()}>{view.formatLabel}</p>
        <h2 id="online-sessions-title">{w("Online sessions")}</h2>
      </div>
      {disabledReason && <p className={styles.note}>{disabledReason}</p>}
      {view.sessions.length === 0 ? (
        <p className={styles.note}>{w("The event team hasn't added any sessions yet. Check back closer to the event.")}</p>
      ) : (
        <ul className={styles.list}>
          {view.sessions.map((session) => (
            <li className={styles.session} key={session.id}>
              <h3 className={styles.title} lang={lang()}>{session.title}</h3>
              <p className={styles.note} lang={lang()}>{session.whenLabel}</p>
              {session.description && <p className={styles.note} lang={lang()}>{session.description}</p>}
              <div className={styles.actions}>
                {session.join.state === "OPEN" ? (
                  <button aria-busy={busy === `${session.id}:join` || undefined} className="primary-button" disabled={Boolean(disabledReason) || busy !== ""} onClick={() => open(session.id, "join")} type="button">
                    {w("Join")}<span className="sr-only" lang={lang()}> {session.title}</span>
                  </button>
                ) : (
                  <span className={styles.state} lang={lang()}>{session.join.label}</span>
                )}
                {session.recording && (
                  <button aria-busy={busy === `${session.id}:recording` || undefined} className="secondary-button" disabled={Boolean(disabledReason) || busy !== ""} onClick={() => open(session.id, "recording")} type="button">
                    <span lang={lang()}>{session.recording.label}</span><span className="sr-only" lang={lang()}>: {session.title}</span>
                  </button>
                )}
              </div>
              {problem?.id === session.id && <p className="inline-notice error" role="alert" lang={lang(problem.text)}>{problem.text}</p>}
            </li>
          ))}
        </ul>
      )}
      {view.fallbackInstructions && (
        <div className={styles.fallback}>
          <h3 className={styles.title}>{w("If the online session fails")}</h3>
          <p className={styles.fallbackText} lang={lang()}>{view.fallbackInstructions}</p>
        </div>
      )}
    </section>
  );
}
