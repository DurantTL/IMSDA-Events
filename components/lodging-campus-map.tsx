"use client";

import Image from "next/image";
import Link from "next/link";
import { useState } from "react";
import styles from "@/components/lodging-campus-map.module.css";
import { buildingStatusLabels, buildingStatusMarks, unitStatusLabels, type BuildingMapStatus, type CampusMapView, type MapBuilding } from "@/modules/lodging/map-model";
import type { OccupantCard, UnitCard } from "@/modules/lodging/assignment-view";

/**
 * The staff campus map (#779), read only: a picture of the property with one button over each building, the same
 * buildings as a list (for phones, screen readers and a missing image), and a panel for the chosen building. Nothing here
 * assigns or moves anyone; each room links to Assignments for the event.
 */

const statusOrder: BuildingMapStatus[] = ["AVAILABLE", "PARTLY_FULL", "FULL", "HELD", "UNAVAILABLE"];

const shortNight = (night: string) => new Date(`${night}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const range = (first: string, last: string) => (first === last ? shortNight(first) : `${shortNight(first)} to ${shortNight(last)}`);

const buildingSummary = (building: MapBuilding) =>
  `${buildingStatusLabels[building.status]}, ${building.counts.available} of ${building.counts.rooms} ${building.counts.rooms === 1 ? "room" : "rooms"} available`;

function Occupant({ occupant }: { occupant: OccupantCard }) {
  return (
    <li>
      {occupant.name}
      {occupant.registrationCode ? ` (${occupant.registrationCode})` : " (expected guest)"}, {range(occupant.firstNight, occupant.lastNight)}
      {occupant.people > 1 ? `, ${occupant.people} people` : ""}
      {occupant.inactive ? ", registration not active" : ""}
      {occupant.groundFloorNeeded || occupant.accessibleRoomNeeded ? ", needs ground floor" : ""}
    </li>
  );
}

function Room({ unit, eventId }: { unit: UnitCard; eventId: string }) {
  return (
    <li className={styles.room}>
      <h3>{unit.name}</h3>
      <ul className={styles.facts}>
        <li>{unit.beds || "No beds listed"}</li>
        <li>{unit.capacity === null ? "Sleeps: no fixed limit" : `Sleeps up to ${unit.capacity}`}</li>
        <li>{unitStatusLabels[unit.status]}{unit.extraBedding ? " (extra bedding)" : ""}</li>
      </ul>
      {unit.holdReasons.length > 0 ? <p className={styles.holds}>Hold: {unit.holdReasons.join("; ")}</p> : null}
      {unit.unavailableReason ? <p className={styles.holds}>Unavailable: {unit.unavailableReason}</p> : null}
      {unit.occupants.length > 0 ? <ul className={styles.people} aria-label={`Placed in ${unit.name}`}>{unit.occupants.map((occupant) => <Occupant key={occupant.assignmentId} occupant={occupant} />)}</ul> : <p className={styles.noOne}>No one placed for this event.</p>}
      <Link className={styles.roomLink} href={`/more/lodging/assignments?event=${encodeURIComponent(eventId)}`}>{`Open ${unit.name} in Assignments`}</Link>
    </li>
  );
}

export function LodgingCampusMap({ map, eventId }: { map: CampusMapView; eventId: string }) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = map.buildings.find((building) => building.key === selectedKey) ?? null;
  const placed = map.buildings.filter((building) => building.point);
  const countOf = (status: BuildingMapStatus) => map.buildings.filter((building) => building.status === status).length;
  const choose = (key: string) => setSelectedKey((current) => (current === key ? null : key));

  return (
    <div className={styles.wrap}>
      <p className={styles.summary} role="status">
        <strong>{map.availableRooms} available</strong>
        <span>of {map.totalRooms} {map.totalRooms === 1 ? "room" : "rooms"} on every night of this event</span>
      </p>
      <ul className={styles.legend} aria-label="Building status key">
        {statusOrder.map((status) => <li key={status}><span className={styles.swatch} data-status={status} aria-hidden="true" />{buildingStatusLabels[status]}: {countOf(status)}</li>)}
      </ul>
      <div className={styles.layout}>
        <div className={styles.mapColumn}>
          <figure className={`${styles.figure} ${styles.mapOnly}`}>
            <Image className={styles.image} src={map.layout.image.src} alt={map.layout.image.alt} width={map.layout.image.width} height={map.layout.image.height} sizes="(min-width: 1100px) 60vw, 100vw" priority />
            {placed.map((building) => (
              <button
                key={building.key}
                type="button"
                className={styles.pin}
                data-status={building.status}
                style={{ left: `${building.point!.x}%`, top: `${building.point!.y}%` }}
                aria-pressed={selectedKey === building.key}
                aria-label={`${building.name}: ${buildingSummary(building)}`}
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
        <section className={styles.panel} aria-label="Selected building" aria-live="polite">
          {selected ? (
            <>
              <h2>{selected.name}</h2>
              <p className={styles.panelStatus}>{buildingSummary(selected)}</p>
              <ul className={styles.rooms}>{selected.units.map((unit) => <Room key={unit.eventUnitId} unit={unit} eventId={eventId} />)}</ul>
            </>
          ) : (
            <p className={styles.noOne}>Choose a building to see its rooms, beds, holds and who is placed. This map is for looking only; use Assignments to place or move guests.</p>
          )}
        </section>
      </div>
      <p className={styles.note}>The picture is not to scale. Rooms count as available when they are free on every night of this event.</p>
    </div>
  );
}
