"use client";

import { ExactValue } from "@/components/exact-value";
import { useConfirm } from "@/components/use-confirm";
import { StaffPageHeader } from "@/components/staff-page-header";
import styles from "./honors-instructors-workspace.module.css";
import { useState } from "react";
import { Ban, Save, Send, UserPlus } from "lucide-react";
import { savedMessage } from "@/components/form-message";
import { INSTRUCTOR_EDIT_GRACE_DAYS } from "@/modules/honors/instructor-domain";
import { classChangeEmailLabels } from "@/modules/honors/class-change-domain";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";

type ClassOption = { id: string; label: string };
type TrackOption = { value: string; label: string };
type Instructor = {
  id: string;
  name: string;
  email: string;
  status: "INVITED" | "ACCEPTED" | "REMOVED";
  sentAt: string | null;
  sterlingCurrent: boolean;
  sterlingState: string;
  offeringIds: string[];
  tracks: string[];
  classChangeEmails: "DAILY" | "IMMEDIATE" | "OFF";
};
type ListResponse = { instructors?: Instructor[]; classes?: ClassOption[]; tracks?: TrackOption[]; emailQueued?: boolean; message?: string };

const statusLabels = { INVITED: "Invited", ACCEPTED: "Accepted", REMOVED: "Removed" } as const;
const statusTone = { INVITED: "gold", ACCEPTED: "green", REMOVED: "coral" } as const;

/**
 * Honors Weekend instructors (#833). Staff choose who teaches which class and
 * invite them by email. On an event whose form has training tracks, staff give tracks the same way (no marking).
 * An instructor sees only their own classes' rosters
 * (name and club), with a warning for the office when their Sterling Volunteers check isn't current.
 */
