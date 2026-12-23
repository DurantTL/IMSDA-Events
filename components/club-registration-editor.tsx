"use client";

import { clubMemberWording } from "@/modules/organizations/club-kind";
import { inlineFieldProblem } from "@/lib/field-validation";
import { ageInputAttributes } from "@/modules/attendee-types/age-limits";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { submitJson } from "@/lib/submit-json";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, Pencil, Trash2, UserPlus, X } from "lucide-react";
import styles from "@/components/club-guest-list.module.css";
import { ClubGuestTypeFields } from "@/components/club-guest-type-fields";
import { ClubLocationPicker } from "@/components/club-location-picker";
import { rosterHrefFromRegistration } from "@/modules/club-registrations/roster-return";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { ClubRosterAgeField } from "@/components/club-roster-age-field";
import { MissingAgeSummary } from "@/components/missing-age-summary";
import { ageInputProblem, ageInputValue, parseTypedAge, ageFieldId, peopleMissingAges } from "@/modules/club-registrations/roster-ages";
import { continueButtonLabel, focusFirstMissingAge } from "@/modules/club-registrations/roster-age-flow";
import {
  PublicRegistrationForm,
  type FormIssue,
  type FormResponses,
  type RosterAttendee,
} from "@/components/public-registration-form";
import {
  clubAttendeeClientId,
  clubExistingAttendeeClientId,
  clubGuestClientId,
  formatCalendarDate,
  guestAttendeeType,
  guestIsChild,
  guestIsYouthNotPathfinder,
  childRoleToPathfinder,
  GUEST_NOT_PATHFINDER_MAX_AGE,
  GUEST_NOT_PATHFINDER_MIN_AGE,
  GUEST_CHILD_AGE_MESSAGE,
  GUEST_TYPES,
  formOffersChildRole,
  MAX_CLUB_GUESTS,
  rosterOwnedResponses,
  rosterRolePrefill,
  type ClubGuest,
} from "@/modules/club-registrations/domain";
import type { ClubEventWorkspace } from "@/modules/club-registrations/repository";
import { scrollToStepTop } from "@/components/scroll-to-step-top";

type Workspace = ClubEventWorkspace & { registration: NonNullable<ClubEventWorkspace["registration"]>; experience: NonNullable<ClubEventWorkspace["experience"]> };

/** Confirms the state change after "Reopen to add or remove people" (#571 F-23). */
export const REOPEN_NOTICE = "Registration reopened. Tick or untick people below, then continue to check their answers. Nothing changes until you save.";

/** How long the roster section stays highlighted after it opens. */
export const REOPEN_HIGHLIGHT_MS = 2500;

/**
 * Brings the reopened roster section into view and moves focus to it, so the
 * change is visible and announced to keyboard and screen-reader users too.
 */
export function revealRosterSection(
  element: Pick<HTMLElement, "focus" | "scrollIntoView"> | null,
  reduceMotion: boolean,
) {
  if (!element) return;
  element.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  element.focus({ preventScroll: true });
}

function youthAgeRange(age: number | null) {
  return age !== null && age >= GUEST_NOT_PATHFINDER_MIN_AGE && age <= GUEST_NOT_PATHFINDER_MAX_AGE;
}

/**
 * Reopens a submitted club registration (H3b, #366) before the event's
 * registration deadline. Step one re-ticks who's going: roster people, the
 * people registered who are no longer on the roster (kept unless unticked),
 * and extra people. Step two is the event's own form for those people, the
 * same one used to submit, pre-filled with their current answers; names and
 * age stay locked to the roster. Saves through the club edit endpoint, which
 * runs the change through the same amendment engine staff use.
 */
