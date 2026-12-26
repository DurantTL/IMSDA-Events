"use client";

import { Accessibility, Ban, Lock, Star, TriangleAlert, Users } from "lucide-react";
import styles from "@/components/lodging-map-glance.module.css";
import type { UnitCard } from "@/modules/lodging/assignment-view";
import { guestTotals, roomFill, roomGuests } from "@/modules/lodging/map-room-summary";
import type { PersonCard } from "@/modules/lodging/assignment-view";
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
        const fill = unit.capacity ? `${people} of ${unit.capacity} placed` : `${people} placed`;
        const words = mark === "PEOPLE" ? fill : roomMarkLabels[mark];
        // Held, unavailable and over capacity are already the room's status word, so those icons add nothing to read out.
        const spoken = mark === "PEOPLE" || mark === "GROUND" || mark === "SPECIAL";
        return (
          <span key={mark} className={styles.mark} title={words}>
            <Icon aria-hidden="true" size={16} />
            {mark === "PEOPLE" ? <span aria-hidden="true">{roomFill(unit).text}</span> : null}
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

/** The colour stripe down a room card: one band for each household in the room. The names beside it say who they are. */
export function HouseholdStripe({ unit }: { unit: UnitCard }) {
  const colors = [...new Set(roomGuests(unit).map((guest) => guest.colorIndex))];
  if (colors.length === 0) return null;
  return (
    <span className={styles.stripe} aria-hidden="true">
      {colors.map((color) => <span key={color} style={{ background: `var(--la-h${color})` }} />)}
    </span>
  );
}

/**
 * The first two guests in a room, how many more there are, and whether any of their households is split. The compact view
 * shows only the split warning; every name is still read out there, so the colour stripe is never the only cue.
 */
export function RoomGuestNames({ unit, split, compact = false }: { unit: UnitCard; split: ReadonlySet<string>; compact?: boolean }) {
  const guests = roomGuests(unit);
  if (guests.length === 0) return null;
  const isSplit = guests.some((guest) => split.has(guest.occupantKey));
  if (compact) {
    return (
      <>
        <span className="sr-only" translate="no">{`, ${guests.map((guest) => guest.name).join(", ")}`}</span>
        {isSplit ? <span className={styles.split}><span className="sr-only">, Household </span>Split</span> : null}
      </>
    );
  }
  const more = guests.length - 2;
  return (
    <span className={styles.guests}>
      {guests.slice(0, 2).map((guest) => (
        <span key={guest.occupantKey} className={styles.guest} style={{ ["--household" as string]: `var(--la-h${guest.colorIndex})` }} translate="no">
          <span className="sr-only">, </span>{guest.name}
        </span>
      ))}
      {more > 0 ? <span className={styles.more}><span className="sr-only">, </span>+{more} more</span> : null}
      {isSplit ? <span className={styles.split}><span className="sr-only">, </span>Household split</span> : null}
    </span>
  );
}

/** Guests, placed and still waiting, above either map. */
export function GuestTotals({ people }: { people: PersonCard[] }) {
  const totals = guestTotals(people);
  return (
    <dl className={styles.totals} aria-label="Guests who need lodging">
      <div><dt>Total guests</dt><dd>{totals.guests}</dd></div>
      <div><dt>Placed</dt><dd>{totals.placed}</dd></div>
      <div><dt>Still need a room</dt><dd>{totals.waiting}</dd></div>
    </dl>
  );
}
