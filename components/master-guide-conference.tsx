"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { MasterGuideChecklistSummary } from "@/components/master-guide-checklist";
import { formatMasterGuideDate } from "@/modules/master-guide/domain";
import type { ConferenceApprovalRow } from "@/modules/master-guide/repository";
import { clubKindLabel } from "@/modules/organizations/club-kind";
import styles from "./master-guide.module.css";

/**
 * Candidates waiting for the conference (#1698): the last step. Approve is the only action; the route checks the role, the
 * feature and the order of the steps again, so nothing here decides who may do what. No birth date is shown.
 */

function ConferenceCard({ row, onApproved }: { row: ConferenceApprovalRow; onApproved: (name: string) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function approve() {
    setBusy(true);
    setError("");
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
      // The card goes away on refresh, so the parent list says it.
      onApproved(row.name);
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
      <MasterGuideChecklistSummary checklist={row.checklist} name={row.name} />
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} onClick={() => void approve()} type="button">
          {busy ? "Approving…" : `Approve ${row.name}`}
        </button>
      </div>
      <FormMessage message={error} tone="error" />
    </li>
  );
}

/** The staff list of candidates the Area Coordinator approved. Approve is the only action. */
export function MasterGuideConferenceApprovals({ rows }: { rows: ConferenceApprovalRow[] }) {
  const [notice, setNotice] = useState("");
  const statusRef = useRef<HTMLDivElement>(null);

  function approved(name: string) {
    setNotice(savedMessage(`Approved ${name}. They are now on the investiture list.`));
    // The card that had focus is gone after the refresh, so move focus to the confirmation.
    window.requestAnimationFrame(() => statusRef.current?.focus());
  }

  return (
    <>
      <div ref={statusRef} tabIndex={-1}>
        <FormMessage alwaysMounted message={notice} tone="success" />
      </div>
      {rows.length === 0
        ? <p className={styles.empty}>No Master Guide candidates are waiting for the conference.</p>
        : <ul className={styles.list}>{rows.map((row) => <ConferenceCard key={row.id} onApproved={approved} row={row} />)}</ul>}
    </>
  );
}
