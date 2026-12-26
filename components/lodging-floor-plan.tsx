"use client";

import Image from "next/image";
import { createContext, useContext, useRef, useState } from "react";
import shared from "@/components/lodging-campus-map.module.css";
import styles from "@/components/lodging-floor-plan.module.css";
import { LodgingMapFind } from "@/components/lodging-map-find";
import { GuestTotals, HouseholdStripe, RoomGuestNames, RoomMarks, RoomMarksKey, RoomsBar } from "@/components/lodging-map-glance";
import { MapPin } from "@/components/lodging-map-pin";
import { Room, RoomMessage, unitLabel, useRoomTools } from "@/components/lodging-map-room-panel";
import { splitHouseholdKeys } from "@/modules/lodging/map-room-summary";
import { buildFindEntries, foundLine, stillThere, type FindEntry, type FindPlace } from "@/modules/lodging/map-find";
import type { UnitCard, UnitStatusWord } from "@/modules/lodging/assignment-view";
import { buildFloorPlanView, buildingStatusLabels, buildingStatusMarks, unitStatusLabels, type FloorPlanBody, type FloorPlanTab, type FloorPlanView } from "@/modules/lodging/map-model";

/**
 * The staff floor plan (#779, Sunnydale Academy): a schematic of each building, floor by floor, with the rooms either side
 * of the hallway, the RV sites in their double L and the tent areas. Every room is a real button whose text is its name
 * and its status word, so colour is never the only signal. Choosing one shows it in the same panel, with the same place and
 * move controls, as the picture map (`lodging-map-room-panel.tsx`). It is a sketch, not to scale. When the layout carries a
 * campus picture, each pinned building, the RV lot and the tents also has a pin on it: choosing a pin opens that building's
 * floor plan, and choosing a building in the list marks its pin. The list is the whole map on a narrow screen.
 */

const statusOrder: UnitStatusWord[] = ["AVAILABLE", "PARTIAL", "FULL", "OVER", "HELD", "UNAVAILABLE", "NOT_ASSIGNABLE"];

/** Whose households are split, and whether the cards are drawn small; every room card needs both. */
const CellView = createContext<{ split: ReadonlySet<string>; compact: boolean }>({ split: new Set(), compact: false });

const tabSummary = (tab: FloorPlanTab) => `${tab.counts.available} available`;

