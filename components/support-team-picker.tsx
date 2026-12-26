"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useProblemReportAnnouncer } from "@/components/problem-reports-status";
import { SUPPORT_TEAMS, supportTeamText, type SupportTeam } from "@/modules/support/problem-report-domain";
import styles from "@/components/problem-report-form.module.css";

/** A system administrator chooses who a request is for, then presses Pass on. The route checks the role again. */
export function SupportTeamPicker({ id, reference, team }: { id: string; reference: string; team: SupportTeam }) {
  const router = useRouter();
  const announce = useProblemReportAnnouncer();
  const [choice, setChoice] = useState<SupportTeam>(team);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fieldId = `support-team-${id}`;

  async function pass() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/problem-reports/${encodeURIComponent(id)}/team`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ team: choice }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(body.message ?? "It could not be passed on.");
      }
      announce(`${reference} is now for: ${supportTeamText[choice].label}.`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "It could not be passed on.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.form}>
      <div className={styles.label}>
        <label htmlFor={fieldId}>Who answers {reference}?</label>
        <select id={fieldId} onChange={(event) => setChoice(event.target.value as SupportTeam)} value={choice}>
          {SUPPORT_TEAMS.map((value) => <option key={value} value={value}>{supportTeamText[value].label}</option>)}
        </select>
      </div>
      <button className={`secondary-button ${styles.send}`} disabled={busy || choice === team} onClick={pass} type="button">{busy ? "Saving…" : "Pass on"}</button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
