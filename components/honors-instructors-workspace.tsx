"use client";

import { ExactValue } from "@/components/exact-value";
import { useConfirm } from "@/components/use-confirm";
import { StaffPageHeader } from "@/components/staff-page-header";
import styles from "./honors-instructors-workspace.module.css";
import { useEffect, useRef, useState } from "react";
import { useDebouncedSearch, useSearchTicket } from "@/components/search-as-you-type";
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
  email: string | null;
  emailFromClubRecord: boolean;
  hasEmail: boolean;
  status: "INVITED" | "ACCEPTED" | "REMOVED";
  sentAt: string | null;
  readyToInvite: boolean;
  sterlingCurrent: boolean;
  sterlingState: string;
  offeringIds: string[];
  tracks: string[];
  classChangeEmails: "DAILY" | "IMMEDIATE" | "OFF";
};
type ListResponse = { instructors?: Instructor[]; classes?: ClassOption[]; tracks?: TrackOption[]; emailQueued?: boolean; hasEmail?: boolean; sharedEmail?: boolean; sent?: number; skipped?: number; failed?: number; message?: string };
type Candidate = { memberId: string; name: string; clubName: string; role: string; hasEmail: boolean };
type SearchResponse = { candidates?: Candidate[]; more?: boolean; message?: string };

