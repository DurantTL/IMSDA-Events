"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import styles from "@/components/lodging-campus-map.module.css";
import { callLodging } from "@/components/lodging-assignments-panels";
import { useConfirm } from "@/components/use-confirm";
import { useEditedForms } from "@/components/use-edited-forms";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { HouseholdStripe } from "@/components/lodging-map-glance";
import { roomFill } from "@/modules/lodging/map-room-summary";
import { unitStatusLabels } from "@/modules/lodging/map-model";
import { defaultAssignReason, defaultMoveReason, isUnplacedActive, placementFor, singlePlaceBody } from "@/modules/lodging/placement-request";
import type { AssignmentWorkspaceView, OccupantCard, PersonCard, UnitCard } from "@/modules/lodging/assignment-view";

/**
 * The room panel and the place and move controls shared by the staff Map views (#779): the picture map
 * (`lodging-campus-map.tsx`) and the floor plan (`lodging-floor-plan.tsx`). From the panel, staff place a guest who is not
 * placed yet in a room, or move a placed guest to another room. Both send the Assignments page's own request
 * (`POST /api/events/{eventId}/lodging/assignments`, `action: "place"`), so the server applies every rule (capacity, holds,
 * closures, conflicts, permissions) and its message is shown as it is. Everything else (the waitlist, households, bulk
 * fill, expected guests, cancel, transfer) stays on Assignments, which each room links to.
 */

/** The rooms a move can go to, grouped by building as Assignments groups them. */
export type RoomGroup = { key: string; name: string; units: UnitCard[] };

