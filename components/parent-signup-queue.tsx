"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ReviewItem, TeamChoice } from "@/modules/parent-signups/review";
import { submissionKindLabels } from "@/modules/parent-signups/domain";
import { submitJson } from "@/lib/submit-json";
import styles from "@/components/parent-signup.module.css";

/**
 * Parent sign-ups to review (#485). A director decides the waiting ones; conference staff (`staff`) override a
 * director's decision and must give a reason.
 */
type Props = { items: ReviewItem[] } & (
  | { mode: "director"; organizationId: string; eventId: string; multipleTeams: boolean; teams: TeamChoice[] }
  | { mode: "staff"; eventId: string; multipleTeams: boolean; teamsByClub: Record<string, TeamChoice[]> }
);

const statusLabels = { PENDING: "Waiting", APPROVED: "Approved", DECLINED: "Declined" } as const;

export function ParentSignupQueue(props: Props) {
  if (props.items.length === 0) return <p className="public-manage-empty">No parent sign-ups yet.</p>;
  return (
    <ul className={styles.list}>
      {props.items.map((item) => <Entry item={item} key={`${item.id}-${item.revision}-${item.status}`} props={props} />)}
    </ul>
  );
}

function Entry({ item, props }: { item: ReviewItem; props: Props }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [linkMemberId, setLinkMemberId] = useState("");
  const [team, setTeam] = useState("");
  const staff = props.mode === "staff";
  const teams = props.mode === "staff" ? props.teamsByClub[item.organizationId] ?? [] : props.teams;
  const canApprove = staff ? item.decided && item.status !== "APPROVED" : item.status === "PENDING";
  const canDecline = staff ? item.decided && item.status !== "DECLINED" : item.status === "PENDING";

  async function decide(decision: "APPROVE" | "DECLINE") {
    if (staff && !reason.trim()) {
      setError("Give a reason for the override.");
      return;
    }
    const chosen = teams.find((option) => (option.teamKey ?? option.draftKey) === team);
    setBusy(true);
    setError("");
    const url = props.mode === "staff"
      ? `/api/events/${encodeURIComponent(props.eventId)}/parent-signups/${encodeURIComponent(item.id)}`
      : `/api/attendee/clubs/${encodeURIComponent(props.organizationId)}/events/${encodeURIComponent(props.eventId)}/parent-signups/${encodeURIComponent(item.id)}`;
    const response = await submitJson(url, {
      decision,
      revision: item.revision,
      reason: reason.trim(),
      ...(linkMemberId ? { linkMemberId } : {}),
      ...(chosen?.teamKey !== undefined ? { teamKey: chosen.teamKey } : {}),
      ...(chosen?.draftKey !== undefined ? { draftKey: chosen.draftKey } : {}),
    });
    setBusy(false);
    if (!response.ok) {
      setError(typeof response.body.message === "string" ? response.body.message : "That could not be saved.");
      return;
    }
    router.refresh();
  }

  return (
    <li className={styles.item}>
      <h3 translate="no">{item.childName}</h3>
      <p className={styles.meta}>
        <strong>{statusLabels[item.status]}</strong> · {submissionKindLabels[item.kind]}
        {staff ? <> · <span translate="no">{item.clubName}</span></> : null}
        {item.age !== null ? ` · Age ${item.age}` : ""}
        {item.birthDate ? ` · Born ${item.birthDate}` : ""}
        {item.onRegistration ? " · On the registration" : ""}
      </p>
      <p className={styles.meta}>
        From <span translate="no">{item.parentName}</span>{item.invited ? ` (${item.relationship}, completion link)` : ""} · <span translate="no">{item.parentEmail}</span> · <span translate="no">{item.parentPhone}</span>
      </p>
      {item.differences.length > 0 && (
        <ul aria-label="What would change" className={styles.facts}>
          {item.differences.map((difference) => (
            <li key={difference.label}><strong>{difference.label}:</strong> {difference.current || "Nothing"} → {difference.proposed || "Nothing"}</li>
          ))}
        </ul>
      )}
      {(item.answers.length > 0 || item.classes.length > 0) && (
        <details>
          <summary>What the parent sent</summary>
          <ul className={styles.facts}>
            {item.answers.map((answer) => <li key={answer.label}><strong>{answer.label}:</strong> {answer.value}</li>)}
            {item.classes.map((name) => <li key={name}><strong>Class:</strong> {name}</li>)}
          </ul>
        </details>
      )}
      {item.declineReason && item.status === "DECLINED" && <p className={styles.meta}>Reason given: {item.declineReason}</p>}
      {item.staffOverrideReason && <p className={styles.meta}>Conference override: {item.staffOverrideReason}</p>}
      {(canApprove || canDecline) && (
        <>
          {canApprove && item.sameName.length > 0 && (
            <label className={styles.field}>
              Same name on the roster with another birth date
              <select onChange={(event) => setLinkMemberId(event.target.value)} value={linkMemberId}>
                <option value="">Add as a new person</option>
                {item.sameName.map((member) => <option key={member.id} value={member.id}>This is {member.name}: update them</option>)}
              </select>
            </label>
          )}
          {canApprove && props.multipleTeams && !item.onRegistration && (
            <label className={styles.field}>
              Team
              <select onChange={(event) => setTeam(event.target.value)} value={team}>
                <option value="">Choose a team…</option>
                {teams.map((option) => <option key={option.teamKey ?? option.draftKey} value={option.teamKey ?? option.draftKey}>{option.name}</option>)}
              </select>
            </label>
          )}
          <label className={styles.field}>
            {staff ? "Reason for the override (recorded)" : "Reason if you decline (optional, sent to the parent)"}
            <input maxLength={staff ? 500 : 300} onChange={(event) => setReason(event.target.value)} required={staff} value={reason} />
          </label>
          <div className={styles.actions}>
            {canApprove && <button className="primary-button" disabled={busy} onClick={() => void decide("APPROVE")} type="button">{staff ? "Override: approve" : "Approve"}</button>}
            {canDecline && <button className="secondary-button" disabled={busy} onClick={() => void decide("DECLINE")} type="button">{staff ? "Override: decline" : "Decline"}</button>}
          </div>
        </>
      )}
      {staff && !item.decided && <p className={styles.meta}>Waiting for the club&apos;s director.</p>}
      {error && <p className="inline-notice warning" role="alert">{error}</p>}
    </li>
  );
}
