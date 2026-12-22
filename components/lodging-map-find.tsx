"use client";

import { Search } from "lucide-react";
import { useId, useMemo, useState } from "react";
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
export function LodgingMapFind({ entries, onFind }: { entries: FindEntry[]; onFind: (entry: FindEntry, place: FindPlace) => void }) {
  const search = useClientSearch();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [pagedTerm, setPagedTerm] = useState(search.term);
  if (pagedTerm !== search.term) { setPagedTerm(search.term); setShown(PAGE); }
  const id = useId();
  const matches = useMemo(() => filterFindEntries(entries, search.term), [entries, search.term]);
  const countLine = `${matches.length} ${matches.length === 1 ? "guest" : "guests"}`;

  return (
    <div
      className={styles.find}
      role="search"
      onKeyDown={(event) => { if (event.key === "Escape" && open) { event.preventDefault(); setOpen(false); } }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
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
        <ul className={styles.list}>
          {matches.slice(0, shown).map((entry) => (
            <li key={entry.occupantKey} className={styles.guest}>
              <span className={styles.name}>{entry.name}{entry.registrationCode ? ` (${entry.registrationCode})` : " (expected guest)"}</span>
              {entry.places.map((place) => (
                <button key={`${place.unitId}-${place.firstNight}`} type="button" className={`secondary-button ${styles.place}`} onClick={() => { setOpen(false); onFind(entry, place); }}>
                  <span>{`Show ${place.label}`}</span>
                  <span className={styles.nights}>{nightRange(place.firstNight, place.lastNight)}</span>
                </button>
              ))}
              {entry.places.length === 0 ? <span className={styles.nowhere}>{entry.elsewhere ?? "Not placed yet"}</span> : null}
            </li>
          ))}
        </ul>
        {matches.length === 0 ? <p className={styles.nowhere}>No guest matches that.</p> : null}
        {matches.length > shown ? <button type="button" className={`secondary-button ${styles.more}`} onClick={() => setShown((count) => count + PAGE * 2)}>{`Show more (${matches.length - shown} left)`}</button> : null}
      </div> : null}
    </div>
  );
}
