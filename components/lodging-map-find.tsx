"use client";

import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import styles from "@/components/lodging-map-find.module.css";
import { nightRange } from "@/components/lodging-map-room-panel";
import { SearchResultStatus, useClientSearch } from "@/components/search-as-you-type";
import { SearchClearButton } from "@/components/search-clear-button";
import { filterFindEntries, type FindEntry, type FindPlace } from "@/modules/lodging/map-find";

const PAGE = 8;

/**
 * "Find a guest" on the staff Map views (#779). The whole list opens when the box takes focus and typing narrows it (site
 * rules S1, S2 and S4). Choosing a room hands it to the map, which opens that building and marks the room.
 */
export function LodgingMapFind({ entries, found = null, onFind }: { entries: FindEntry[]; /** "Pat Sample is in Boys Dorm, 101", shown and announced after a room is chosen. */ found?: string | null; onFind: (entry: FindEntry, place: FindPlace) => void }) {
  const search = useClientSearch();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [pagedTerm, setPagedTerm] = useState(search.term);
  if (pagedTerm !== search.term) { setPagedTerm(search.term); setShown(PAGE); }
  const id = useId();
  const matches = useMemo(() => filterFindEntries(entries, search.term), [entries, search.term]);
  const countLine = `${matches.length} ${matches.length === 1 ? "guest" : "guests"}`;
  const box = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const moveTo = useRef<number | null>(null);

  // The list closes on a click elsewhere or when the keyboard tabs out. Closing on blur would move the page up between
  // the mouse going down and coming up, so a click on the map or on a result could be lost.
  useEffect(() => {
    if (!open) return undefined;
    const outside = (target: EventTarget | null) => target instanceof Node && !box.current?.contains(target);
    const onClick = (event: MouseEvent) => { if (event.target instanceof Node && event.target.isConnected && outside(event.target)) setOpen(false); };
    const onKeyUp = (event: KeyboardEvent) => { if (event.key === "Tab" && outside(document.activeElement)) setOpen(false); };
    document.addEventListener("click", onClick);
    document.addEventListener("keyup", onKeyUp);
    return () => { document.removeEventListener("click", onClick); document.removeEventListener("keyup", onKeyUp); };
  }, [open]);

  // "Show more" can remove itself, so focus moves to the first guest it added.
  useEffect(() => {
    if (moveTo.current === null) return;
    const row = list.current?.children[moveTo.current] as HTMLElement | undefined;
    moveTo.current = null;
    row?.focus();
  }, [shown]);

  return (
    <div
      ref={box}
      className={styles.find}
      role="search"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        // Focus may be on a result that is about to go, so it returns to the box. Focusing reopens, then this closes.
        box.current?.querySelector("input")?.focus();
        setOpen(false);
      }}
    >
      <label className={styles.label} htmlFor={`${id}-box`}>Find a guest</label>
      <div className="search-field">
        <Search aria-hidden="true" size={16} />
        <input
          {...search.inputProps}
          id={`${id}-box`}
          type="search"
          autoComplete="off"
          placeholder="Name, confirmation code or room"
          aria-controls={open ? `${id}-results` : undefined}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(event) => { setOpen(true); search.inputProps.onChange(event); }}
        />
        <SearchClearButton visible={search.value !== ""} onClear={() => search.setValue("")} />
      </div>
      <SearchResultStatus message={open ? countLine : ""} />
      {open ? <div id={`${id}-results`} className={styles.results}>
        <p className={styles.count}>{countLine}</p>
        <ul className={styles.list} ref={list}>
          {matches.slice(0, shown).map((entry) => (
            <li key={entry.occupantKey} className={styles.guest} tabIndex={-1}>
              <span className={styles.name}>{entry.name}{entry.registrationCode ? ` (${entry.registrationCode})` : " (expected guest)"}</span>
              {entry.places.map((place) => (
                <button key={`${place.unitId}-${place.firstNight}`} type="button" className={`secondary-button ${styles.place}`} onClick={() => { setOpen(false); onFind(entry, place); }}>
                  <span>{`Show ${place.label}`}</span>
                  <span className={styles.nights}>{nightRange(place.firstNight, place.lastNight)}</span>
                </button>
              ))}
              {entry.places.length === 0 ? <span className={styles.nowhere}>{entry.elsewhere ?? "Not placed yet"}</span> : null}
              {entry.places.length > 0 && entry.elsewhere ? <span className={styles.nowhere}>{`Also: ${entry.elsewhere}`}</span> : null}
            </li>
          ))}
        </ul>
        {matches.length === 0 ? <p className={styles.nowhere}>{entries.length === 0 ? "No one has asked for lodging yet. Guests appear here once a registration asks for a place to stay." : "No guest matches that. Try a last name, confirmation code or room."}</p> : null}
        {matches.length > shown ? <button type="button" className={`secondary-button ${styles.more}`} onClick={() => { moveTo.current = shown; setShown(shown + PAGE * 2); }}>{`Show more (${matches.length - shown} left)`}</button> : null}
      </div> : null}
      <p className={styles.found} role="status">{found ?? ""}</p>
    </div>
  );
}
