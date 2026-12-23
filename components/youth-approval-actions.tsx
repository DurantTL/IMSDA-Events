"use client";

import { useState } from "react";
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ParentDecision | null>(null);

  async function decide(decision: ParentDecision) {
    setBusy(true);
    setError("");
    try {
      const response = await submitJson(`/api/public/youth-approval/${encodeURIComponent(token)}`, { decision });
      if (!response.ok) throw new Error((response.body as { message?: string } | null)?.message ?? "That didn't work. Try again.");
      setResult(decision);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (result) return <p className="inline-notice" role="status">{done[result]}</p>;

  return (
    <div className={styles.stack}>
      {error && <p className="form-error" role="alert">{error}</p>}
      {active ? (
        <button className="secondary-button full-button" disabled={busy} onClick={() => void decide("switch-off")} type="button">Switch the account off</button>
      ) : (
        <>
          <button className="primary-button full-button" disabled={busy} onClick={() => void decide("approve")} type="button">Approve the account</button>
          <button className="secondary-button full-button" disabled={busy} onClick={() => void decide("decline")} type="button">Decline</button>
        </>
      )}
    </div>
  );
}
