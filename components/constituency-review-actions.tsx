"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { submitJson } from "@/lib/submit-json";
import styles from "@/components/constituency-church.module.css";

export type MatchChoice = { id: string; label: string };

/**
 * The secretary's office settles one church submission (#2047, slice 4). With no match: add or decline. With a match for review:
 * the office says whether it is the same person (keep the list's row, or update it) or a different person (add), or declines.
 * Nothing is merged unless one of the "same person" buttons is pressed. The server works the matches out again and refuses
 * anyone who is not a system administrator.
 */
export function ConstituencyReviewActions({ eventId, submissionId, personName, churchName, matches, listHref }: { eventId: string; submissionId: string; personName: string; churchName: string; matches: MatchChoice[]; listHref: string }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [which, setWhich] = useState(matches[0]?.id ?? "");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const hasMatch = matches.length > 0;
  const selectId = `match-${submissionId}`;

  async function decide(decision: "ADD_NEW" | "KEEP_LIST_ROW" | "UPDATE_LIST_ROW" | "DECLINE", saved: string) {
    setBusy(true);
    setMessage(null);
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/submissions/${encodeURIComponent(submissionId)}`, { decision, matchedDelegateId: decision === "KEEP_LIST_ROW" || decision === "UPDATE_LIST_ROW" ? which : null }, { method: "POST", fallbackMessage: "The submission could not be settled." });
    setBusy(false);
    if (!result.ok) {
      setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
      return;
    }
    // The card leaves the waiting list, so the result is shown on the list as a status message.
    router.push(`${listHref}${listHref.includes("?") ? "&" : "?"}saved=${saved}`);
    router.refresh();
  }

  async function add() {
    const body = hasMatch ? `${personName} is added as a new delegate, a different person from the one on the list.` : `${personName} goes on the delegate list for ${churchName}.`;
    if (await confirm({ title: `Add ${personName}`, body, confirmLabel: `Add ${personName}` })) await decide("ADD_NEW", "added");
  }

  async function update() {
    if (await confirm({ title: `Update the list's row for ${personName}`, body: "The name's spelling and the email address on the list change to what the church sent. The role, church and area stay as the list has them.", confirmLabel: "Update the list's row" })) await decide("UPDATE_LIST_ROW", "updated");
  }

  async function decline() {
    if (await confirm({ title: `Do not accept ${personName}`, body: "The name is not added to the list. The church still sees that it was not accepted.", confirmLabel: `Do not accept ${personName}`, destructive: true })) await decide("DECLINE", "declined");
  }

  return (
    <div className={styles.stack}>
      {hasMatch && matches.length > 1 && (
        <label className={styles.field} htmlFor={selectId}>Which delegate on the list is this?
          <select disabled={busy} id={selectId} onChange={(event) => setWhich(event.target.value)} value={which}>
            {matches.map((match) => <option key={match.id} value={match.id}>{match.label}</option>)}
          </select>
        </label>
      )}
      <div className={styles.row}>
        {hasMatch && <button className="primary-button" disabled={busy} onClick={() => void decide("KEEP_LIST_ROW", "kept")} type="button">Same person: keep the list&apos;s row<span className="sr-only"> for {personName}</span></button>}
        {hasMatch && <button className="secondary-button" disabled={busy} onClick={() => void update()} type="button">Same person: update the list&apos;s row<span className="sr-only"> for {personName}</span></button>}
        <button className={hasMatch ? "secondary-button" : "primary-button"} disabled={busy} onClick={() => void add()} type="button">{hasMatch ? "Different person: add to the list" : "Add to the list"}<span className="sr-only"> {personName}</span></button>
        <button className="secondary-button" disabled={busy} onClick={() => void decline()} type="button">Do not accept<span className="sr-only"> {personName}</span></button>
      </div>
      {message && <FormMessage message={message.text} tone={message.tone} />}
      {confirmDialog}
    </div>
  );
}
