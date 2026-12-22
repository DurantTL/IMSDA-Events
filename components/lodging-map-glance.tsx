"use client";

import { Accessibility, Ban, Lock, Star, TriangleAlert, Users } from "lucide-react";
import styles from "@/components/lodging-map-glance.module.css";
import type { UnitCard } from "@/modules/lodging/assignment-view";
import { glance, glanceText, roomMarkLabels, roomMarks, type RoomMarkKind } from "@/modules/lodging/map-find";

const icons = { PEOPLE: Users, GROUND: Accessibility, HELD: Lock, UNAVAILABLE: Ban, OVER: TriangleAlert, SPECIAL: Star } satisfies Record<RoomMarkKind, typeof Users>;

/** The icons on a room, each with its words for a screen reader. */
export function RoomMarks({ unit }: { unit: UnitCard }) {
  const { people, marks } = roomMarks(unit);
  if (marks.length === 0) return null;
  return (
    <span className={styles.marks}>
      {marks.map((mark) => {
        const Icon = icons[mark];
        const words = mark === "PEOPLE" ? `${people} placed` : roomMarkLabels[mark];
        // Held, unavailable and over capacity are already the room's status word, so those icons add nothing to read out.
        const spoken = mark === "PEOPLE" || mark === "GROUND" || mark === "SPECIAL";
        return (
          <span key={mark} className={styles.mark} title={words}>
            <Icon aria-hidden="true" size={16} />
            {mark === "PEOPLE" ? <span aria-hidden="true">{people}</span> : null}
            {spoken ? <span className="sr-only">{`, ${words}`}</span> : null}
          </span>
        );
      })}
    </span>
  );
}

/** What the icons mean, once per page. `ground` is left out for staff who may not see that flag. */
export function RoomMarksKey({ ground }: { ground: boolean }) {
  const kinds = (Object.keys(icons) as RoomMarkKind[]).filter((kind) => ground || kind !== "GROUND");
  return (
    <ul className={styles.key} aria-label="Room icon key">
      {kinds.map((kind) => {
        const Icon = icons[kind];
        return <li key={kind}><Icon aria-hidden="true" size={16} />{roomMarkLabels[kind]}</li>;
      })}
    </ul>
  );
}

/** A building's rooms at a glance: one bar split by state, with the counts in words under it, so colour is not the only signal. */
export function RoomsBar({ units }: { units: ReadonlyArray<Pick<UnitCard, "status">> }) {
  const parts = glance(units);
  return (
    <span className={styles.glance}>
      <span className={styles.bar} aria-hidden="true">
        {parts.map((part) => <span key={part.kind} data-kind={part.kind} style={{ flexGrow: part.count }} />)}
      </span>
      <span className={styles.words}>{glanceText(parts)}</span>
    </span>
  );
}

/** The card shown while a pin is hovered or focused: the bar and the counts, without opening the building. */
export function PinPreview({ id, name, units }: { id: string; name: string; units: ReadonlyArray<Pick<UnitCard, "status">> }) {
  return (
    <span id={id} role="tooltip" className={styles.preview}>
      <strong>{name}</strong>
      <RoomsBar units={units} />
    </span>
  );
}
