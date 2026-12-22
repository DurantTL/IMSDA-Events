"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CopyApplicationLink } from "@/components/copy-application-link";
import { ListPager } from "@/components/list-pager";
import { useConfirm } from "@/components/use-confirm";
import { paginate } from "@/lib/pagination";
import { formatCalendarDate } from "@/modules/club-registrations/domain";
import type { InvitationPanel, InvitationState } from "@/modules/parent-signups/invitations";
import { submitJson } from "@/lib/submit-json";
import styles from "@/components/parent-signup.module.css";

/** The director's completion links (#485): pick a child, copy the private link and give it to their parent. */

const stateChips: Record<InvitationState, { label: string; tone: string; detail: string }> = {
  INVITED: { label: "Active", tone: "gold", detail: "Not opened yet" },
  OPENED: { label: "Active", tone: "gold", detail: "Opened" },
  COMPLETED: { label: "Completed", tone: "green", detail: "" },
  EXPIRED: { label: "Expired", tone: "neutral", detail: "" },
  REVOKED: { label: "Cancelled", tone: "neutral", detail: "" },
  SUPERSEDED: { label: "Cancelled", tone: "neutral", detail: "Replaced by a newer link" },
};

export function ParentInvitationPanel({ organizationId, eventId, panel }: { organizationId: string; eventId: string; panel: InvitationPanel }) {
  const router = useRouter();
  const [child, setChild] = useState("");
  const [made, setMade] = useState<{ url: string; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const { confirm, confirmDialog } = useConfirm();
  // Set order: newest first.
  const slice = paginate(panel.invitations, page, 25);
  const [error, setError] = useState("");
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/events/${encodeURIComponent(eventId)}/parent-invitations`;

  async function run(url: string, body: unknown, method: "POST" | "DELETE", working: string) {
    setBusy(working);
    setError("");
    const response = await submitJson(url, body, { method });
    setBusy(null);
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
    const body = await run(base, { rosterMemberId: chosen.id }, "POST", "make");
    if (body && typeof body.url === "string") setMade({ url: body.url, name: chosen.name });
  }

  async function cancel(invitation: InvitationPanel["invitations"][number]) {
    if (!(await confirm({
      title: `Cancel ${invitation.childName}'s completion link`,
      body: "The parent can no longer use it. You can make a new link any time.",
      confirmLabel: "Cancel link",
      cancelLabel: "Keep link",
      destructive: true,
    }))) return;
    if (await run(`${base}/${encodeURIComponent(invitation.id)}`, {}, "DELETE", invitation.id)) {
      // The box above may hold the link just cancelled: nothing left to copy.
      setMade((current) => (current?.name === invitation.childName ? null : current));
    }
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
            <button className="secondary-button" disabled={busy !== null} onClick={() => void make()} type="button">{busy === "make" ? "Saving…" : "Make link"}</button>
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
        <>
          <ul className={styles.list}>
            {slice.items.map((invitation) => {
              const chip = stateChips[invitation.state];
              const open = invitation.state === "INVITED" || invitation.state === "OPENED";
              return (
                <li className={styles.item} key={invitation.id}>
                  <p className={styles.meta}>
                    <strong translate="no">{invitation.childName}</strong> <span className={`status-chip ${chip.tone}`}>{chip.label}</span>
                    {chip.detail ? ` ${chip.detail}` : ""}
                    {open ? ` · Works until ${formatCalendarDate(invitation.expiresOn)}` : ""}
                  </p>
                  {open && (
                    <div className={styles.actions}>
                      <button className="secondary-button" disabled={busy !== null} onClick={() => void cancel(invitation)} type="button">{busy === invitation.id ? "Saving…" : "Cancel link"}</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <ListPager label="Completion link pages" noun="links" nounOne="link" onPage={setPage} slice={slice} />
        </>
      )}
      {error && <p className="inline-notice warning" role="alert">{error}</p>}
      {confirmDialog}
    </section>
  );
}