const statusLabels = { INVITED: "Invited", ACCEPTED: "Accepted", REMOVED: "Removed" } as const;
const statusTone = { INVITED: "gold", ACCEPTED: "green", REMOVED: "coral" } as const;
/** "Invited" means an invite email has actually gone (or they already accepted). */
const invited = (instructor: Instructor) => instructor.status !== "INVITED" || Boolean(instructor.sentAt);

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
  // Invite-all sits far down the page, so its result shows beside it (and takes focus: the button is then gone).
  const [besideList, setBesideList] = useState(false);
  const messages = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (besideList && (notice || error)) messages.current?.focus();
  }, [besideList, notice, error]);
  const [draft, setDraft] = useState({ firstName: "", lastName: "", email: "", offeringIds: [] as string[], tracks: [] as string[] });
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<(SearchResponse & { query: string }) | null>(null);
  const ticket = useSearchTicket();
  const settledQuery = useDebouncedSearch(query.trim());
  const [picked, setPicked] = useState<Candidate | null>(null);
  const [withoutInvite, setWithoutInvite] = useState(false);
  const [addedEmails, setAddedEmails] = useState<Record<string, string>>({});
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
    draft.firstName.trim() !== "" || draft.lastName.trim() !== "" || draft.email.trim() !== "" || draft.offeringIds.length > 0 || draft.tracks.length > 0 || picked !== null
    || Object.values(addedEmails).some((value) => value.trim() !== "")
    || instructors.some(classesChanged),
  );

  // Club staff are searched as the name is typed (#1431); an older answer never replaces a newer one.
  const searchUrl = `/api/events/${encodeURIComponent(eventId)}/honors/instructors/candidates`;
  useEffect(() => {
    const current = ticket.next();
    if (settledQuery.length < 3) return;
    fetch(`${searchUrl}?q=${encodeURIComponent(settledQuery)}`, { cache: "no-store" })
      .then(async (response) => {
        const result = await response.json().catch(() => ({})) as SearchResponse;
        if (!response.ok) throw new Error(result.message ?? "The search could not be completed.");
        if (ticket.isCurrent(current)) setSearch({ ...result, query: settledQuery });
      })
      .catch((caught) => {
        if (ticket.isCurrent(current)) setError(caught instanceof Error ? caught.message : "The search could not be completed.");
      });
  }, [searchUrl, settledQuery, ticket]);
  const found = search && search.query === query.trim() ? search : null;
  // Debounced by `useDebouncedSearch` above; Enter must not submit the whole add form.
  const inputProps = {
    value: query,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.target.value),
    onKeyDown: (event: React.KeyboardEvent) => { if (event.key === "Enter") event.preventDefault(); },
  };

  async function refresh() {
    const response = await fetch(base, { cache: "no-store" });
    const result = await response.json().catch(() => ({})) as ListResponse;
    if (response.ok && result.instructors) {
      setInstructors(result.instructors);
      setEdits({});
      setTrackEdits({});
    }
  }

  async function call(url: string, method: string, body: unknown, success: (result: ListResponse) => string, showBesideList = false) {
    setBesideList(showBesideList);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const result = await response.json().catch(() => ({})) as ListResponse;
      if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
      // A send where some failed comes back as a success, but reads as an error.
      (result.failed ? setError : setNotice)(success(result));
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
    const { firstName, lastName, ...rest } = draft;
    const body = picked ? { ...rest, rosterMemberId: picked.memberId, ...(withoutInvite ? { withoutInvite: true } : {}) } : { ...rest, firstName, lastName };
    const ok = await call(base, "POST", body, (result) => (result.emailQueued
      ? "Invite emailed."
      : result.sharedEmail
        ? "Instructor added, but the email on their club record is shared with someone else, so no invite was sent. Add their own email."
        : result.hasEmail === false
        ? "Instructor added without an email, so no invite was sent. You can add an email later."
        : emailConfigured ? "Instructor saved. No new email was sent." : "Instructor added. Account email isn't set up, so no email was sent yet."));
    if (ok) {
      setDraft({ firstName: "", lastName: "", email: "", offeringIds: [], tracks: [] });
      setPicked(null);
      setWithoutInvite(false);
      setSearch(null);
      setQuery("");
    }
  }

  async function addEmail(instructor: Instructor, event: React.FormEvent) {
    event.preventDefault();
    const ok = await call(`${base}/${encodeURIComponent(instructor.id)}/email`, "POST", { email: addedEmails[instructor.id] ?? "" }, (result) => (result.emailQueued ? "Email added and invite sent." : "Email added. No invite was sent yet."));
    if (ok) setAddedEmails((current) => ({ ...current, [instructor.id]: "" }));
  }

  const current = (instructor: Instructor) => edits[instructor.id] ?? instructor.offeringIds;

  // Everyone never emailed: those with an address are sent one invite each; the rest are named so staff can follow up.
  const notInvited = instructors.filter((instructor) => instructor.status === "INVITED" && !instructor.sentAt);
  const ready = notInvited.filter((instructor) => instructor.readyToInvite);
  const notReady = notInvited.filter((instructor) => !instructor.readyToInvite);
  const people = (count: number) => (count === 1 ? "1 person" : `${count} people`);
  const names = (list: Instructor[]) => (
    <ul>{list.map((instructor) => <li key={instructor.id} translate="no">{instructor.name}</li>)}</ul>
  );

  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function inviteAll() {
    const confirmed = await askConfirm({
      title: `Email invites to ${people(ready.length)}`,
      body: (
        <>
          <p>Each person gets one email listing what they teach.</p>
          {names(ready)}
          {notReady.length > 0 && (
            <>
              <p>No email will go to these. Add an email, or a class, on their row:</p>
              {names(notReady)}
            </>
          )}
        </>
      ),
      confirmLabel: `Send ${ready.length === 1 ? "1 invite" : `${ready.length} invites`}`,
    });
    if (!confirmed) return;
    await call(`${base}/invite-all`, "POST", { instructorIds: ready.map((instructor) => instructor.id) }, (result) => (
      `${result.sent === 1 ? "1 invite" : `${result.sent ?? 0} invites`} sent.${result.skipped ? ` ${people(result.skipped)} skipped.` : ""}${result.failed ? ` ${people(result.failed)} could not be sent. Try again.` : ""}`
    ), true);
  }

  return (
    <section className="page-stack">
      {confirmDialog}
      <StaffPageHeader
        description={trackOnly ? <>
          Choose who teaches each training track, from club staff or by name, and invite them by email. After accepting from their own account, a teacher
          sees only their own tracks: each person&apos;s name and club, nothing else, until {INSTRUCTOR_EDIT_GRACE_DAYS} days after
          the event ends. A &quot;!&quot; beside their name means their Sterling Volunteers check isn&apos;t current.
        </> : <>
          Choose who teaches each class, from club staff or by name, and invite them by email. After accepting from their own account, an instructor sees
          only their own classes: each person&apos;s name and club, nothing else. They can mark attendance and completion
          until {INSTRUCTOR_EDIT_GRACE_DAYS} days after the event ends, and an instructor whose Sterling Volunteers check isn&apos;t current still sees the roster, with a warning; a &quot;!&quot; beside their name tells you to follow up.
          Completed honors go into members&apos; honor records; staff can void one from the honor record if it was a mistake.
        </>}
      />

      {!emailConfigured && <div className="inline-notice error" role="status">Account email isn&apos;t set up on this server, so invites can&apos;t be emailed yet.</div>}
      {!besideList && notice && <div className="inline-notice success" role="status">{notice}</div>}
      {!besideList && error && <div className="inline-notice error" role="alert">{error}</div>}

      <section className="panel">
        <div className="section-heading"><div><h2>Add an instructor</h2></div></div>
        <form className={`form-grid ${styles.inviteForm}`} onSubmit={invite}>
          {picked ? (
            <div className={styles.full}>
              <p><strong translate="no">{picked.name}</strong> · <span translate="no">{picked.clubName}</span></p>
              <button className="secondary-button" onClick={() => { setPicked(null); setWithoutInvite(false); }} type="button">Choose someone else</button>
            </div>
          ) : (
            <div className={styles.full}>
              <label>
                Find club staff
                <input autoComplete="off" maxLength={100} type="search" {...inputProps} />
              </label>
              <p className={`field-help ${styles.note}`}>Type at least 3 letters of a name.</p>
              <div role="status">
                {found?.candidates?.length === 0 && <p>No club staff found. Enter their name below.</p>}
                {found?.more && <p>More people match. Type more of the name.</p>}
              </div>
              {found?.candidates && found.candidates.length > 0 && (
                <ul className={styles.results}>
                  {found.candidates.map((candidate) => (
                    <li key={candidate.memberId}>
                      <span>
                        <strong translate="no">{candidate.name}</strong>
                        <small><span translate="no">{[candidate.clubName, candidate.role].filter(Boolean).join(" · ")}</span>{candidate.hasEmail ? "" : " · No email on file"}</small>
                      </span>
                      <button aria-label={`Choose ${candidate.name}, ${candidate.clubName}`} className="secondary-button" onClick={() => setPicked(candidate)} type="button">Choose</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {!picked && <p className={styles.full}>Not on a club&apos;s staff? Enter their name.</p>}
          {!picked && <label>First name<input autoComplete="off" maxLength={100} onChange={(event) => setDraft({ ...draft, firstName: event.target.value })} value={draft.firstName} /></label>}
          {!picked && <label>Last name<input autoComplete="off" maxLength={100} onChange={(event) => setDraft({ ...draft, lastName: event.target.value })} value={draft.lastName} /></label>}
          <label>
            {picked?.hasEmail ? "A different email (optional)" : "Email (optional)"}
            <input autoComplete="off" maxLength={254} onChange={(event) => setDraft({ ...draft, email: event.target.value })} type="email" value={draft.email} />
          </label>
          {picked?.hasEmail && draft.email.trim() === "" && (
            <label className={`checkbox-row ${styles.full}`}>
              <input checked={withoutInvite} onChange={(event) => setWithoutInvite(event.target.checked)} type="checkbox" />
              List them without sending an invite
            </label>
          )}
          <p className={`field-help ${styles.note}`}>
            {picked?.hasEmail
              ? "Leave it blank to invite them at the email on their club record."
              : "Without an email they are listed as the teacher, but get no invite and can't see rosters."}
          </p>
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
          <button className="primary-button" disabled={busy || draft.offeringIds.length + draft.tracks.length === 0 || (!picked && (!draft.firstName.trim() || !draft.lastName.trim()))} type="submit">
            <UserPlus aria-hidden="true" size={15} /> Add instructor
          </button>
        </form>
      </section>

      <section className="panel">
        <div className="section-heading">
          <div><h2>Instructors ({instructors.length})</h2></div>
          {ready.length > 0 && (
            <button className="primary-button" disabled={busy || !emailConfigured || instructors.some(classesChanged)} onClick={() => void inviteAll()} type="button">
              <Send aria-hidden="true" size={15} /> Invite everyone not yet invited ({ready.length})
            </button>
          )}
        </div>
        {besideList && (notice || error) && (
          <div ref={messages} tabIndex={-1}>
            {notice && <div className="inline-notice success" role="status">{notice}</div>}
            {error && <div className="inline-notice error" role="alert">{error}</div>}
          </div>
        )}
        {ready.length > 0 && instructors.some(classesChanged) && <p className="field-help">Save your class changes before sending invites.</p>}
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
                  {instructor.email
                    ? <small translate="no">{instructor.email}</small>
                    : <small>{instructor.hasEmail ? "Email from their club record" : instructor.readyToInvite ? "Club record has an email" : instructor.offeringIds.length + instructor.tracks.length === 0 ? "No class yet" : "No email to use yet"}</small>}
                </span>
                <span className={`status-chip ${invited(instructor) ? statusTone[instructor.status] : "gold"}`}>{invited(instructor) ? statusLabels[instructor.status] : "Not invited yet"}</span>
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
                {!instructor.hasEmail && (
                  <form className={styles.addEmail} onSubmit={(event) => void addEmail(instructor, event)}>
                    <label>
                      Email for {instructor.name}
                      <input autoComplete="off" maxLength={254} onChange={(event) => setAddedEmails({ ...addedEmails, [instructor.id]: event.target.value })} required type="email" value={addedEmails[instructor.id] ?? ""} />
                    </label>
                    <button className="secondary-button" disabled={busy} type="submit"><Send aria-hidden="true" size={13} /> Add email and invite</button>
                  </form>
                )}
                <span className="club-invite-actions">
                  <button className="secondary-button" disabled={busy || !changed || selected.length + picks.length === 0} onClick={() => void call(`${base}/${encodeURIComponent(instructor.id)}`, "PATCH", { offeringIds: selected, ...(options.length > 0 ? { tracks: picks } : {}) }, () => savedMessage())} type="button">
                    <Save aria-hidden="true" size={13} /> {trackOnly ? "Save tracks" : "Save classes"}
                  </button>
                  {instructor.status === "INVITED" && instructor.hasEmail && (
                    <button className="secondary-button" disabled={busy || !emailConfigured} onClick={() => void call(`${base}/${encodeURIComponent(instructor.id)}/resend`, "POST", undefined, () => (instructor.sentAt ? "Invite resent." : "Invite sent."))} type="button">
                      <Send aria-hidden="true" size={13} /> {instructor.sentAt ? "Resend" : "Send invite"}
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
