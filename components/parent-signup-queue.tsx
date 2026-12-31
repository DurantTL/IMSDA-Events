"use client";

import { ExactNames } from "@/components/exact-value";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ListPager } from "@/components/list-pager";
import { useConfirm } from "@/components/use-confirm";
import { paginate } from "@/lib/pagination";
import { formatCalendarDate } from "@/modules/club-registrations/domain";
import type { ClassProblem } from "@/modules/parent-signups/errors";
import type { ReviewItem, TeamChoice } from "@/modules/parent-signups/review";
import { classesToSkip, signupStatusLabels, signupStatusTones, submissionKindLabels } from "@/modules/parent-signups/domain";
import { submitJson } from "@/lib/submit-json";
import styles from "@/components/parent-signup.module.css";

/**
 * Parent sign-ups to review (#485). A director decides the waiting ones; conference staff (`staff`) override a
 * director's decision and must give a reason.
 */
type Props = { items: ReviewItem[] } & (
  | { mode: "director"; organizationId: string; eventId: string; multipleTeams: boolean; teams: TeamChoice[]; signupOn: boolean }
  | { mode: "staff"; eventId: string; multipleTeams: boolean; teamsByClub: Record<string, TeamChoice[]> }
);

const PAGE_SIZE = 25;

export function ParentSignupQueue(props: Props) {
  const [page, setPage] = useState(1);
  if (props.items.length === 0) {
    return (
      <p className="public-manage-empty">
        No parent sign-ups yet. {props.mode === "director" && !props.signupOn
          ? "Turn on parent sign-up on the event page to get a link for parents."
          : "Give parents the sign-up link from the event page, or make a completion link below."}
      </p>
    );
  }
  // Set order: waiting sign-ups first, then newest.
  const slice = paginate(props.items, page, PAGE_SIZE);
  return (
    <>
      <ul className={styles.list}>
        {slice.items.map((item) => <Entry item={item} key={`${item.id}-${item.revision}-${item.status}`} props={props} />)}
      </ul>
      <ListPager label="Parent sign-up pages" noun="sign-ups" nounOne="sign-up" onPage={setPage} slice={slice} />
    </>
  );
}

