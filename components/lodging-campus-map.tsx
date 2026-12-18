"use client";

import Image from "next/image";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import styles from "@/components/lodging-campus-map.module.css";
import { callLodging } from "@/components/lodging-assignments-panels";
import { useConfirm } from "@/components/use-confirm";
import { useEditedForms } from "@/components/use-edited-forms";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { buildCampusMapView, buildingStatusLabels, buildingStatusMarks, unitStatusLabels, type BuildingMapStatus, type CampusMapView, type MapBuilding } from "@/modules/lodging/map-model";
import { defaultAssignReason, defaultMoveReason, isUnplacedActive, placementFor, singlePlaceBody } from "@/modules/lodging/placement-request";
import type { AssignmentWorkspaceView, OccupantCard, PersonCard, UnitCard } from "@/modules/lodging/assignment-view";

/**
 * The staff campus map (#779): a picture of the property with one button over each building, the same buildings as a
 * list (for phones, screen readers and a missing image), and a panel for the chosen building. From the panel, staff place
 * a guest who is not placed yet in a room, or move a placed guest to another room. Both send the Assignments page's own
 * request (`POST /api/events/{eventId}/lodging/assignments`, `action: "place"`), so the server applies every rule
 * (capacity, holds, closures, conflicts, permissions) and its message is shown as it is. Everything else (the waitlist,
 * households, bulk fill, expected guests, cancel, transfer) stays on Assignments, which each room links to.
 */

const statusOrder: BuildingMapStatus[] = ["AVAILABLE", "PARTLY_FULL", "FULL", "HELD", "UNAVAILABLE"];

