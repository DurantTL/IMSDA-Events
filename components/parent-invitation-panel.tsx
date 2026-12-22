"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyApplicationLink } from "@/components/copy-application-link";
import type { InvitationPanel, InvitationState } from "@/modules/parent-signups/invitations";
import { submitJson } from "@/lib/submit-json";
import styles from "@/components/parent-signup.module.css";

/** The director's completion links (#485): pick a child, copy the private link and give it to their parent. */

const stateLabels: Record<InvitationState, string> = {
  INVITED: "Not opened yet",
  OPENED: "Opened",
  COMPLETED: "Sent in",
  EXPIRED: "Expired",
  REVOKED: "Cancelled",
  SUPERSEDED: "Replaced by a newer link",
};

export function ParentInvitationPanel({ organizationId, eventId, panel }: { organizationId: string; eventId: string; panel: InvitationPanel }) {
  const router = useRouter();
  const [child, setChild] = useState("");
  const [made, setMade] = useState<{ url: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/events/${encodeURIComponent(eventId)}/parent-invitations`;

  async function run(url: string, body: unknown, method: "POST" | "DELETE") {
    setBusy(true);
    setError("");
    const response = await submitJson(url, body, { method });
    setBusy(false);
    if (!response.ok) {
      setError(typeof response.body.message === "string" ? response.body.message : "That could not be saved.");
      return null;
    }
    router.refresh();
    return response.body;
  }

  async function make() {
    const chosen = panel.children.find((entry) => entry.id === child);
    if (!chosen) {
      setError("Choose a child.");
      return;
    }
    setMade(null);
    const body = await run(base, { rosterMemberId: chosen.id }, "POST");
    if (body && typeof body.url === "string") setMade({ url: body.url, name: chosen.name });
  }

  return (
    <section aria-labelledby="parent-invitations-heading" className={styles.card}>
      <h3 id="parent-invitations-heading">Ask a parent to finish one child&apos;s sign-up</h3>
      {panel.enabled ? (
        <>
          <p className={`field-help ${styles.help}`}>Make a private link for one child and give it to their parent. It works once, for this event. A new link replaces the old one.</p>
          <label className={styles.field}>
            Child
            <select onChange={(event) => setChild(event.target.value)} value={child}>
              <option value="">Choose a child…</option>
              {panel.children.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>
          <div className={styles.actions}>
            <button className="secondary-button" disabled={busy} onClick={() => void make()} type="button">Make link</button>
          </div>
          {made && (
            <div className="inline-notice success" role="status">
              <p>Link for <span translate="no">{made.name}</span>&apos;s parent. Copy it now; it is not shown again.</p>
              <CopyApplicationLink label="Copy link" noun="completion link" url={made.url} />
            </div>
          )}
        </>
      ) : (
        <p className={`field-help ${styles.help}`}>Turn on parent sign-up on the event page to make links.</p>
      )}
      {panel.invitations.length > 0 && (
        <ul className={styles.list}>
          {panel.invitations.map((invitation) => (
            <li className={styles.item} key={invitation.id}>
              <p className={styles.meta}>
                <strong translate="no">{invitation.childName}</strong> · {stateLabels[invitation.state]}
                {invitation.state === "INVITED" || invitation.state === "OPENED" ? ` · Works until ${invitation.expiresOn}` : ""}
              </p>
              {(invitation.state === "INVITED" || invitation.state === "OPENED") && (
                <div className={styles.actions}>
                  <button className="secondary-button" disabled={busy} onClick={() => void run(`${base}/${encodeURIComponent(invitation.id)}`, {}, "DELETE")} type="button">Cancel link</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="inline-notice warning" role="alert">{error}</p>}
    </section>
  );
}