function Entry({ item, props }: { item: ReviewItem; props: Props }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"APPROVE" | "DECLINE" | null>(null);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [linkMemberId, setLinkMemberId] = useState("");
  const [team, setTeam] = useState("");
  const [problems, setProblems] = useState<ClassProblem[]>([]);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  // Classes already left out on earlier tries. A refusal lists only what is still wrong, so these are kept and resent.
  const [skipped, setSkipped] = useState<string[]>([]);
  const { confirm, confirmDialog } = useConfirm();
  const staff = props.mode === "staff";
  const teams = props.mode === "staff" ? props.teamsByClub[item.organizationId] ?? [] : props.teams;
  // Staff override a decision; a change waiting for the director again is the director's.
  const canApprove = staff ? item.status === "DECLINED" && item.decided : item.status === "PENDING";
  const canDecline = staff ? item.status === "APPROVED" : item.status === "PENDING";
  const settledByTick = (problem: ClassProblem) => problem.confirmable && confirmed.includes(problem.id);

  async function decide(decision: "APPROVE" | "DECLINE", skipClassIds: string[] = []) {
    if (staff && !reason.trim()) {
      setError("Give a reason for the override.");
      return;
    }
    if (staff && decision === "DECLINE" && !(await confirm({
      title: `Override and decline ${item.childName}'s sign-up`,
      body: item.addedToEvent
        ? `${item.childName} is taken off the event's registration, including their classes. The parent gets an email.`
        : `The sign-up is cancelled and the parent gets an email. ${item.childName}'s place on the registration doesn't change.`,
      confirmLabel: item.addedToEvent ? `Remove ${item.childName}` : "Decline sign-up",
      cancelLabel: "Keep as is",
      destructive: true,
    }))) return;
    if (!staff && decision === "DECLINE" && !(await confirm({
      title: `Decline ${item.childName}'s sign-up`,
      body: item.onRegistration
        ? `The parent gets an email. ${item.childName} stays on the registration as it is now.`
        : `The parent gets an email. ${item.childName} is not added to the event.`,
      confirmLabel: "Decline sign-up",
      cancelLabel: "Keep as is",
      destructive: true,
    }))) return;
    setSkipped(skipClassIds);
    const chosen = teams.find((option) => (option.teamKey ?? option.draftKey) === team);
    setBusy(decision);
    setError("");
    const url = props.mode === "staff"
      ? `/api/events/${encodeURIComponent(props.eventId)}/parent-signups/${encodeURIComponent(item.id)}`
      : `/api/attendee/clubs/${encodeURIComponent(props.organizationId)}/events/${encodeURIComponent(props.eventId)}/parent-signups/${encodeURIComponent(item.id)}`;
    const response = await submitJson(url, {
      decision,
      revision: item.revision,
      reason: reason.trim(),
      ...(staff ? { emailReason: true } : {}),
      ...(linkMemberId ? { linkMemberId } : {}),
      ...(chosen?.teamKey !== undefined ? { teamKey: chosen.teamKey } : {}),
      ...(chosen?.draftKey !== undefined ? { draftKey: chosen.draftKey } : {}),
      ...(confirmed.length > 0 ? { confirmClassIds: confirmed } : {}),
      ...(skipClassIds.length > 0 ? { skipClassIds } : {}),
    });
    setBusy(null);
    if (!response.ok) {
      const found = Array.isArray(response.body.classes) ? response.body.classes as ClassProblem[] : [];
      setProblems(found);
      // A confirmation the server can't accept is dropped. One it accepted isn't listed again, so it stays.
      setConfirmed((current) => current.filter((id) => !found.some((problem) => problem.id === id && !problem.confirmable)));
      setError(typeof response.body.message === "string" ? response.body.message : "That could not be saved.");
      return;
    }
    router.refresh();
  }

  return (
    <li className={styles.item}>
      <h3 translate="no">{item.childName}</h3>
      <p className={styles.meta}>
        <span className={`status-chip ${signupStatusTones[item.status]}`}>{signupStatusLabels[item.status]}</span> {submissionKindLabels[item.kind]}
        {staff ? <> · <span translate="no">{item.clubName}</span></> : null}
        {item.age !== null ? ` · Age ${item.age}` : ""}
        {item.birthDate ? ` · Born ${formatCalendarDate(item.birthDate)}` : ""}
        {item.onRegistration ? " · On the registration" : ""}
      </p>
      <p className={styles.meta}>
        From <span translate="no">{item.parentName}</span>{item.invited ? ` (${item.relationship}, completion link)` : ""} · <span translate="no">{item.parentEmail}</span> · <span translate="no">{item.parentPhone}</span>
      </p>
      {item.differences.length > 0 && (
        <ul aria-label="What would change" className={styles.facts}>
          {item.differences.map((difference) => (
            <li key={difference.label}><strong>{difference.label}:</strong> {difference.label === "Classes" ? <ExactNames names={[difference.current, difference.proposed].flatMap((value) => value.split(", ")).filter((name) => name !== "Not on file")} text={`${difference.current || "Nothing"} → ${difference.proposed || "Nothing"}`} /> : <>{difference.current || "Nothing"} → {difference.proposed || "Nothing"}</>}</li>
          ))}
        </ul>
      )}
      {(item.answers.length > 0 || item.classes.length > 0) && (
        <details>
          <summary>What the parent sent</summary>
          <ul className={styles.facts}>
            {item.answers.map((answer) => <li key={answer.label}><strong>{answer.label}:</strong> {answer.value}</li>)}
            {item.classes.map((name) => <li key={name}><strong>Class:</strong> <span translate="no">{name}</span></li>)}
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
            {staff ? "Reason for the override (recorded, and emailed to the parent if you decline)" : "Reason if you decline (optional, sent to the parent)"}
            <input maxLength={staff ? 500 : 300} onChange={(event) => setReason(event.target.value)} required={staff} value={reason} />
          </label>
          {canApprove && problems.length > 0 && (
            <fieldset className={styles.problems} role="alert">
              <legend>Classes that can&apos;t be added as they are</legend>
              {problems.map((problem) => (
                <div key={problem.id}>
                  <p className={styles.meta}>{problem.message}</p>
                  {problem.confirmable && (
                    <label className={styles.confirm}>
                      <input checked={confirmed.includes(problem.id)} onChange={(event) => setConfirmed((current) => (event.target.checked ? [...current, problem.id] : current.filter((id) => id !== problem.id)))} type="checkbox" />
                      <span>I confirm <span translate="no">{item.childName}</span> meets what <span translate="no">{problem.name}</span> asks.</span>
                    </label>
                  )}
                </div>
              ))}
              <div className={styles.actions}>
                <button className="secondary-button" disabled={busy !== null} onClick={() => void decide("APPROVE", classesToSkip(skipped, problems, confirmed))} type="button">
                  {busy === "APPROVE" ? "Saving…" : problems.every(settledByTick) ? "Approve with the class" : "Approve without that class"}
                </button>
              </div>
            </fieldset>
          )}
          <div className={styles.actions}>
            {canApprove && <button className="primary-button" disabled={busy !== null} onClick={() => void decide("APPROVE")} type="button">{busy === "APPROVE" ? "Saving…" : staff ? "Override: approve" : "Approve"}</button>}
            {canDecline && <button className="secondary-button" disabled={busy !== null} onClick={() => void decide("DECLINE")} type="button">{busy === "DECLINE" ? "Saving…" : staff ? "Override: decline" : "Decline"}</button>}
          </div>
        </>
      )}
      {staff && item.status === "PENDING" && <p className={styles.meta}>Waiting for the club&apos;s director.</p>}
      {error && !(canApprove && problems.length > 0) && <p className="inline-notice warning" role="alert">{error}</p>}
      {confirmDialog}
    </li>
  );
}