function Cells({ units, label, selectedId, foundId, onChoose }: { units: UnitCard[]; label: string; selectedId: string | null; foundId: string | null; onChoose: (unit: UnitCard) => void }) {
  const { split, compact } = useContext(CellView);
  return (
    <ul className={styles.cells} aria-label={label}>
      {units.map((unit) => (
        <li key={unit.eventUnitId}>
          <button type="button" className={styles.cell} data-status={unit.status} data-unit={unit.eventUnitId} data-found={foundId === unit.eventUnitId || undefined} aria-pressed={selectedId === unit.eventUnitId} onClick={() => onChoose(unit)}>
            <span className={styles.cellName}>{unit.name}</span>
            <span className={styles.cellStatus}>{unitStatusLabels[unit.status]}{unit.extraBedding ? " (extra bedding)" : ""}</span>
            <RoomMarks unit={unit} />
            {!compact && (unit.beds || unit.bathroom === "PRIVATE") ? <span className={styles.cellFacts}><span className="sr-only">, </span>{[unit.beds, unit.bathroom === "PRIVATE" ? "private bath" : ""].filter(Boolean).join(", ")}</span> : null}
            <RoomGuestNames unit={unit} split={split} compact={compact} />
            <HouseholdStripe unit={unit} />
            {foundId === unit.eventUnitId ? <span className={styles.foundTag}>Found<span className="sr-only">, the guest you searched for is here</span></span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Body({ tab, floorIndex, setFloorIndex, selectedId, foundId, onChoose }: { tab: FloorPlanTab; floorIndex: number; setFloorIndex: (index: number) => void; selectedId: string | null; foundId: string | null; onChoose: (unit: UnitCard) => void }) {
  const body: FloorPlanBody = tab.body;
  if (body.kind === "HALLS") {
    const floor = body.floors[floorIndex] ?? body.floors[0]!;
    return (
      <div className={styles.body}>
        {body.floors.length > 1 ? (
          <div className={styles.tabs} role="group" aria-label={`${tab.name} floors`}>
            {body.floors.map((entry, index) => (
              <button key={entry.floor} type="button" className={`secondary-button ${styles.tab}`} aria-pressed={entry === floor} onClick={() => setFloorIndex(index)}>{entry.label}</button>
            ))}
          </div>
        ) : null}
        <h2 className={styles.heading}>{body.floors.length > 1 ? `${tab.name}, ${floor.label}` : tab.name}</h2>
        {floor.halls.map((hall) => (
          <section key={hall.label} className={styles.hallBox} aria-label={`${tab.name}, ${floor.label}, ${hall.label}`}>
            <h3 className={styles.hallTitle}>{hall.label}</h3>
            <div className={styles.hall}>
              <Cells units={hall.left} label={`${hall.label}, left side`} selectedId={selectedId} foundId={foundId} onChoose={onChoose} />
              <div className={styles.corridor} aria-hidden="true"><span>Hallway</span></div>
              <Cells units={hall.right} label={`${hall.label}, right side`} selectedId={selectedId} foundId={foundId} onChoose={onChoose} />
            </div>
          </section>
        ))}
      </div>
    );
  }
  if (body.kind === "RV") {
    return (
      <div className={styles.body}>
        <h2 className={styles.heading}>{tab.name}</h2>
        <p className={styles.note}>Sites 1 to 12 run across the top, 13 and 14 are on the left and 15 and 16 on the right.</p>
        <div className={styles.rv}>
          <Cells units={body.top} label="RV sites across the top" selectedId={selectedId} foundId={foundId} onChoose={onChoose} />
          <div className={styles.rvBottom}>
            <Cells units={body.left} label="RV sites on the left" selectedId={selectedId} foundId={foundId} onChoose={onChoose} />
            <div className={styles.rvCentre} aria-hidden="true"><span>RV area</span></div>
            <Cells units={body.right} label="RV sites on the right" selectedId={selectedId} foundId={foundId} onChoose={onChoose} />
          </div>
        </div>
      </div>
    );
  }
  if (body.kind === "AREAS") {
    return (
      <div className={styles.body}>
        <h2 className={styles.heading}>{tab.name}</h2>
        <p className={styles.note}>Tents have no numbered spots, so each area is one place.</p>
        <Cells units={body.units} label={tab.name} selectedId={selectedId} foundId={foundId} onChoose={onChoose} />
      </div>
    );
  }
  return (
    <div className={styles.body}>
      <h2 className={styles.heading}>{tab.name}</h2>
      <p className={styles.note}>These are in the property but not on the floor plan yet, so they are listed here.</p>
      {body.groups.map((group) => (
        <section key={group.name} className={styles.hallBox} aria-label={group.name}>
          <h3 className={styles.hallTitle}>{group.name}</h3>
          <Cells units={group.units} label={group.name} selectedId={selectedId} foundId={foundId} onChoose={onChoose} />
        </section>
      ))}
    </div>
  );
}

export function LodgingFloorPlan({ plan: initialPlan, eventId }: { plan: FloorPlanView; eventId: string }) {
  // Rebuilt from the workspace the Assignments API returns after each save, as the Assignments page and the picture map do.
  const [source, setSource] = useState(initialPlan);
  const [plan, setPlan] = useState(initialPlan);
  if (source !== initialPlan) { setSource(initialPlan); setPlan(initialPlan); }
  const [tabKey, setTabKey] = useState<string | null>(null);
  const [floors, setFloors] = useState<Record<string, number>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  const panel = useRef<HTMLElement | null>(null);
  const main = useRef<HTMLDivElement | null>(null);
  const { tools, message, confirmDialog } = useRoomTools({ eventId, nights: plan.nights, people: plan.people, groups: plan.groups, onWorkspace: (workspace) => setPlan(buildFloorPlanView(workspace, plan.layout)) });

  const split = splitHouseholdKeys(plan.people);
  const tab = plan.tabs.find((entry) => entry.key === tabKey) ?? plan.tabs[0]!;
  const selectedTab = plan.tabs.find((entry) => entry.units.some((unit) => unit.eventUnitId === selectedId)) ?? null;
  const selected = selectedTab?.units.find((unit) => unit.eventUnitId === selectedId) ?? null;
  const picture = plan.layout.picture;
  const pinned = picture ? plan.tabs.filter((entry) => picture.pins[entry.key]) : [];
  const choosePin = (entry: FloorPlanTab) => {
    setTabKey(entry.key);
    window.setTimeout(() => main.current?.scrollIntoView?.({ block: "nearest" }), 0);
  };
  const [sought, setFound] = useState<{ occupantKey: string; unitId: string } | null>(null);
  // The mark follows the current view: once the guest is moved out of that room it goes.
  const found = stillThere(plan.groups, sought);
  const find = (entry: FindEntry, place: FindPlace) => {
    const target = plan.tabs.find((candidate) => candidate.units.some((unit) => unit.eventUnitId === place.unitId));
    if (!target) return;
    setTabKey(target.key);
    if (target.body.kind === "HALLS") {
      const index = target.body.floors.findIndex((floor) => floor.halls.some((hall) => [...hall.left, ...hall.right].some((unit) => unit.eventUnitId === place.unitId)));
      setFloors((current) => ({ ...current, [target.key]: Math.max(0, index) }));
    }
    setSelectedId(place.unitId);
    setFound({ occupantKey: entry.occupantKey, unitId: place.unitId });
    // The building and floor have to be drawn before the room can take focus.
    window.setTimeout(() => {
      const cell = main.current?.querySelector<HTMLElement>(`[data-unit="${place.unitId}"]`);
      cell?.scrollIntoView?.({ block: "center" });
      cell?.focus();
    }, 0);
  };
  const choose = (unit: UnitCard) => {
    setFound(null);
    setSelectedId(unit.eventUnitId);
    // On a phone the panel is under the plan; bring it into view without moving the page more than needed.
    window.setTimeout(() => panel.current?.scrollIntoView?.({ block: "nearest" }), 0);
  };

  return (
    <div className={`${shared.wrap} lodging-household-colors`}>
      {confirmDialog}
      <GuestTotals people={plan.people} />
      <p className={shared.summary}>
        <strong>{plan.availableRooms} available</strong>
        <span>of {plan.totalRooms} {plan.totalRooms === 1 ? "room" : "rooms"} with no one placed</span>
      </p>
      <ul className={shared.legend} aria-label="Room status key">
        {statusOrder.map((status) => <li key={status}><span className={styles.swatch} data-status={status} aria-hidden="true" />{unitStatusLabels[status]}: {plan.statusCounts[status]}</li>)}
      </ul>
      <RoomMarksKey ground={plan.canSeeSensitive} />
      <LodgingMapFind entries={buildFindEntries(plan.groups, plan.people)} found={foundLine(plan.groups, found)} onFind={find} />
      <div className={shared.layout}>
        <div className={styles.plan}>
          <div className={picture ? styles.withPicture : undefined}>
          {picture ? (
            <div className={styles.pictureColumn}>
              <figure className={shared.figure}>
                <Image className={shared.image} src={picture.image.src} alt={picture.image.alt} width={picture.image.width} height={picture.image.height} sizes="(min-width: 1000px) 560px, 100vw" />
                {pinned.map((entry) => (
                  <MapPin
                    key={entry.key}
                    name={entry.name}
                    status={entry.status}
                    label={`${entry.name} ${buildingStatusMarks[entry.status]}: ${buildingStatusLabels[entry.status]}, ${tabSummary(entry)}`}
                    point={picture.pins[entry.key]!}
                    pressed={entry === tab}
                    found={entry.units.some((unit) => unit.eventUnitId === found?.unitId)}
                    units={entry.units}
                    onClick={() => choosePin(entry)}
                  />
                ))}
              </figure>
              <p className={shared.note}>Choose a pin to open that building. Buildings without a pin are in the list.</p>
            </div>
          ) : null}
          <div className={styles.planMain} ref={main}>
          <div className={styles.tabs} role="group" aria-label={`${plan.propertyName} buildings`}>
            {plan.tabs.map((entry) => (
              <button key={entry.key} type="button" className={`secondary-button ${styles.tab}`} aria-pressed={entry === tab} onClick={() => setTabKey(entry.key)}>
                <span className={styles.tabName}>{entry.name}</span>
                <span className={styles.tabMeta}>{buildingStatusLabels[entry.status]}, {tabSummary(entry)}</span>
                <span className={styles.tabBar}><RoomsBar units={entry.units} /></span>
              </button>
            ))}
          </div>
          <button type="button" className={`secondary-button ${styles.tab} ${styles.compactToggle}`} aria-pressed={compact} onClick={() => setCompact((current) => !current)}>Compact view</button>
          <div data-compact={compact || undefined} className={styles.rooms}>
          <CellView.Provider value={{ split, compact }}>
          <Body tab={tab} floorIndex={floors[tab.key] ?? 0} setFloorIndex={(index) => setFloors((current) => ({ ...current, [tab.key]: index }))} selectedId={selectedId} foundId={found?.unitId ?? null} onChoose={choose} />
          </CellView.Provider>
          </div>
          <p className={shared.note}>A sketch from {plan.layout.source}, not to scale. A room counts as available when no one is placed in it.</p>
          </div>
          </div>
        </div>
        <section className={shared.panel} aria-label="Selected room" ref={panel}>
          <RoomMessage message={message} />
          {selected && selectedTab ? (
            <>
              <h2>{selectedTab.name}</h2>
              <ul className={shared.rooms}><Room key={selected.eventUnitId} split={split} unit={selected} eventId={eventId} tools={tools} foundKey={found?.unitId === selected.eventUnitId ? found.occupantKey : null} title={selectedTab.body.kind === "HALLS" ? `${selectedTab.name} ${selected.name}` : unitLabel(plan.groups, selected)} /></ul>
            </>
          ) : (
            <p className={shared.noOne}>Choose a room to see its beds, holds and who is placed. Then place a guest in it or move someone to another room.</p>
          )}
        </section>
      </div>
    </div>
  );
}
