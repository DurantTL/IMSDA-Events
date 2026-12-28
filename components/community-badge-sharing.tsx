"use client";

import { useState } from "react";
import { savedMessage } from "@/components/form-message";
import styles from "./community-badge-sharing.module.css";

/** The account's own choice to show its badges to others. Off unless it turns it on. */
export function CommunityBadgeSharing({ showing }: { showing: boolean }) {
  // The box answers at once; a refusal puts it back.
  const [on, setOn] = useState(showing);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function choose(next: boolean) {
    if (busy) return;
    setOn(next);
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/attendee/community-points/sharing", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ showToOthers: next }) });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(typeof result.message === "string" ? result.message : "That could not be saved. Please try again.");
      }
      setMessage(savedMessage());
    } catch (caught) {
      setOn(!next);
      setError(caught instanceof Error ? caught.message : "That could not be saved. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.sharing}>
      <label className={styles.row}>
        <input aria-describedby="badge-sharing-help" aria-disabled={busy} checked={on} onChange={(event) => { void choose(event.target.checked); }} type="checkbox" />
        <span>Show my badges to others in event communities</span>
      </label>
      <p className={styles.help} id="badge-sharing-help">
        When this is on, people who already see your name in an event community or its “Who is coming” list also see your badges beside it. They never see your points or history. When it is off, nobody else sees your badges.
      </p>
      {busy && <p role="status">Saving…</p>}
      {!busy && message && <p className="auth-success" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
