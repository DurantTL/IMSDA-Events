"use client";

import Link from "next/link";
import { useState } from "react";
import { CopyApplicationLink } from "@/components/copy-application-link";
import { useConfirm } from "@/components/use-confirm";
import type { ParentIntakeView } from "@/modules/parent-signups/intake";
import { submitJson } from "@/lib/submit-json";
import styles from "@/components/parent-signup.module.css";

/** The director's switch for parent sign-up on one event (#485), with the link, key and QR code to hand out. */
export function ParentSignupDirectorCard({ organizationId, eventId, initialIntake, waiting }: {
  organizationId: string;
  eventId: string;
  initialIntake: ParentIntakeView;
  waiting: number;
}) {
  const [intake, setIntake] = useState(initialIntake);
  const [busy, setBusy] = useState<"ENABLE" | "DISABLE" | "NEW_LINK" | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const [error, setError] = useState("");

  async function change(action: "ENABLE" | "DISABLE" | "NEW_LINK") {
    if (action === "NEW_LINK" && !(await confirm({
      title: "Make a new link and key",
      body: "The old link, key and any completion links stop working. Sign-ups already sent in stay.",
      confirmLabel: "Make new link and key",
      cancelLabel: "Keep the old ones",
      destructive: true,
    }))) return;
    if (action === "DISABLE" && !(await confirm({
      title: "Turn off parent sign-up",
      body: "The link, key and any completion links stop working. Sign-ups already sent in stay.",
      confirmLabel: "Turn off parent sign-up",
      cancelLabel: "Keep it on",
      destructive: true,
    }))) return;
    setBusy(action);
    setError("");
    const response = await submitJson(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/events/${encodeURIComponent(eventId)}/parent-signups`, { action });
    setBusy(null);
    if (!response.ok) {
      setError(typeof response.body.message === "string" ? response.body.message : "That could not be saved.");
      return;
    }
    setIntake(response.body.intake as ParentIntakeView);
  }

  return (
    <section aria-labelledby="parent-signup-heading" className={`public-manage-card ${styles.card}`}>
      <h3 id="parent-signup-heading">Parent sign-up</h3>
      <p className={`field-help ${styles.help}`}>
        Let parents send in their own child for this event. Nothing holds a seat or is billed until you approve it.
      </p>
      {intake.enabled && !intake.unreadable && (
        <>
          <dl className={styles.share}>
            <div><dt>Link for parents</dt><dd translate="no">{intake.url}</dd></div>
            <div><dt>Registration key</dt><dd className={styles.key} translate="no">{intake.key}</dd></div>
          </dl>
          <div className={styles.actions}>
            <CopyApplicationLink label="Copy link" noun="sign-up link" showAddress={false} url={intake.url} />
          </div>
          <svg aria-label="QR code for the parent sign-up link" className={styles.qr} role="img" shapeRendering="crispEdges" viewBox={`0 0 ${intake.qr.size} ${intake.qr.size}`}>
            <path d={intake.qr.path} fill="currentColor" />
          </svg>
        </>
      )}
      {intake.enabled && intake.unreadable && <p className="inline-notice warning">The link and key can&apos;t be shown. Make new ones.</p>}
      <div className={styles.actions}>
        {intake.enabled ? (
          <>
            <button className="secondary-button" disabled={busy !== null} onClick={() => void change("NEW_LINK")} type="button">{busy === "NEW_LINK" ? "Saving…" : "Make a new link and key"}</button>
            <button className="secondary-button" disabled={busy !== null} onClick={() => void change("DISABLE")} type="button">{busy === "DISABLE" ? "Saving…" : "Turn off parent sign-up"}</button>
          </>
        ) : (
          <button className="secondary-button" disabled={busy !== null} onClick={() => void change("ENABLE")} type="button">{busy === "ENABLE" ? "Saving…" : "Turn on parent sign-up"}</button>
        )}
        <Link className="text-button" href={`/account/clubs/${organizationId}/events/${eventId}/parent-signups`}>
          Review sign-ups{waiting > 0 ? ` (${waiting} waiting)` : ""}
        </Link>
      </div>
      {error && <p className="inline-notice warning" role="alert">{error}</p>}
      {confirmDialog}
    </section>
  );
}