const shortNight = (night: string) => new Date(`${night}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** "Jun 2" or "Jun 2 to Jun 5". */
export const nightRange = (first: string, last: string) => (first === last ? shortNight(first) : `${shortNight(first)} to ${shortNight(last)}`);

/** How the Assignments page lists a person in its pickers. */
const personLabel = (person: PersonCard) => `${person.name}${person.registrationCode ? ` (${person.registrationCode})` : " (expected)"}${person.people > 1 ? ` x${person.people}` : ""}`;

export const isBlocked = (unit: UnitCard) => unit.status === "HELD" || unit.status === "UNAVAILABLE" || unit.status === "NOT_ASSIGNABLE";

export type Form = { kind: "place"; unitId: string } | { kind: "move"; unitId: string; assignmentId: string };

export type RoomTools = {
  busy: boolean;
  edits: ReturnType<typeof useEditedForms>;
  form: Form | null;
  people: PersonCard[];
  buildings: RoomGroup[];
  open: (form: Form, trigger: HTMLElement | null) => void;
  close: () => void;
  place: (person: PersonCard, unit: UnitCard) => void;
  move: (occupant: OccupantCard, unit: UnitCard, reason: string, target: UnitCard) => void;
  setHeading: (unitId: string, element: HTMLElement | null) => void;
};

function Occupant({ occupant, unit, tools, found, splitHere }: { occupant: OccupantCard; unit: UnitCard; tools: RoomTools; found: boolean; splitHere: boolean }) {
  const moving = tools.form?.kind === "move" && tools.form.assignmentId === occupant.assignmentId;
  const fieldId = `move-${occupant.assignmentId}`;
  return (
    <li className={found ? `${styles.householdPerson} ${styles.foundPerson}` : styles.householdPerson} style={{ ["--household" as string]: `var(--la-h${occupant.colorIndex})` }}>
      {found ? <span className="sr-only">Found: </span> : null}
      <span translate="no">{occupant.name}</span>
      {occupant.registrationCode ? ` (${occupant.registrationCode})` : " (expected guest)"}, {nightRange(occupant.firstNight, occupant.lastNight)}
      {occupant.people > 1 ? `, ${occupant.people} people` : ""}
      {occupant.inactive ? ", registration not active" : ""}
      {occupant.groundFloorNeeded || occupant.accessibleRoomNeeded ? ", needs ground floor" : ""}
      {splitHere ? <strong>, household split</strong> : null}
      <div className={styles.tools}>
        <button type="button" className={`secondary-button ${styles.action}`} disabled={tools.busy} aria-expanded={moving} onClick={(event) => (moving ? tools.close() : tools.open({ kind: "move", unitId: unit.eventUnitId, assignmentId: occupant.assignmentId }, event.currentTarget))}>
          {`Move ${occupant.name} to another room`}
        </button>
        {moving ? (
          <form className={styles.form} ref={tools.edits.gone(`move:${occupant.assignmentId}`)} onChange={tools.edits.track(`move:${occupant.assignmentId}`)} onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const target = tools.buildings.flatMap((building) => building.units).find((candidate) => candidate.eventUnitId === String(data.get("room")));
            if (target) tools.move(occupant, unit, String(data.get("reason") ?? defaultMoveReason), target);
          }}>
            <label htmlFor={`${fieldId}-room`}>{`Room for ${occupant.name}`}</label>
            <select id={`${fieldId}-room`} name="room" required defaultValue="">
              <option value="" disabled>Choose a room</option>
              {tools.buildings.map((building) => {
                const rooms = building.units.filter((candidate) => candidate.eventUnitId !== unit.eventUnitId && candidate.status !== "NOT_ASSIGNABLE");
                return rooms.length === 0 ? null : (
                  <optgroup key={building.key} label={building.name}>
                    {rooms.map((candidate) => <option key={candidate.eventUnitId} value={candidate.eventUnitId} disabled={isBlocked(candidate)}>{`${candidate.name}, ${unitStatusLabels[candidate.status]}`}</option>)}
                  </optgroup>
                );
              })}
            </select>
            <label htmlFor={`${fieldId}-reason`}>Reason</label>
            <input id={`${fieldId}-reason`} name="reason" defaultValue={defaultMoveReason} required maxLength={300} />
            <div className={styles.formButtons}>
              <button type="submit" className={`primary-button ${styles.action}`} disabled={tools.busy}>Move</button>
              <button type="button" className={`secondary-button ${styles.action}`} onClick={tools.close}>Cancel</button>
            </div>
          </form>
        ) : null}
      </div>
    </li>
  );
}

/** A room's name for messages and headings: the name alone, or with its building when another building has a room of the same name (Boys 103 and Girls 103). */
export function unitLabel(groups: readonly RoomGroup[], unit: UnitCard): string {
  const same = groups.filter((group) => group.units.some((candidate) => candidate.name === unit.name));
  if (same.length < 2) return unit.name;
  const own = groups.find((group) => group.units.some((candidate) => candidate.eventUnitId === unit.eventUnitId));
  return own ? `${own.name} ${unit.name}` : unit.name;
}

export function Room({ unit, eventId, tools, title = unit.name, foundKey = null, split }: { /** Occupants whose household is not all in one place. */ split?: ReadonlySet<string>; unit: UnitCard; eventId: string; tools: RoomTools; /** The guest that was searched for. */ foundKey?: string | null; /** What the room is called in its heading and buttons; the name alone when the panel already says which building. */ title?: string }) {
  const placing = tools.form?.kind === "place" && tools.form.unitId === unit.eventUnitId;
  const unplaced = tools.people.filter(isUnplacedActive);
  return (
    <li className={styles.room} data-unit={unit.eventUnitId}>
      <HouseholdStripe unit={unit} />
      <h3 ref={(element) => tools.setHeading(unit.eventUnitId, element)} tabIndex={-1}>{title}</h3>
      <ul className={styles.facts}>
        <li>{unit.beds || "No beds listed"}</li>
        <li>{unit.capacity === null ? "Sleeps: no fixed limit" : `Sleeps up to ${unit.capacity}`}</li>
        {roomFill(unit).text ? <li>Filled: {roomFill(unit).text}</li> : null}
        {unit.bathroom === "PRIVATE" ? <li>Private bath</li> : null}
        <li>{unitStatusLabels[unit.status]}{unit.extraBedding ? " (extra bedding)" : ""}</li>
      </ul>
      {unit.holdReasons.length > 0 ? <p className={styles.holds}>Hold: {unit.holdReasons.join("; ")}</p> : null}
      {unit.unavailableReason ? <p className={styles.holds}>Unavailable: {unit.unavailableReason}</p> : null}
      {unit.occupants.length > 0 ? <ul className={styles.people} aria-label={`Placed in ${title}`}>{unit.occupants.map((occupant) => <Occupant key={occupant.assignmentId} occupant={occupant} unit={unit} tools={tools} found={occupant.occupantKey === foundKey} splitHere={split?.has(occupant.occupantKey) ?? false} />)}</ul> : <p className={styles.noOne}>No one placed for this event.</p>}
      {!isBlocked(unit) ? (
        <div className={styles.tools}>
          <button type="button" className={`secondary-button ${styles.action}`} disabled={tools.busy || unplaced.length === 0} aria-expanded={placing} onClick={(event) => (placing ? tools.close() : tools.open({ kind: "place", unitId: unit.eventUnitId }, event.currentTarget))}>
            {`Place a guest in ${title}`}
          </button>
          {unplaced.length === 0 ? <p className={styles.noOne}>No one is waiting for a room.</p> : null}
          {placing ? (
            <form className={styles.form} ref={tools.edits.gone(`place:${unit.eventUnitId}`)} onChange={tools.edits.track(`place:${unit.eventUnitId}`)} onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              const person = unplaced.find((candidate) => candidate.occupantKey === String(new FormData(event.currentTarget).get("guest")));
              if (person) tools.place(person, unit);
            }}>
              <label htmlFor={`place-${unit.eventUnitId}`}>{`Guest for ${title}`}</label>
              <select id={`place-${unit.eventUnitId}`} name="guest" required defaultValue="">
                <option value="" disabled>Choose a guest</option>
                {unplaced.map((person) => <option key={person.occupantKey} value={person.occupantKey}>{personLabel(person)}</option>)}
              </select>
              <div className={styles.formButtons}>
                <button type="submit" className={`primary-button ${styles.action}`} disabled={tools.busy}>Place</button>
                <button type="button" className={`secondary-button ${styles.action}`} onClick={tools.close}>Cancel</button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}
      <Link className={styles.roomLink} href={`/more/lodging/assignments?event=${encodeURIComponent(eventId)}`}>{`Go to Assignments for ${title}`}</Link>
    </li>
  );
}

type Message = { text: string; error: boolean };

/**
 * The place and move state for a map view: which form is open, what the server said, and the buttons' actions. After a
 * save the view is rebuilt from the workspace the Assignments API returns, through `onWorkspace`, as Assignments does.
 */
export function useRoomTools({ eventId, nights, people, groups, onWorkspace }: { eventId: string; nights: string[]; people: PersonCard[]; groups: RoomGroup[]; onWorkspace: (workspace: AssignmentWorkspaceView) => void }) {
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const trigger = useRef<HTMLElement | null>(null);
  const headings = useRef(new Map<string, HTMLElement>());
  const base = `/api/events/${eventId}/lodging`;
  // A chosen guest or room, or an edited reason, is typed work until it is sent or cancelled (#1468).
  const edits = useEditedForms();
  useUnsavedChangesGuard(edits.dirty);

  const close = () => { setForm(null); trigger.current?.focus(); };

  /** Send one place or move to the Assignments endpoint and show what the server says. Same notice and warning wording as Assignments. */
  async function send(target: UnitCard, body: ReturnType<typeof singlePlaceBody>, success: string, unitId: string) {
    setBusy(true); setMessage(null);
    try {
      const result = await callLodging(`${base}/assignments`, "POST", body);
      if (result.workspace) onWorkspace(result.workspace as AssignmentWorkspaceView);
      const warnings = (result.result as { warnings?: Array<{ unitName: string; beds: number; people: number }> } | undefined)?.warnings ?? [];
      setMessage({ text: warnings.length === 0 ? success : `${success} Warning: ${warnings.map((warning) => `${warning.unitName} has ${warning.people} people for ${warning.beds} bed${warning.beds === 1 ? "" : "s"}; the party is bringing extra bedding`).join("; ")}.`, error: false });
      setForm(null);
      window.setTimeout(() => (headings.current.get(target.eventUnitId) ?? headings.current.get(unitId))?.focus(), 0);
    } catch (cause) {
      setMessage({ text: cause instanceof Error ? cause.message : "That could not be saved.", error: true });
    } finally { setBusy(false); }
  }

  /** The Assignments page asks before a special-use room; the same words here. */
  async function confirmSpecialUse(unit: UnitCard, person: PersonCard) {
    if (!unit.specialUse) return false;
    const yes = await confirm({
      title: `${unitLabel(groups, unit)} is a special-use room`,
      body: <p>It is set aside for a particular group. Place {person.name} there anyway?</p>,
      confirmLabel: "Yes, place them there",
      cancelLabel: "No, keep my selection",
    });
    return yes ? true : null;
  }

  const tools: RoomTools = {
    busy,
    edits,
    form,
    people,
    buildings: groups,
    open: (next, element) => { trigger.current = element; setMessage(null); setForm(next); },
    close,
    setHeading: (unitId, element) => { if (element) headings.current.set(unitId, element); else headings.current.delete(unitId); },
    place: (person, unit) => {
      void (async () => {
        const confirmed = await confirmSpecialUse(unit, person);
        if (confirmed === null) return;
        const placement = placementFor(person, nights, { kind: "UNIT", eventUnitId: unit.eventUnitId }, "ASSIGN", confirmed);
        await send(unit, singlePlaceBody(placement, defaultAssignReason), `${person.name} placed in ${unitLabel(groups, unit)}.`, unit.eventUnitId);
      })();
    },
    move: (occupant, from, reason, target) => {
      const person = people.find((candidate) => candidate.occupantKey === occupant.occupantKey);
      const current = person?.placements.find((entry) => entry.assignmentId === occupant.assignmentId);
      if (!person || !current) { setMessage({ text: "That placement is no longer there. Reload the map.", error: true }); return; }
      void (async () => {
        const confirmed = await confirmSpecialUse(target, person);
        if (confirmed === null) return;
        const placement = placementFor(person, nights, { kind: "UNIT", eventUnitId: target.eventUnitId }, "MOVE", confirmed, { first: current.firstNight, last: current.lastNight });
        await send(target, singlePlaceBody(placement, reason), `${person.name} moved.`, from.eventUnitId);
      })();
    },
  };

  return { tools, message, confirmDialog };
}

/** The polite live region that reads out what the server said about a place or move. */
export function RoomMessage({ message }: { message: Message | null }) {
  return (
    <div role="status" aria-live="polite" className={styles.live}>
      {message ? <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : undefined}>{message.text}</p> : null}
    </div>
  );
}