const shortNight = (night: string) => new Date(`${night}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const range = (first: string, last: string) => (first === last ? shortNight(first) : `${shortNight(first)} to ${shortNight(last)}`);

const buildingSummary = (building: MapBuilding) =>
  `${buildingStatusLabels[building.status]}, ${building.counts.available} of ${building.counts.rooms} ${building.counts.rooms === 1 ? "room" : "rooms"} available`;

/** How the Assignments page lists a person in its pickers. */
const personLabel = (person: PersonCard) => `${person.name}${person.registrationCode ? ` (${person.registrationCode})` : " (expected)"}${person.people > 1 ? ` x${person.people}` : ""}`;

const isBlocked = (unit: UnitCard) => unit.status === "HELD" || unit.status === "UNAVAILABLE" || unit.status === "NOT_ASSIGNABLE";

type Form = { kind: "place"; unitId: string } | { kind: "move"; unitId: string; assignmentId: string };

type RoomTools = {
  busy: boolean;
  edits: ReturnType<typeof useEditedForms>;
  form: Form | null;
  people: PersonCard[];
  buildings: MapBuilding[];
  open: (form: Form, trigger: HTMLElement | null) => void;
  close: () => void;
  place: (person: PersonCard, unit: UnitCard) => void;
  move: (occupant: OccupantCard, unit: UnitCard, reason: string, target: UnitCard) => void;
  setHeading: (unitId: string, element: HTMLElement | null) => void;
};

function Occupant({ occupant, unit, tools }: { occupant: OccupantCard; unit: UnitCard; tools: RoomTools }) {
  const moving = tools.form?.kind === "move" && tools.form.assignmentId === occupant.assignmentId;
  const fieldId = `move-${occupant.assignmentId}`;
  return (
    <li>
      {occupant.name}
      {occupant.registrationCode ? ` (${occupant.registrationCode})` : " (expected guest)"}, {range(occupant.firstNight, occupant.lastNight)}
      {occupant.people > 1 ? `, ${occupant.people} people` : ""}
      {occupant.inactive ? ", registration not active" : ""}
      {occupant.groundFloorNeeded || occupant.accessibleRoomNeeded ? ", needs ground floor" : ""}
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

function Room({ unit, eventId, tools }: { unit: UnitCard; eventId: string; tools: RoomTools }) {
  const placing = tools.form?.kind === "place" && tools.form.unitId === unit.eventUnitId;
  const unplaced = tools.people.filter(isUnplacedActive);
  return (
    <li className={styles.room}>
      <h3 ref={(element) => tools.setHeading(unit.eventUnitId, element)} tabIndex={-1}>{unit.name}</h3>
      <ul className={styles.facts}>
        <li>{unit.beds || "No beds listed"}</li>
        <li>{unit.capacity === null ? "Sleeps: no fixed limit" : `Sleeps up to ${unit.capacity}`}</li>
        <li>{unitStatusLabels[unit.status]}{unit.extraBedding ? " (extra bedding)" : ""}</li>
      </ul>
      {unit.holdReasons.length > 0 ? <p className={styles.holds}>Hold: {unit.holdReasons.join("; ")}</p> : null}
      {unit.unavailableReason ? <p className={styles.holds}>Unavailable: {unit.unavailableReason}</p> : null}
      {unit.occupants.length > 0 ? <ul className={styles.people} aria-label={`Placed in ${unit.name}`}>{unit.occupants.map((occupant) => <Occupant key={occupant.assignmentId} occupant={occupant} unit={unit} tools={tools} />)}</ul> : <p className={styles.noOne}>No one placed for this event.</p>}
      {!isBlocked(unit) ? (
        <div className={styles.tools}>
          <button type="button" className={`secondary-button ${styles.action}`} disabled={tools.busy || unplaced.length === 0} aria-expanded={placing} onClick={(event) => (placing ? tools.close() : tools.open({ kind: "place", unitId: unit.eventUnitId }, event.currentTarget))}>
            {`Place a guest in ${unit.name}`}
          </button>
          {unplaced.length === 0 ? <p className={styles.noOne}>No one is waiting for a room.</p> : null}
          {placing ? (
            <form className={styles.form} ref={tools.edits.gone(`place:${unit.eventUnitId}`)} onChange={tools.edits.track(`place:${unit.eventUnitId}`)} onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              const person = unplaced.find((candidate) => candidate.occupantKey === String(new FormData(event.currentTarget).get("guest")));
              if (person) tools.place(person, unit);
            }}>
              <label htmlFor={`place-${unit.eventUnitId}`}>{`Guest for ${unit.name}`}</label>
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
      <Link className={styles.roomLink} href={`/more/lodging/assignments?event=${encodeURIComponent(eventId)}`}>{`Go to Assignments for ${unit.name}`}</Link>
    </li>
  );
}

export function LodgingCampusMap({ map: initialMap, eventId }: { map: CampusMapView; eventId: string }) {
  // The map is rebuilt from the workspace the Assignments API returns after each save, as the Assignments page does.
  const [source, setSource] = useState(initialMap);
  const [map, setMap] = useState(initialMap);
  if (source !== initialMap) { setSource(initialMap); setMap(initialMap); }
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const trigger = useRef<HTMLElement | null>(null);
  const headings = useRef(new Map<string, HTMLElement>());
  const base = `/api/events/${eventId}/lodging`;
  // A chosen guest or room, or an edited reason, is typed work until it is sent or cancelled (#1468).
  const edits = useEditedForms();
  useUnsavedChangesGuard(edits.dirty);
  const selected = map.buildings.find((building) => building.key === selectedKey) ?? null;
  const placed = map.buildings.filter((building) => building.point);
  const countOf = (status: BuildingMapStatus) => map.buildings.filter((building) => building.status === status).length;
  const choose = (key: string) => setSelectedKey((current) => (current === key ? null : key));

  const close = () => { setForm(null); trigger.current?.focus(); };

  /** Send one place or move to the Assignments endpoint and show what the server says. Same notice and warning wording as Assignments. */
  async function send(target: UnitCard, body: ReturnType<typeof singlePlaceBody>, success: string, unitId: string) {
    setBusy(true); setMessage(null);
    try {
      const result = await callLodging(`${base}/assignments`, "POST", body);
      if (result.workspace) setMap(buildCampusMapView(result.workspace as AssignmentWorkspaceView, map.layout));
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
      title: `${unit.name} is a special-use room`,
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
    people: map.people,
    buildings: map.buildings,
    open: (next, element) => { trigger.current = element; setMessage(null); setForm(next); },
    close,
    setHeading: (unitId, element) => { if (element) headings.current.set(unitId, element); else headings.current.delete(unitId); },
    place: (person, unit) => {
      void (async () => {
        const confirmed = await confirmSpecialUse(unit, person);
        if (confirmed === null) return;
        const placement = placementFor(person, map.nights, { kind: "UNIT", eventUnitId: unit.eventUnitId }, "ASSIGN", confirmed);
        await send(unit, singlePlaceBody(placement, defaultAssignReason), `${person.name} placed in ${unit.name}.`, unit.eventUnitId);
      })();
    },
    move: (occupant, from, reason, target) => {
      const person = map.people.find((candidate) => candidate.occupantKey === occupant.occupantKey);
      const current = person?.placements.find((entry) => entry.assignmentId === occupant.assignmentId);
      if (!person || !current) { setMessage({ text: "That placement is no longer there. Reload the map.", error: true }); return; }
      void (async () => {
        const confirmed = await confirmSpecialUse(target, person);
        if (confirmed === null) return;
        const placement = placementFor(person, map.nights, { kind: "UNIT", eventUnitId: target.eventUnitId }, "MOVE", confirmed, { first: current.firstNight, last: current.lastNight });
        await send(target, singlePlaceBody(placement, reason), `${person.name} moved.`, from.eventUnitId);
      })();
    },
  };

  return (
    <div className={styles.wrap}>
      {confirmDialog}
      <p className={styles.summary}>
        <strong>{map.availableRooms} available</strong>
        <span>of {map.totalRooms} {map.totalRooms === 1 ? "room" : "rooms"} with no one placed</span>
      </p>
      <ul className={styles.legend} aria-label="Building status key">
        {statusOrder.map((status) => <li key={status}><span className={styles.swatch} data-status={status} aria-hidden="true" />{buildingStatusLabels[status]}: {countOf(status)}</li>)}
      </ul>
      <div className={styles.layout}>
        <div className={styles.mapColumn}>
          <figure className={`${styles.figure} ${styles.mapOnly}`}>
            <Image className={styles.image} src={map.layout.image.src} alt={map.layout.image.alt} width={map.layout.image.width} height={map.layout.image.height} sizes="(min-width: 1100px) 60vw, 100vw" />
            {placed.map((building) => (
              <button
                key={building.key}
                type="button"
                className={styles.pin}
                data-status={building.status}
                style={{ left: `${building.point!.x}%`, top: `${building.point!.y}%` }}
                aria-pressed={selectedKey === building.key}
                aria-label={`${building.name} ${buildingStatusMarks[building.status]}: ${buildingSummary(building)}`}
                onClick={() => choose(building.key)}
              >
                <span className={styles.pinName}>{building.name}</span>
                <span className={styles.pinMark}>{buildingStatusMarks[building.status]}</span>
              </button>
            ))}
          </figure>
          <p className={`${styles.note} ${styles.listNote}`}>The picture is hidden on a narrow screen. Choose a building from the list.</p>
          <ul className={styles.list} aria-label={`${map.propertyName} buildings`}>
            {map.buildings.map((building) => (
              <li key={building.key}>
                <button type="button" className={styles.row} data-status={building.status} aria-pressed={selectedKey === building.key} onClick={() => choose(building.key)}>
                  <span className={styles.rowName}>{building.name}</span>
                  <span className={styles.rowMeta}>{buildingSummary(building)}{building.point ? "" : ". Not shown on the picture"}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <section className={styles.panel} aria-label="Selected building">
          <div role="status" aria-live="polite" className={styles.live}>
            {message ? <p className={message.error ? styles.error : styles.notice} role={message.error ? "alert" : undefined}>{message.text}</p> : null}
          </div>
          {selected ? (
            <>
              <h2>{selected.name}</h2>
              <p className={styles.panelStatus}>{buildingSummary(selected)}</p>
              <ul className={styles.rooms}>{selected.units.map((unit) => <Room key={unit.eventUnitId} unit={unit} eventId={eventId} tools={tools} />)}</ul>
            </>
          ) : (
            <p className={styles.noOne}>Choose a building to see its rooms, beds, holds and who is placed. Then place a guest in a room or move someone to another room.</p>
          )}
        </section>
      </div>
      <p className={styles.note}>The picture is not to scale. A room counts as available when no one is placed in it.</p>
    </div>
  );
}
