"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { submitJson } from "@/lib/submit-json";
import styles from "@/components/constituency-session.module.css";

/** Undo one delegate's check-in (#2047, slice 2). It asks first, because an undone check-in also gives up an alternate's seat. */
export function ConstituencyUndoCheckIn({ eventId, delegateId, name, listHref }: { eventId: string; delegateId: string; name: string; listHref: string }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function undo() {
    if (!(await confirm({ title: `Undo the check-in for ${name}`, body: "They go back to not checked in, and their clicker number and any seat they took are given up.", confirmLabel: `Undo ${name}`, destructive: true }))) return;
    setBusy(true);
    setMessage("");
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/check-in/${encodeURIComponent(delegateId)}`, undefined, { method: "DELETE", fallbackMessage: "The check-in could not be undone." });
    setBusy(false);
    if (!result.ok) {
      setMessage(notSavedMessage(String(result.body.message ?? "Try again.")));
      return;
    }
    router.push(`${listHref}${listHref.includes("?") ? "&" : "?"}saved=undone`);
    router.refresh();
  }

  return (
    <span className={styles.undo}>
      <button className="secondary-button" disabled={busy} onClick={() => void undo()} type="button">Undo<span className="sr-only"> check-in for {name}</span></button>
      {message && <FormMessage message={message} tone="error" />}
      {confirmDialog}
    </span>
  );
}
