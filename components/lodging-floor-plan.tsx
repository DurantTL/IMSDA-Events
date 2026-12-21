"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import shared from "@/components/lodging-campus-map.module.css";
import styles from "@/components/lodging-floor-plan.module.css";
import { Room, RoomMessage, unitLabel, useRoomTools } from "@/components/lodging-map-room-panel";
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

const tabSummary = (tab: FloorPlanTab) => `${tab.counts.available} available`;

function Cells({ units, label, selectedId, onChoose }: { units: UnitCard[]; label: string; selectedId: string | null; onChoose: (unit: UnitCard) => void }) {
  return (
    <ul className={styles.cells} aria-label={label}>
      {units.map((unit) => (
        <li key={unit.eventUnitId}>
          <button type="button" className={styles.cell} data-status={unit.status} aria-pressed={selectedId === unit.eventUnitId} onClick={() => onChoose(unit)}>
            <span className={styles.cellName}>{unit.name}</span>
            <span className={styles.cellStatus}>{unitStatusLabels[unit.status]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Body({ tab, floorIndex, setFloorIndex, selectedId, onChoose }: { tab: FloorPlanTab; floorIndex: number; setFloorIndex: (index: number) => void; selectedId: string | null; onChoose: (unit: UnitCard) => void }) {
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
              <Cells units={hall.left} label={`${hall.label}, left side`} selectedId={selectedId} onChoose={onChoose} />
              <div className={styles.corridor} aria-hidden="true"><span>Hallway</span></div>
              <Cells units={hall.right} label={`${hall.label}, right side`} selectedId={selectedId} onChoose={onChoose} />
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
          <Cells units={body.top} label="RV sites across the top" selectedId={selectedId} onChoose={onChoose} />
          <div className={styles.rvBottom}>
            <Cells units={body.left} label="RV sites on the left" selectedId={selectedId} onChoose={onChoose} />
            <div className={styles.rvCentre} aria-hidden="true"><span>RV area</span></div>
            <Cells units={body.right} label="RV sites on the right" selectedId={selectedId} onChoose={onChoose} />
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
        <Cells units={body.units} label={tab.name} selectedId={selectedId} onChoose={onChoose} />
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
          <Cells units={group.units} label={group.name} selectedId={selectedId} onChoose={onChoose} />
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
  const panel = useRef<HTMLElement | null>(null);
  const main = useRef<HTMLDivElement | null>(null);
  const { tools, message, confirmDialog } = useRoomTools({ eventId, nights: plan.nights, people: plan.people, groups: plan.groups, onWorkspace: (workspace) => setPlan(buildFloorPlanView(workspace, plan.layout)) });

  const tab = plan.tabs.find((entry) => entry.key === tabKey) ?? plan.tabs[0]!;
  const selectedTab = plan.tabs.find((entry) => entry.units.some((unit) => unit.eventUnitId === selectedId)) ?? null;
  const selected = selectedTab?.units.find((unit) => unit.eventUnitId === selectedId) ?? null;
  const picture = plan.layout.picture;
  const pinned = picture ? plan.tabs.filter((entry) => picture.pins[entry.key]) : [];
  const choosePin = (entry: FloorPlanTab) => {
    setTabKey(entry.key);
    window.setTimeout(() => main.current?.scrollIntoView?.({ block: "nearest" }), 0);
  };
  const choose = (unit: UnitCard) => {
    setSelectedId(unit.eventUnitId);
    // On a phone the panel is under the plan; bring it into view without moving the page more than needed.
    window.setTimeout(() => panel.current?.scrollIntoView?.({ block: "nearest" }), 0);
  };

  return (
    <div className={shared.wrap}>
      {confirmDialog}
      <p className={shared.summary}>
        <strong>{plan.availableRooms} available</strong>
        <span>of {plan.totalRooms} {plan.totalRooms === 1 ? "room" : "rooms"} with no one placed</span>
      </p>
      <ul className={shared.legend} aria-label="Room status key">
        {statusOrder.map((status) => <li key={status}><span className={styles.swatch} data-status={status} aria-hidden="true" />{unitStatusLabels[status]}: {plan.statusCounts[status]}</li>)}
      </ul>
      <div className={shared.layout}>
        <div className={styles.plan}>
          <div className={picture ? styles.withPicture : undefined}>
          {picture ? (
            <div className={styles.pictureColumn}>
              <figure className={shared.figure}>
                <Image className={shared.image} src={picture.image.src} alt={picture.image.alt} width={picture.image.width} height={picture.image.height} sizes="(min-width: 1000px) 560px, 100vw" />
                {pinned.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    className={shared.pin}
                    data-status={entry.status}
                    style={{ left: `${picture.pins[entry.key]!.x}%`, top: `${picture.pins[entry.key]!.y}%` }}
                    aria-pressed={entry === tab}
                    aria-label={`${entry.name} ${buildingStatusMarks[entry.status]}: ${buildingStatusLabels[entry.status]}, ${tabSummary(entry)}`}
                    onClick={() => choosePin(entry)}
                  >
                    <span className={shared.pinName}>{entry.name}</span>
                    <span className={shared.pinMark}>{buildingStatusMarks[entry.status]}</span>
                  </button>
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
              </button>
            ))}
          </div>
          <Body tab={tab} floorIndex={floors[tab.key] ?? 0} setFloorIndex={(index) => setFloors((current) => ({ ...current, [tab.key]: index }))} selectedId={selectedId} onChoose={choose} />
          <p className={shared.note}>A sketch from {plan.layout.source}, not to scale. A room counts as available when no one is placed in it.</p>
          </div>
          </div>
        </div>
        <section className={shared.panel} aria-label="Selected room" ref={panel}>
          <RoomMessage message={message} />
          {selected && selectedTab ? (
            <>
              <h2>{selectedTab.name}</h2>
              <ul className={shared.rooms}><Room key={selected.eventUnitId} unit={selected} eventId={eventId} tools={tools} title={selectedTab.body.kind === "HALLS" ? `${selectedTab.name} ${selected.name}` : unitLabel(plan.groups, selected)} /></ul>
            </>
          ) : (
            <p className={shared.noOne}>Choose a room to see its beds, holds and who is placed. Then place a guest in it or move someone to another room.</p>
          )}
        </section>
      </div>
    </div>
  );
}
