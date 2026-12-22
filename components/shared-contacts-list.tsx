"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import styles from "@/components/exhibitor-leads.module.css";
import { submitJson } from "@/lib/submit-json";

type Share = { leadId: string; exhibitorName: string; eventName: string; sharedOn: string; shared: string[] };

export function SharedContactsList({ shares }: { shares: Share[] }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function withdraw(share: Share) {
    const sure = await confirm({ title: `Stop sharing with ${share.exhibitorName}`, body: "They will no longer see your card, and the details are cleared.", confirmLabel: "Stop sharing", destructive: true });
    if (!sure) return;
    setBusy(share.leadId);
    setMessage(null);
    const result = await submitJson("/api/attendee/booth-shares", { leadId: share.leadId }, { method: "DELETE", fallbackMessage: "Your share was not removed." });
    setBusy("");
    if (!result.ok) { setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) }); return; }
    setMessage({ tone: "success", text: savedMessage("You stopped sharing.") });
    router.refresh();
  }

  return (
    <>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      <ul className={styles.list}>
        {shares.map((share) => (
          <li className={styles.item} key={share.leadId}>
            <h3 translate="no">{share.exhibitorName}</h3>
            <p><span translate="no">{share.eventName}</span> · shared {share.sharedOn}</p>
            <p translate="no">{share.shared.join(" · ")}</p>
            <div className={styles.actions}>
              <button className="secondary-button" disabled={busy !== ""} onClick={() => { void withdraw(share); }} type="button">{busy === share.leadId ? "Saving…" : `Stop sharing with ${share.exhibitorName}`}</button>
            </div>
          </li>
        ))}
      </ul>
      {confirmDialog}
    </>
  );
}
