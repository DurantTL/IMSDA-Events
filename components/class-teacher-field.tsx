"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useDebouncedSearch, useSearchTicket } from "@/components/search-as-you-type";
import styles from "./class-teacher-field.module.css";

export type PickedTeacher = { memberId: string; name: string };
type Candidate = { memberId: string; name: string; clubName: string; role: string };

/**
 * The class form's Teacher box: club staff are suggested as the name is typed, and any other name can simply be typed.
 * Picking one reports it to the form, which links them as the class's instructor when the class is saved. Typing
 * afterwards drops the pick. The box stays uncontrolled, so the form's reset and unsaved-changes check see it.
 */
export function ClassTeacherField({
  eventId,
  defaultValue,
  onPick,
}: {
  eventId: string;
  defaultValue: string;
  onPick: (teacher: PickedTeacher | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState<Candidate | null>(null);
  const [found, setFound] = useState<{ query: string; candidates: Candidate[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState("");
  const ticket = useSearchTicket();
  const helpId = useId();
  // Leaving the form (Cancel, another class, a save) drops the pick with the box.
  const drop = useRef(onPick);
  useEffect(() => { drop.current = onPick; });
  useEffect(() => () => drop.current(null), []);
  const query = useDebouncedSearch(typed.trim());

  useEffect(() => {
    const current = ticket.next();
    if (query.length < 3) return;
    fetch(`/api/events/${encodeURIComponent(eventId)}/honors/instructors/candidates?q=${encodeURIComponent(query)}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("search failed");
        const result = await response.json() as { candidates: Candidate[]; more: boolean };
        if (ticket.isCurrent(current)) setFound({ query, candidates: result.candidates, more: result.more });
      })
      // Suggestions are a help only: the typed name still saves if the search can't be reached.
      .catch(() => { if (ticket.isCurrent(current)) setFailed(query); });
  }, [eventId, query, ticket]);

  const suggestions = !picked && found && found.query === typed.trim() ? found : null;

  function choose(candidate: Candidate) {
    if (input.current) {
      input.current.value = candidate.name;
      input.current.focus();
    }
    setTyped("");
    setPicked(candidate);
    onPick({ memberId: candidate.memberId, name: candidate.name });
  }

  return (
    <div className={styles.field}>
      <label>
        Teacher (optional)
        <input
          aria-describedby={helpId}
          autoComplete="off"
          defaultValue={defaultValue}
          maxLength={120}
          name="teacherName"
          onChange={(event) => { setTyped(event.target.value); setPicked(null); onPick(null); }}
          ref={input}
        />
      </label>
      <p className={`field-help ${styles.help}`} id={helpId}>
        Type 3 letters to find club staff, or type any name. Invites and removals are on <a href={`/more/honors/instructors?event=${encodeURIComponent(eventId)}`}>Instructors</a>; anyone linked earlier stays linked until removed there.
      </p>
      <div role="status">
        {picked && <p className={styles.help}>{picked.name} ({picked.clubName}) will be linked as this class&apos;s instructor. No invite is sent.</p>}
        {!picked && failed !== "" && failed === typed.trim() && <p className={styles.help}>Club staff search isn&apos;t available right now. The typed name will be saved.</p>}
        {suggestions && suggestions.candidates.length === 0 && <p className={styles.help}>No club staff found. The typed name will be saved.</p>}
        {suggestions && suggestions.candidates.length > 0 && <p className="sr-only">{suggestions.candidates.length} club staff found.</p>}
        {suggestions?.more && <p className={styles.help}>More people match. Type more of the name.</p>}
      </div>
      {suggestions && suggestions.candidates.length > 0 && (
        <ul className={styles.results}>
          {suggestions.candidates.map((candidate) => (
            <li key={candidate.memberId}>
              <button className="secondary-button" onClick={() => choose(candidate)} type="button">
                <span translate="no">{candidate.name}</span>
                <small translate="no">{[candidate.clubName, candidate.role].filter(Boolean).join(" · ")}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
