"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import styles from "@/components/lodging-campus-map.module.css";
import { LodgingMapFind } from "@/components/lodging-map-find";
import { GuestTotals, RoomsBar } from "@/components/lodging-map-glance";
import { MapPin } from "@/components/lodging-map-pin";
import { Room, RoomMessage, useRoomTools } from "@/components/lodging-map-room-panel";
import { splitHouseholdKeys } from "@/modules/lodging/map-room-summary";
import { buildFindEntries, foundLine, stillThere, type FindEntry, type FindPlace } from "@/modules/lodging/map-find";
import { buildCampusMapView, buildingStatusLabels, buildingStatusMarks, type BuildingMapStatus, type CampusMapView, type MapBuilding } from "@/modules/lodging/map-model";

/**
 * The staff campus map (#779): a picture of the property with one button over each building, the same buildings as a
 * list (for phones, screen readers and a missing image), and a panel for the chosen building. The panel and the place and
 * move controls are shared with the floor plan (`lodging-map-room-panel.tsx`).
 */

const statusOrder: BuildingMapStatus[] = ["AVAILABLE", "PARTLY_FULL", "FULL", "HELD", "UNAVAILABLE"];

const buildingSummary = (building: MapBuilding) =>
  `${buildingStatusLabels[building.status]}, ${building.counts.available} of ${building.counts.rooms} ${building.counts.rooms === 1 ? "room" : "rooms"} available`;

export function LodgingCampusMap({ map: initialMap, eventId }: { map: CampusMapView; eventId: string }) {
  // The map is rebuilt from the workspace the Assignments API returns after each save, as the Assignments page does.
  const [source, setSource] = useState(initialMap);
  const [map, setMap] = useState(initialMap);
  if (source !== initialMap) { setSource(initialMap); setMap(initialMap); }
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const { tools, message, confirmDialog } = useRoomTools({ eventId, nights: map.nights, people: map.people, groups: map.buildings, onWorkspace: (workspace) => setMap(buildCampusMapView(workspace, map.layout)) });
  const split = splitHouseholdKeys(map.people);
  const selected = map.buildings.find((building) => building.key === selectedKey) ?? null;
  const placed = map.buildings.filter((building) => building.point);
  const countOf = (status: BuildingMapStatus) => map.buildings.filter((building) => building.status === status).length;
  const [sought, setFound] = useState<{ occupantKey: string; unitId: string } | null>(null);
  const panel = useRef<HTMLElement | null>(null);
  // The mark follows the current view: once the guest is moved out of that room it goes.
  const found = stillThere(map.buildings, sought);
  const choose = (key: string) => { setFound(null); setSelectedKey((current) => (current === key ? null : key)); };
  const find = (entry: FindEntry, place: FindPlace) => {
    setSelectedKey(place.buildingKey);
    setFound({ occupantKey: entry.occupantKey, unitId: place.unitId });
    // The building's panel has to be drawn before its room can take focus.
    window.setTimeout(() => {
      const heading = panel.current?.querySelector<HTMLElement>(`[data-unit="${place.unitId}"] h3`);
      heading?.scrollIntoView?.({ block: "center" });
      heading?.focus();
    }, 0);
  };

  return (
    <div className={`${styles.wrap} lodging-household-colors`}>
      {confirmDialog}
      <GuestTotals people={map.people} />
      <p className={styles.summary}>
        <strong>{map.availableRooms} available</strong>
        <span>of {map.totalRooms} {map.totalRooms === 1 ? "room" : "rooms"} with no one placed</span>
      </p>
      <ul className={styles.legend} aria-label="Building status key">
        {statusOrder.map((status) => <li key={status}><span className={styles.swatch} data-status={status} aria-hidden="true" />{buildingStatusLabels[status]}: {countOf(status)}</li>)}
      </ul>
      <LodgingMapFind entries={buildFindEntries(map.buildings, map.people)} found={foundLine(map.buildings, found)} onFind={find} />
      <div className={styles.layout}>
        <div className={styles.mapColumn}>
          <figure className={`${styles.figure} ${styles.mapOnly}`}>
            <Image className={styles.image} src={map.layout.image.src} alt={map.layout.image.alt} width={map.layout.image.width} height={map.layout.image.height} sizes="(min-width: 1100px) 60vw, 100vw" />
            {placed.map((building) => (
              <MapPin
                key={building.key}
                name={building.name}
                status={building.status}
                label={`${building.name} ${buildingStatusMarks[building.status]}: ${buildingSummary(building)}`}
                point={building.point!}
                pressed={selectedKey === building.key}
                found={building.units.some((unit) => unit.eventUnitId === found?.unitId)}
                units={building.units}
                onClick={() => choose(building.key)}
              />
            ))}
          </figure>
          <p className={`${styles.note} ${styles.listNote}`}>The picture is hidden on a narrow screen. Choose a building from the list.</p>
          <ul className={styles.list} aria-label={`${map.propertyName} buildings`}>
            {map.buildings.map((building) => (
              <li key={building.key}>
                <button type="button" className={styles.row} data-status={building.status} aria-pressed={selectedKey === building.key} onClick={() => choose(building.key)}>
                  <span className={styles.rowName}>{building.name}</span>
                  <span className={styles.rowMeta}>{buildingSummary(building)}{building.point ? "" : ". Not shown on the picture"}</span>
                  <span className={styles.rowBar}><RoomsBar units={building.units} /></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <section className={styles.panel} aria-label="Selected building" ref={panel}>
          <RoomMessage message={message} />
          {selected ? (
            <>
              <h2>{selected.name}</h2>
              <p className={styles.panelStatus}>{buildingSummary(selected)}</p>
              <ul className={styles.rooms}>{selected.units.map((unit) => <Room key={unit.eventUnitId} split={split} unit={unit} eventId={eventId} tools={tools} foundKey={found?.unitId === unit.eventUnitId ? found.occupantKey : null} />)}</ul>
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
