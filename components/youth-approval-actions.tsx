"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/use-confirm";
import { submitJson } from "@/lib/submit-json";
import type { ParentDecision } from "@/modules/youth-accounts/parent";
import styles from "./youth-account.module.css";

const done: Record<ParentDecision, string> = {
  approve: "Approved. The account works now. Keep the email: the same link switches the account off.",
  decline: "Declined. The account can't be used.",
  "switch-off": "The account is off.",
};

/** The parent's buttons. Nothing changes until one is pressed. */
export function YouthApprovalActions({ token, active }: { token: string; active: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<ParentDecision | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const [error, setError] = useState("");
  const [result, setResult] = useState<ParentDecision | null>(null);

  async function decide(decision: ParentDecision) {
    setBusy(decision);
    setError("");
    try {
      const response = await submitJson(`/api/public/youth-approval/${encodeURIComponent(token)}`, { decision });
      if (!response.ok) throw new Error((response.body as { message?: string } | null)?.message ?? "That didn't work. Try again.");
      setResult(decision);
      // Shows anything that opens once the account is approved.
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work. Try again.");
    } finally {
      setBusy(null);
    }
  }

  async function confirmThen(decision: "decline" | "switch-off") {
    const words = decision === "decline"
      ? { title: "Decline this account", body: <p>The account can&apos;t be used. The club director can ask you again.</p>, confirmLabel: "Decline the account" }
      : { title: "Switch this account off", body: <p>The account stops working. The club director can ask you again.</p>, confirmLabel: "Switch it off" };
    if (await confirm({ ...words, destructive: true })) await decide(decision);
  }

  if (result) return <p className="inline-notice" role="status">{done[result]}</p>;

  const button = (decision: ParentDecision, className: string, label: string, onClick: () => void) => (
    <button aria-busy={busy === decision || undefined} className={`${className} full-button`} disabled={busy !== null} onClick={onClick} type="button">
      {busy === decision ? "Saving…" : label}
    </button>
  );

  return (
    <div className={styles.stack}>
      {active ? button("switch-off", "secondary-button", "Switch the account off", () => void confirmThen("switch-off")) : (
        <>
          {button("approve", "primary-button", "Approve the account", () => void decide("approve"))}
          {button("decline", "secondary-button", "Decline", () => void confirmThen("decline"))}
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {confirmDialog}
    </div>
  );
}