export function ClubRegistrationEditor({ organizationId, workspace }: { organizationId: string; workspace: Workspace }) {
  const requestIdRef = useRef<{ id: string; signature: string } | null>(null);
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"who" | "form">("who");
  const [addingGuest, setAddingGuest] = useState(false);
  const [guestEmailProblem, setGuestEmailProblem] = useState("");
  const [guestAgeText, setGuestAgeText] = useState("");
  const [guestTypeProblem, setGuestTypeProblem] = useState("");
  const [error, setError] = useState("");
  const [highlightRoster, setHighlightRoster] = useState(false);
  // The confirmation shows only right after a reopen, not on every return to Step 1.
  const [justReopened, setJustReopened] = useState(false);
  const rosterSectionRef = useRef<HTMLElement | null>(null);
  const definition = workspace.experience.form.definition;

  const registered = workspace.registration.attendees;
  const offRoster = useMemo(() => registered.filter((attendee) => attendee.offRoster), [registered]);
  const offersChild = formOffersChildRole(workspace.experience.form.definition);
  const existingGuests = useMemo(() => registered.filter((attendee) => attendee.temporary && attendee.guestId), [registered]);
  const registeredByMemberId = useMemo(() => new Map(
    registered.flatMap((attendee) => attendee.clubRosterMemberId && !attendee.offRoster ? [[attendee.clubRosterMemberId, attendee] as const] : []),
  ), [registered]);

  // Changing location (#413): allowed while the registration is editable and the new location
  // has room. The registration's own location is always listed, even if since deactivated.
  const currentLocationId = workspace.registration.location?.id ?? null;
  const [locationId, setLocationId] = useState<string | null>(currentLocationId);
  const locationChoices = useMemo(() => {
    const registeredLocation = workspace.registration.location;
    const active = workspace.locations;
    return registeredLocation && !active.some((location) => location.id === registeredLocation.id)
      ? [registeredLocation, ...active]
      : active;
  }, [workspace.locations, workspace.registration.location]);

  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>(() => (
    workspace.roster.map((person) => person.memberId).filter((memberId) => registeredByMemberId.has(memberId))
  ));
  // No silent removal: everyone registered who left the roster stays ticked.
  const [keptOffRosterIds, setKeptOffRosterIds] = useState<string[]>(() => offRoster.map((attendee) => attendee.attendeeId));
  const [keptGuestIds, setKeptGuestIds] = useState<string[]>(() => existingGuests.map((guest) => guest.guestId!));
  const [newGuests, setNewGuests] = useState<ClubGuest[]>([]);
  // Roster people with no birth date need an age for this registration (#639).
  // It starts at the age they were registered with, else the roster's reported age.
  const [startingAges] = useState<Record<string, number>>(() => Object.fromEntries(
    workspace.roster.flatMap((person) => {
      if (person.ageOnEventDate !== null) return [];
      const registeredAge = registeredByMemberId.get(person.memberId)?.ageOnEventDate ?? null;
      const age = registeredAge ?? person.reportedAge;
      return age === null ? [] : [[person.memberId, age] as const];
    }),
  ));
  const [rosterAges, setRosterAges] = useState<Record<string, number>>(startingAges);
  const [saveAgeOff, setSaveAgeOff] = useState<string[]>([]);
  // The raw text of the age fields, so a half-typed entry is reported rather than read as blank.
  const [ageText, setAgeText] = useState<Record<string, string>>({});
  // A real dirty flag (#643): any edit away from the registration as loaded, while the editor is open.
  const [startingSelected] = useState<string[]>(selectedMemberIds);
  const [startingKeptOff] = useState<string[]>(keptOffRosterIds);
  const [startingKeptGuests] = useState<string[]>(keptGuestIds);
  // "Not a Pathfinder" on each kept guest aged 10 to 17 (#1728), starting as registered; the director can untick it.
  const [startingMarks] = useState<Record<string, boolean>>(() => Object.fromEntries(existingGuests.map((guest) => [guest.guestId!, guest.guestYouthNotPathfinder === true])));
  const [keptMarks, setKeptMarks] = useState<Record<string, boolean>>(startingMarks);
  const sameMarks = Object.keys(startingMarks).every((id) => startingMarks[id] === keptMarks[id]);
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
  const sameAges = Object.keys(rosterAges).length === Object.keys(startingAges).length
    && Object.entries(rosterAges).every(([id, age]) => startingAges[id] === age);
  const dirty = open && !(
    sameSet(selectedMemberIds, startingSelected) && sameSet(keptOffRosterIds, startingKeptOff)
    && sameSet(keptGuestIds, startingKeptGuests) && newGuests.length === 0 && sameAges && sameMarks && locationId === currentLocationId
  );
  const allowNextNavigation = useUnsavedChangesGuard(dirty);
  // Age problems show only after Continue was pressed and blocked, or once a field is touched (#718).
  const [agesAttempted, setAgesAttempted] = useState(false);
  const missingAges = peopleMissingAges(workspace.roster, selectedMemberIds, ageText, rosterAges);
  const problemPerson = missingAges[0];

  function changeAge(memberId: string, raw: string) {
    setError("");
    setAgeText((current) => ({ ...current, [memberId]: raw }));
    const age = parseTypedAge(raw);
    setRosterAges((current) => {
      const next = { ...current };
      if (age === undefined) delete next[memberId];
      else next[memberId] = age;
      return next;
    });
  }
  // Answers edited in step two, kept if the director goes back to step one.
  const [answers, setAnswers] = useState<Record<string, FormResponses>>({});

  function toggle(list: string[], id: string) {
    return list.includes(id) ? list.filter((candidate) => candidate !== id) : [...list, id];
  }

  function addGuest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const firstName = String(data.get("firstName") ?? "").trim();
    const lastName = String(data.get("lastName") ?? "").trim();
    const age = Number(data.get("age"));
    const email = String(data.get("email") ?? "").trim().toLowerCase();
    const chosenType = String(data.get("guestType") ?? "");
    if (!firstName || !lastName) return setError("Enter a first and last name.");
    if (!Number.isInteger(age) || age < 0 || age > 120) return setError("Enter their age as a whole number.");
    const teamRules = workspace.teams.settings;
    // An event with team rules (Pathfinder Bible Experience) has no choice: the type comes from the age, as it always has.
    const guestType = teamRules ? undefined : GUEST_TYPES.find((candidate) => candidate === chosenType);
    // Only a youth aged 10 to 17 can be marked "Not a Pathfinder" (#1728); an event with teams never offers the box.
    const notPathfinder = !teamRules && guestType === "YOUTH" && data.get("notPathfinder") === "on";
    if (!teamRules) {
      const problem = (message: string) => { setGuestTypeProblem(message); setError(""); };
      if (!guestType) return problem(clubMemberWording("Choose Pathfinder, Adult, or Child.", workspace.clubKind));
      if (guestType === "ADULT" && age < 18) return problem(clubMemberWording("An adult must be 18 or older. Choose Pathfinder for someone younger.", workspace.clubKind));
      if (guestType !== "ADULT" && age >= 18) return problem("Someone 18 or older is registered as an Adult.");
      if (guestType === "UNDERAGE" && age >= 10) return problem(clubMemberWording(GUEST_CHILD_AGE_MESSAGE, workspace.clubKind));
    }
    const emailCheck = inlineFieldProblem("Email", "email", email, undefined, true);
    if (emailCheck.blocking) {
      setGuestEmailProblem(emailCheck.message);
      return;
    }
    if (keptGuestIds.length + newGuests.length >= MAX_CLUB_GUESTS) return setError(`Add up to ${MAX_CLUB_GUESTS} extra people.`);
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => (byte % 36).toString(36)).join("") + Date.now().toString(36);
    setError("");
    setGuestEmailProblem("");
    setGuestTypeProblem("");
    setGuestAgeText("");
    setAddingGuest(false);
    setNewGuests((current) => [...current, { id: id.slice(0, 24), firstName, lastName, age, email: email || null, ...(guestType ? { guestType } : {}), ...(notPathfinder ? { notPathfinder: true } : {}) }]);
  }

  const goingCount = selectedMemberIds.length + keptOffRosterIds.length + keptGuestIds.length + newGuests.length;

  // The people going, in the same form the club submit uses, pre-filled
  // with their current answers (or the roster's starting answers if new).
  const initialAttendees: RosterAttendee[] = useMemo(() => {
    const withEdits = (clientId: string, base: Record<string, unknown>, owned: Record<string, unknown> = {}) => ({
      clientId,
      responses: { ...(base as FormResponses), ...(answers[clientId] ?? {}), ...(owned as FormResponses) },
    });
    return [
      ...workspace.roster.filter((person) => selectedMemberIds.includes(person.memberId)).map((person) => {
        const current = registeredByMemberId.get(person.memberId);
        return {
          ...withEdits(clubAttendeeClientId(person.memberId), current ? current.responses : person.prefillResponses, {
            ...person.ownedResponses,
            // The age entered on Who's going, when the roster has no birth date (#639).
            ...(person.ageOnEventDate === null && rosterAges[person.memberId] !== undefined
              ? rosterOwnedResponses(definition, { firstName: person.firstName, lastName: person.lastName, ageOnEventDate: rosterAges[person.memberId]!, gender: null })
              : {}),
          }),
          // Compact attendee cards (#483): a roster person's card starts
          // collapsed, and a carried-over value that didn't match a form
          // option is prompted for rather than left silently blank.
          carriedFromRoster: true,
          carryoverMismatches: person.carryoverMismatches,
          rosterValues: person.prefillResponses as Record<string, string>,
        };
      }),
      ...offRoster.filter((attendee) => keptOffRosterIds.includes(attendee.attendeeId))
        .map((attendee) => withEdits(clubExistingAttendeeClientId(attendee.attendeeId), attendee.responses)),
      ...existingGuests.filter((guest) => keptGuestIds.includes(guest.guestId!))
        .map((guest) => withEdits(clubGuestClientId(guest.guestId!), guest.guestYouthNotPathfinder ? childRoleToPathfinder(definition, guest.responses) : guest.responses)),
      ...newGuests.map((guest) => {
        const person = { firstName: guest.firstName, lastName: guest.lastName, ageOnEventDate: guest.age, gender: null };
        return withEdits(
          clubGuestClientId(guest.id),
          rosterRolePrefill(definition, { ...person, attendeeType: guestAttendeeType(guest) }),
          rosterOwnedResponses(definition, person),
        );
      }),
    ];
  // Built once per visit to the form step; later edits live in the form itself.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Only the people's questions: the registration's contact and payment
  // answers aren't changed by this edit.
  const attendeeForm = useMemo(() => ({
    ...workspace.experience.form,
    definition: {
      ...definition,
      sections: definition.sections
        .map((section) => ({ ...section, fields: section.fields.filter((field) => field.scope === "ATTENDEE") }))
        .filter((section) => section.fields.length > 0),
    },
  }), [workspace.experience.form, definition]);

  const onDraftChange = useCallback((form: { attendees: RosterAttendee[] }) => {
    setAnswers((current) => ({
      ...current,
      ...Object.fromEntries(form.attendees.map((attendee) => [attendee.clientId, attendee.responses])),
    }));
  }, []);

  // Only for going people the roster has no birth date for; a birth date always wins.
  const typedAges = useMemo(() => Object.fromEntries(
    workspace.roster.flatMap((person) => (
      selectedMemberIds.includes(person.memberId) && person.ageOnEventDate === null && rosterAges[person.memberId] !== undefined
        ? [[person.memberId, rosterAges[person.memberId]!] as const]
        : []
    )),
  ), [workspace.roster, selectedMemberIds, rosterAges]);

  const submitEdit = useCallback(async (attendees: RosterAttendee[]) => {
    const body = {
          expectedUpdatedAt: workspace.registration.updatedAt,
          selectedMemberIds,
          keptOffRosterAttendeeIds: keptOffRosterIds,
          keptGuestIds,
          // An event with team rules has no such mark, so nothing is sent for it.
          ...(workspace.teams.settings ? {} : { keptGuestNotPathfinder: Object.fromEntries(existingGuests.filter((guest) => keptGuestIds.includes(guest.guestId!) && youthAgeRange(guest.ageOnEventDate)).map((guest) => [guest.guestId!, keptMarks[guest.guestId!] === true])) }),
          newGuests,
          rosterAges: typedAges,
          // Only ages the director changed from where they started are saved back to the roster.
          saveAgeToRosterIds: Object.keys(typedAges).filter((memberId) => !saveAgeOff.includes(memberId) && typedAges[memberId] !== startingAges[memberId]),
          attendeeResponses: Object.fromEntries(attendees.map((attendee) => [attendee.clientId, attendee.responses])),
          ...(locationId && locationId !== currentLocationId ? { locationId } : {}),
          // Which of the club's teams this edit is for (#809); empty, so left out, on an event without teams.
          ...(workspace.registration.teamKey ? { teamKey: workspace.registration.teamKey } : {}),
    };
    // One request id for an unchanged edit until it gets an answer, so Try again after a restart is
    // replayed, not repeated; a changed edit gets a new id (#1263).
    const signature = JSON.stringify(body);
    if (requestIdRef.current?.signature !== signature) requestIdRef.current = { id: crypto.randomUUID(), signature };
    const response = await submitJson(
      `/api/attendee/clubs/${encodeURIComponent(organizationId)}/events/${encodeURIComponent(workspace.event.id)}/registration`,
      { clientRequestId: requestIdRef.current.id, ...body },
      { method: "PATCH", idempotent: true },
    );
    if (response.unavailable) return { ok: false as const, unavailable: true as const, message: String(response.body.message ?? ""), issues: [] as FormIssue[] };
    requestIdRef.current = null;
    if (response.ok) return { ok: true as const };
    const result = response.body as {
      message?: string;
      issues?: Array<{ key?: unknown; message?: unknown; clientId?: unknown }>;
    };
    const issues: FormIssue[] = (Array.isArray(result.issues) ? result.issues : []).flatMap((issue) => {
      if (typeof issue.key !== "string" || typeof issue.message !== "string") return [];
      const index = typeof issue.clientId === "string" ? attendees.findIndex((attendee) => attendee.clientId === issue.clientId) : -1;
      return [index >= 0
        ? { key: issue.key, message: issue.message, path: `attendees.${index}.responses.${issue.key}`, attendeeIndex: index }
        : { key: issue.key, message: issue.message, attendeeIndex: null }];
    });
    return { ok: false as const, message: result.message ?? "That change couldn't be saved. Refresh and try again.", issues };
  }, [organizationId, workspace.event.id, workspace.registration.updatedAt, workspace.registration.teamKey, selectedMemberIds, keptOffRosterIds, keptGuestIds, keptMarks, existingGuests, workspace.teams.settings, newGuests, typedAges, startingAges, saveAgeOff, locationId, currentLocationId]);

  // Answers as registered, by client id, so an old answer left alone never blocks the edit (#855).
  const previousResponses = useMemo(() => Object.fromEntries([
    ...workspace.roster.flatMap((person) => {
      const current = registeredByMemberId.get(person.memberId);
      return current ? [[clubAttendeeClientId(person.memberId), current.responses as FormResponses] as const] : [];
    }),
    ...offRoster.map((attendee) => [clubExistingAttendeeClientId(attendee.attendeeId), attendee.responses as FormResponses] as const),
    ...existingGuests.map((guest) => [clubGuestClientId(guest.guestId!), guest.responses as FormResponses] as const),
  ]), [workspace.roster, registeredByMemberId, offRoster, existingGuests]);

  // People priced at nothing (#2080), as the server prices them: a kept coach whose seat and charge are on another team, and
  // a roster coach being added who is already counted with another team of the club.
  const unpricedClientIds = useMemo(() => [
    ...workspace.roster.flatMap((person) => {
      const current = registeredByMemberId.get(person.memberId);
      const uncounted = current ? current.countsForEvent === false : person.countedWithAnotherTeam;
      return uncounted ? [clubAttendeeClientId(person.memberId)] : [];
    }),
    ...offRoster.flatMap((attendee) => (attendee.countsForEvent === false ? [clubExistingAttendeeClientId(attendee.attendeeId)] : [])),
    ...existingGuests.flatMap((guest) => (guest.countsForEvent === false ? [clubGuestClientId(guest.guestId!)] : [])),
  ], [workspace.roster, registeredByMemberId, offRoster, existingGuests]);

  const club = useMemo(() => ({
    initialAttendees,
    previousResponses,
    previousRegistrationResponses: workspace.registration.registrationResponses as FormResponses,
    lockedAttendeeFieldKeys: workspace.lockedAttendeeFieldKeys,
    unpricedClientIds,
    submitUrl: "",
    onDraftChange,
    submitEdit,
    submitLabel: "Save changes",
    onSubmitted: () => {
      allowNextNavigation();
      setOpen(false);
      setJustReopened(false);
      setStep("who");
      router.refresh();
    },
  }), [initialAttendees, previousResponses, workspace.registration.registrationResponses, workspace.lockedAttendeeFieldKeys, unpricedClientIds, onDraftChange, submitEdit, router, allowNextNavigation]);

  // Reopening confirms itself: scroll to and highlight the roster section (#571 F-23).
  useEffect(() => {
    if (!open || step !== "who") return;
    revealRosterSection(rosterSectionRef.current, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const timer = window.setTimeout(() => setHighlightRoster(false), REOPEN_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) {
    return (
      <button className="secondary-button" onClick={() => { setHighlightRoster(true); setJustReopened(true); setOpen(true); }} type="button">
        <Pencil aria-hidden="true" size={14} /> Reopen to add or remove people
      </button>
    );
  }

  if (step === "form") {
    const { experience } = workspace;
    return (
      <div className="club-roster-stack">
        <div className="club-registration-toolbar">
          <button className="secondary-button" onClick={() => { setStep("who"); scrollToStepTop(); }} type="button">
            <ArrowLeft aria-hidden="true" size={15} /> Change who&apos;s going
          </button>
          <span className="public-registration-eyebrow">Step 2 of 2 · Their answers</span>
        </div>
        <PublicRegistrationForm
          choiceUsage={experience.choiceUsage}
          club={club}
          event={experience.event}
          form={attendeeForm}
          initialResponses={workspace.registration.registrationResponses as FormResponses}
          lifecycle={{ ...experience.lifecycle, capacityDecision: "REGISTER" }}
          pricingDate={experience.pricingDate}
        />
      </div>
    );
  }

  return (
    <section
      aria-labelledby="club-edit-title"
      className={`public-manage-card${highlightRoster ? " club-roster-highlight" : ""}`}
      id="club-edit-roster"
      ref={rosterSectionRef}
      tabIndex={-1}
    >
      {justReopened && <div className="inline-notice success" role="status"><Check aria-hidden="true" size={15} /> {REOPEN_NOTICE}</div>}
      <div className="public-manage-card-heading club-roster-heading">
        <div>
          <p className="public-registration-eyebrow">Step 1 of 2 · Who&apos;s going</p>
          <h2 id="club-edit-title">Add or remove people</h2>
          <p className="field-help">
            Re-tick who&apos;s going. Next you can check and change their answers.
          </p>
        </div>
        <span className="count-badge">{`${goingCount} chosen`}</span>
      </div>
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      <ClubLocationPicker currentId={currentLocationId} locations={locationChoices} onChange={setLocationId} value={locationId} />
      {agesAttempted && missingAges.length > 0 && (
        <MissingAgeSummary missing={missingAges} />
      )}
      <ul className="club-going-list">
        {workspace.roster.map((person) => (
          <li key={person.memberId}>
            <label className="checkbox-label">
              <input
                checked={selectedMemberIds.includes(person.memberId)}
                onChange={() => setSelectedMemberIds((current) => toggle(current, person.memberId))}
                type="checkbox"
              />
              <span>
                <strong translate="no">{person.lastName}, {person.firstName}</strong>
                {person.ageOnEventDate !== null && <small>Age <span translate="no">{person.ageOnEventDate}</span></small>}
              </span>
            </label>
            {person.ageOnEventDate === null && selectedMemberIds.includes(person.memberId) && (
              <ClubRosterAgeField
                attempted={agesAttempted}
                error={ageInputProblem(person, ageText, rosterAges)}
                memberId={person.memberId}
                value={ageInputValue(person, ageText, rosterAges)}
                onAge={(raw) => changeAge(person.memberId, raw)}
                onSaveToRoster={(save) => setSaveAgeOff((current) => (save ? current.filter((id) => id !== person.memberId) : [...current.filter((id) => id !== person.memberId), person.memberId]))}
                href={rosterHrefFromRegistration(organizationId, workspace.event.id)}
                newTab
                dateText={workspace.event.ageAsOf ? formatCalendarDate(workspace.event.ageDate) : undefined}
                organizationId={organizationId}
                saveToRoster={!saveAgeOff.includes(person.memberId)}
              />
            )}
          </li>
        ))}
      </ul>
      {offRoster.length > 0 && (
        <section className="club-guest-section" aria-labelledby="club-edit-off-roster-title">
          <div className="club-roster-tools">
            <span>
              <strong id="club-edit-off-roster-title">No longer on your club roster</strong>
              <small className="field-help"> Registered, but since removed from your roster. Untick anyone who isn&apos;t going.</small>
            </span>
          </div>
          <ul className="club-going-list">
            {offRoster.map((attendee) => (
              <li key={attendee.attendeeId}>
                <label className="checkbox-label">
                  <input
                    checked={keptOffRosterIds.includes(attendee.attendeeId)}
                    onChange={() => setKeptOffRosterIds((current) => toggle(current, attendee.attendeeId))}
                    type="checkbox"
                  />
                  <span>
                    <strong translate="no">{attendee.lastName}, {attendee.firstName}</strong>
                    {attendee.ageOnEventDate !== null && <small>Age <span translate="no">{attendee.ageOnEventDate}</span></small>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="club-guest-section" aria-labelledby="club-edit-guests-title">
        <div className="club-roster-tools">
          <span>
            <strong id="club-edit-guests-title">Not on your roster</strong>
            <small className="field-help"> For this event only.</small>
          </span>
          {!addingGuest && (
            <button className="secondary-button" onClick={() => { setError(""); setGuestTypeProblem(""); setGuestAgeText(""); setAddingGuest(true); }} type="button">
              <UserPlus aria-hidden="true" size={14} /> Add a person for this event
            </button>
          )}
        </div>
        {(existingGuests.length > 0 || newGuests.length > 0) && (
          <ul className={styles.list}>
            {existingGuests.map((guest) => keptGuestIds.includes(guest.guestId!) && (
              <li className={styles.row} key={guest.guestId}>
                <span className={styles.who}>
                  <strong translate="no">{guest.lastName}, {guest.firstName}</strong>
                  <small>This event only{guest.guestChild ? " · Child" : ""}{keptMarks[guest.guestId!] ? clubMemberWording(" · Youth guest (not a Pathfinder)", workspace.clubKind) : ""}{guest.ageOnEventDate !== null ? <> · Age <span translate="no">{guest.ageOnEventDate}</span></> : ""}</small>
                </span>
                {!workspace.teams.settings && youthAgeRange(guest.ageOnEventDate) && (
                  <label className={styles.mark}>
                    <input checked={keptMarks[guest.guestId!] === true} onChange={(event) => { const checked = event.currentTarget.checked; setKeptMarks((current) => ({ ...current, [guest.guestId!]: checked })); }} type="checkbox" />
                    <span>{clubMemberWording("Not a Pathfinder (for example, a sibling who isn't in the club)", workspace.clubKind)}</span>
                  </label>
                )}
                <button aria-label={`Remove ${guest.firstName} ${guest.lastName}`} className="text-button" onClick={() => setKeptGuestIds((current) => current.filter((id) => id !== guest.guestId))} type="button">
                  <Trash2 aria-hidden="true" size={14} /> Remove
                </button>
              </li>
            ))}
            {newGuests.map((guest) => (
              <li className={styles.row} key={guest.id}>
                <span className={styles.who}>
                  <strong translate="no">{guest.lastName}, {guest.firstName}</strong>
                  <small>This event only · {guestIsYouthNotPathfinder(guest) ? clubMemberWording("Youth guest (not a Pathfinder) · ", workspace.clubKind) : guestIsChild(guest) ? "Child · " : ""}Age <span translate="no">{guest.age}</span></small>
                </span>
                <button aria-label={`Remove ${guest.firstName} ${guest.lastName}`} className="text-button" onClick={() => setNewGuests((current) => current.filter((candidate) => candidate.id !== guest.id))} type="button">
                  <Trash2 aria-hidden="true" size={14} /> Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        {addingGuest && (
          <form className="club-guest-form" onSubmit={addGuest}>
            <div className="form-grid two-column">
              <label>First name<input autoComplete="off" maxLength={80} name="firstName" required /></label>
              <label>Last name<input autoComplete="off" maxLength={80} name="lastName" required /></label>
              <label>{workspace.event.ageAsOf ? `Age on ${formatCalendarDate(workspace.event.ageDate)}` : "Age at the event"}<input {...ageInputAttributes} name="age" onChange={(event) => setGuestAgeText(event.currentTarget.value)} required type="number" value={guestAgeText} /></label>
              {!workspace.teams.settings && <ClubGuestTypeFields clubKind={workspace.clubKind} age={guestAgeText} error={guestTypeProblem} offersChild={offersChild} />}
              <label>Email (optional)<input aria-invalid={guestEmailProblem ? true : undefined} autoComplete="off" inputMode="email" maxLength={254} name="email" onBlur={(event) => setGuestEmailProblem(inlineFieldProblem("Email", "email", event.currentTarget.value.trim(), undefined, true).message)} type="email" />{guestEmailProblem && <small className="field-error" role="alert">{guestEmailProblem}</small>}</label>
            </div>
            <div className="club-registration-toolbar">
              <button className="secondary-button" onClick={() => { setError(""); setAddingGuest(false); }} type="button">Cancel</button>
              <button className="primary-button" type="submit"><UserPlus aria-hidden="true" size={15} /> Add</button>
            </div>
          </form>
        )}
      </section>
      <div className="club-registration-toolbar">
        <button className="secondary-button" onClick={() => { setJustReopened(false); setOpen(false); }} type="button">
          <X aria-hidden="true" size={15} /> Cancel
        </button>
        <button
          className="primary-button"
          disabled={goingCount === 0}
          onClick={() => {
            if (problemPerson) {
              setError("");
              setAgesAttempted(true);
              focusFirstMissingAge(ageFieldId(problemPerson.memberId), (id) => document.getElementById(id));
              return;
            }
            setAgesAttempted(false); setError(""); setJustReopened(false); setStep("form"); scrollToStepTop();
          }}
          type="button"
        >
          {continueButtonLabel({ missingAges: missingAges.length, goingCount, otherwiseDisabled: goingCount === 0 })} <ArrowRight aria-hidden="true" size={15} />
        </button>
      </div>
    </section>
  );
}
