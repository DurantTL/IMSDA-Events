"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { formatMasterGuideDate } from "@/modules/master-guide/domain";
import type { ConferenceApprovalRow } from "@/modules/master-guide/repository";
import { clubKindLabel } from "@/modules/organizations/club-kind";
import styles from "./master-guide.module.css";

/**
 * Candidates waiting for the conference (#1698): the last step. Approve is the only action; the route checks the role, the
 * feature and the order of the steps again, so nothing here decides who may do what. No birth date is shown.
 */

function ConferenceCard({ row }: { row: ConferenceApprovalRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function approve() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/master-guide/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId: row.id }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(result.message ?? "That could not be saved.");
      }
      setNotice("Approved.");
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.card}>
      <h3 className={styles.name} translate="no">{row.name}</h3>
      <dl className={styles.facts}>
        <div><dt>Club</dt><dd translate="no">{row.clubName}</dd></div>
        <div><dt>Ministry</dt><dd>{clubKindLabel(row.clubKind)}</dd></div>
        <div><dt>Started</dt><dd>{formatMasterGuideDate(row.startedOn)}</dd></div>
        <div><dt>Mentor</dt><dd translate="no">{row.mentorName ?? "Not set"}</dd></div>
        {row.clubApprovedOn && <div><dt>Club approved</dt><dd>{formatMasterGuideDate(row.clubApprovedOn)}</dd></div>}
        {row.areaApprovedOn && <div><dt>Area Coordinator approved</dt><dd>{formatMasterGuideDate(row.areaApprovedOn)}</dd></div>}
      </dl>
      {row.window?.pastWindow && <p className={styles.flag}>Past the 3-year window</p>}
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} onClick={() => void approve()} type="button">
          {busy ? "Approving…" : `Approve ${row.name}`}
        </button>
      </div>
      {(error || notice) && <FormMessage message={error || notice} tone={error ? "error" : "success"} />}
    </li>
  );
}

/** The staff list of candidates the Area Coordinator approved. Approve is the only action. */
export function MasterGuideConferenceApprovals({ rows }: { rows: ConferenceApprovalRow[] }) {
  if (rows.length === 0) return <p className={styles.empty}>No Master Guide candidates are waiting for the conference.</p>;
  return <ul className={styles.list}>{rows.map((row) => <ConferenceCard key={row.id} row={row} />)}</ul>;
}