export function HonorsInstructorsWorkspace({
  eventId,
  classes,
  tracks = [],
  honors = true,
  initialInstructors,
  emailConfigured,
}: {
  eventId: string;
  classes: ClassOption[];
  tracks?: TrackOption[];
  /** Whether the event has the Honors module; without it, the page is about training tracks. */
  honors?: boolean;
  initialInstructors: Instructor[];
  emailConfigured: boolean;
}) {
  const [instructors, setInstructors] = useState(initialInstructors);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState({ firstName: "", lastName: "", email: "", offeringIds: [] as string[], tracks: [] as string[] });
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const [trackEdits, setTrackEdits] = useState<Record<string, string[]>>({});
  const trackPicks = (instructor: Instructor) => trackEdits[instructor.id] ?? instructor.tracks;
  // A held track the form no longer offers stays listed (checked) until staff take it away.
  const trackOptions = (instructor: Instructor): TrackOption[] => [
    ...tracks,
    ...instructor.tracks.filter((value) => !tracks.some((track) => track.value === value))
      .map((value) => ({ value, label: `${value} (no longer on the form)` })),
  ];
  const differs = (picked: string[], saved: string[]) => picked.length !== saved.length || picked.some((id) => !saved.includes(id));
  const trackOnly = !honors && classes.length === 0 && (tracks.length > 0 || instructors.some((instructor) => instructor.tracks.length > 0));
  const base = `/api/events/${encodeURIComponent(eventId)}/honors/instructors`;
  // Unsaved: a started invite (any name, email or class), or a class pick on an instructor that differs from the saved
  // classes. An invite or a class save clears its own part; a pick put back is clean (#1468).
  const classesChanged = (instructor: Instructor) => differs(edits[instructor.id] ?? instructor.offeringIds, instructor.offeringIds)
    || differs(trackPicks(instructor), instructor.tracks);
  useUnsavedChangesGuard(
    draft.firstName.trim() !== "" || draft.lastName.trim() !== "" || draft.email.trim() !== "" || draft.offeringIds.length > 0 || draft.tracks.length > 0
    || instructors.some(classesChanged),
  );

  async function refresh() {
    const response = await fetch(base, { cache: "no-store" });
    const result = await response.json().catch(() => ({})) as ListResponse;
    if (response.ok && result.instructors) {
      setInstructors(result.instructors);
      setEdits({});
      setTrackEdits({});
    }
  }

  async function call(url: string, method: string, body: unknown, success: (result: ListResponse) => string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const result = await response.json().catch(() => ({})) as ListResponse;
      if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
      setNotice(success(result));
      await refresh();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be saved.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function toggle(list: string[], id: string) {
    return list.includes(id) ? list.filter((value) => value !== id) : [...list, id];
  }

  async function invite(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call(base, "POST", draft, (result) => (result.emailQueued ? "Invite emailed." : "Instructor added. Account email isn't set up, so no email was sent yet."));
    if (ok) setDraft({ firstName: "", lastName: "", email: "", offeringIds: [], tracks: [] });
  }

  const current = (instructor: Instructor) => edits[instructor.id] ?? instructor.offeringIds;

  const { confirm: askConfirm, confirmDialog } = useConfirm();
  return (
    <section className="page-stack">
      {confirmDialog}
      <StaffPageHeader
        description={trackOnly ? <>
          Choose who teaches each training track and invite them by email. After accepting from their own account, a teacher
          sees only their own tracks: each person&apos;s name and club, nothing else, until {INSTRUCTOR_EDIT_GRACE_DAYS} days after
          the event ends. A &quot;!&quot; beside their name means their Sterling Volunteers check isn&apos;t current.
        </> : <>
          Choose who teaches each class and invite them by email. After accepting from their own account, an instructor sees
          only their own classes: each person&apos;s name and club, nothing else. They can mark attendance and completion
          until {INSTRUCTOR_EDIT_GRACE_DAYS} days after the event ends, and an instructor whose Sterling Volunteers check isn&apos;t current still sees the roster, with a warning; a &quot;!&quot; beside their name tells you to follow up.
          Completed honors go into members&apos; honor records; staff can void one from the honor record if it was a mistake.
        </>}
      />

      {!emailConfigured && <div className="inline-notice error" role="status">Account email isn&apos;t set up on this server, so invites can&apos;t be emailed yet.</div>}
      {notice && <div className="inline-notice success" role="status">{notice}</div>}
      {error && <div className="inline-notice error" role="alert">{error}</div>}

      <section className="panel">
        <div className="section-heading"><div><h2>Invite an instructor</h2></div></div>
        <form className={`form-grid ${styles.inviteForm}`} onSubmit={invite}>
          <label>First name<input autoComplete="off" maxLength={100} onChange={(event) => setDraft({ ...draft, firstName: event.target.value })} required value={draft.firstName} /></label>
          <label>Last name<input autoComplete="off" maxLength={100} onChange={(event) => setDraft({ ...draft, lastName: event.target.value })} required value={draft.lastName} /></label>
          <label>Email<input autoComplete="off" maxLength={254} onChange={(event) => setDraft({ ...draft, email: event.target.value })} required type="email" value={draft.email} /></label>
          {!trackOnly && (
            <fieldset>
              <legend>Classes they teach</legend>
              {classes.length === 0 && <p className="field-help">Add classes on the classes page first.</p>}
              {classes.map((option) => (
                <label className="checkbox-row" key={option.id}>
                  <input checked={draft.offeringIds.includes(option.id)} onChange={() => setDraft({ ...draft, offeringIds: toggle(draft.offeringIds, option.id) })} type="checkbox" />
                  <span translate="no">{option.label}</span>
                </label>
              ))}
            </fieldset>
          )}
          {trackOnly && tracks.length === 0 && <p className="field-help">The published registration form has no training tracks right now.</p>}
          {tracks.length > 0 && (
            <fieldset>
              <legend>Training tracks they teach</legend>
              {tracks.map((option) => (
                <label className="checkbox-row" key={option.value}>
                  <input checked={draft.tracks.includes(option.value)} onChange={() => setDraft({ ...draft, tracks: toggle(draft.tracks, option.value) })} type="checkbox" />
                  {option.label}
                </label>
              ))}
            </fieldset>
          )}
          <button className="primary-button" disabled={busy || draft.offeringIds.length + draft.tracks.length === 0} type="submit">
            <UserPlus aria-hidden="true" size={15} /> Invite
          </button>
        </form>
      </section>

      <section className="panel">
        <div className="section-heading"><div><h2>Instructors ({instructors.length})</h2></div></div>
        {instructors.length === 0 && <p className="report-empty">No instructors yet.</p>}
        <ul className="club-invite-list">
          {instructors.map((instructor) => {
            const selected = current(instructor);
            const picks = trackPicks(instructor);
            const options = trackOptions(instructor);
            const changed = classesChanged(instructor);
            return (
              <li key={instructor.id}>
                <span>
                  <strong><ExactValue>{instructor.name}</ExactValue>{!instructor.sterlingCurrent && <span role="img" aria-label="Sterling Volunteers check not current" title="Sterling Volunteers check not current"> !</span>}</strong>
                  <small translate="no">{instructor.email}</small>
                </span>
                <span className={`status-chip ${statusTone[instructor.status]}`}>{statusLabels[instructor.status]}</span>
                <span className={`status-chip ${instructor.sterlingCurrent ? "green" : "gold"}`}>
                  {instructor.sterlingCurrent
                    ? "Sterling Volunteers check current"
                    : instructor.sterlingState === "FLAGGED"
                      ? "Sterling Volunteers check flagged \"!\" (expiring soon; not current)"
                      : "No current Sterling Volunteers check"}
                </span>
                {instructor.offeringIds.length > 0 && <span className="status-chip">Class list emails: {classChangeEmailLabels[instructor.classChangeEmails].label} (the instructor chooses)</span>}
                {classes.length > 0 && (
                  <fieldset>
                    <legend className="sr-only">Classes for {instructor.name}</legend>
                    {classes.map((option) => (
                      <label className="checkbox-row" key={option.id}>
                        <input checked={selected.includes(option.id)} onChange={() => setEdits({ ...edits, [instructor.id]: toggle(selected, option.id) })} type="checkbox" />
                        <span translate="no">{option.label}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {options.length > 0 && (
                  <fieldset>
                    <legend className="sr-only">Training tracks for {instructor.name}</legend>
                    {options.map((option) => (
                      <label className="checkbox-row" key={option.value}>
                        <input checked={picks.includes(option.value)} onChange={() => setTrackEdits({ ...trackEdits, [instructor.id]: toggle(picks, option.value) })} type="checkbox" />
                        {option.label}
                      </label>
                    ))}
                  </fieldset>
                )}
                <span className="club-invite-actions">
                  <button className="secondary-button" disabled={busy || !changed || selected.length + picks.length === 0} onClick={() => void call(`${base}/${encodeURIComponent(instructor.id)}`, "PATCH", { offeringIds: selected, ...(options.length > 0 ? { tracks: picks } : {}) }, () => savedMessage())} type="button">
                    <Save aria-hidden="true" size={13} /> {trackOnly ? "Save tracks" : "Save classes"}
                  </button>
                  {instructor.status === "INVITED" && (
                    <button className="secondary-button" disabled={busy || !emailConfigured} onClick={() => void call(`${base}/${encodeURIComponent(instructor.id)}/resend`, "POST", undefined, () => "Invite resent.")} type="button">
                      <Send aria-hidden="true" size={13} /> Resend
                    </button>
                  )}
                  <button
                    aria-label={`Remove ${instructor.name}`}
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => {
                      void askConfirm({
                        title: `Remove instructor ${instructor.name}`,
                        body: <p>They will no longer see any {trackOnly ? "" : "class "}roster.</p>,
                        confirmLabel: `Remove ${instructor.name}`,
                        destructive: true,
                      }).then((confirmed) => {
                        if (confirmed) void call(`${base}/${encodeURIComponent(instructor.id)}`, "DELETE", undefined, () => "Instructor removed.");
                      });
                    }}
                    type="button"
                  >
                    <Ban aria-hidden="true" size={13} /> Remove
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </section>
  );
}
