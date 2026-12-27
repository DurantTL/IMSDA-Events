"use client";

import { useEffect, useId, useRef, useState, type TextareaHTMLAttributes } from "react";
import { initialsFor, InitialsAvatar } from "@/components/initials-avatar";
import { useDebouncedCallback, useSearchTicket } from "@/components/search-as-you-type";
import { communityMentionLimit, splitMentions, writtenMentions } from "@/modules/community/domain";
import styles from "./community-mention-field.module.css";

/** `ref` is one of the person's visible posts; the server resolves who that is. */
export type MentionPick = { ref: string; name: string };

/** A suggestion, with the person's photo when they show it. */
type Suggestion = MentionPick & { photo?: string | null };

/** The picks whose "@Name" the text shows now. */
export function writtenPicks(body: string, picked: MentionPick[]) {
  const written = writtenMentions(body, picked.map((person) => person.name));
  return picked.filter((person) => written.has(person.name));
}

/** The "@…" being typed just before the caret. A name may hold spaces, so the run goes back to the "@". */
function typedMention(value: string, caret: number, picked: MentionPick[]) {
  const match = /(^|[^\p{L}\p{M}\p{N}_])@([^@\n]{0,40})$/u.exec(value.slice(0, caret));
  if (!match) return null;
  const query = match[2]!;
  if (query.startsWith(" ")) return null;
  // A name already chosen, followed by more writing, is finished.
  if (picked.some((person) => query.startsWith(`${person.name} `))) return null;
  return { start: caret - query.length - 1, query };
}

/** The text with each mentioned name highlighted. */
export function MentionText({ body, names }: { body: string; names: readonly string[] }) {
  if (names.length === 0) return body;
  return splitMentions(body, names).map((part, index) => part.mention
    ? <span className={styles.mention} key={index} translate="no">{part.text}</span>
    : <span key={index}>{part.text}</span>);
}

/**
 * A text box where "@" suggests the people the server says may be mentioned here. The focus stays in the text box; arrow
 * keys move through the list, Enter or Tab chooses and Escape closes it.
 */
export function MentionTextarea({
  endpoint,
  value,
  picked,
  onValueChange,
  onPickedChange,
  ...textarea
}: {
  endpoint: string;
  value: string;
  picked: MentionPick[];
  onValueChange: (value: string) => void;
  onPickedChange: (picked: MentionPick[]) => void;
} & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange" | "defaultValue">) {
  const listId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const caretAfterPick = useRef<number | null>(null);
  const [typed, setTyped] = useState<{ start: number; query: string } | null>(null);
  const [people, setPeople] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(0);
  const ticket = useSearchTicket();
  const full = writtenPicks(value, picked).length >= communityMentionLimit;
  // The list may be an answer to an earlier keystroke, so only names that fit what is typed now can be chosen.
  const matching = typed ? people.filter((person) => person.name.toLowerCase().includes(typed.query.toLowerCase())) : [];
  const open = !full && matching.length > 0;
  const current = Math.min(active, matching.length - 1);

  async function load() {
    if (!typed) return;
    const mine = ticket.next();
    try {
      const response = await fetch(`${endpoint}?mention=${encodeURIComponent(typed.query.trim())}`, { cache: "no-store" });
      const result = await response.json() as { people?: Suggestion[] };
      if (!ticket.isCurrent(mine)) return;
      setPeople(response.ok ? result.people ?? [] : []);
      setActive(0);
    } catch {
      // Suggestions are a convenience; the text can still be written and sent.
      if (ticket.isCurrent(mine)) setPeople([]);
    }
  }

  const soon = useDebouncedCallback(() => void load(), 200);

  function close() {
    soon.cancel();
    ticket.invalidate();
    setTyped(null);
    setPeople([]);
  }

  function follow(next: string, caret: number) {
    const found = typedMention(next, caret, picked);
    if (!found) return close();
    if (typed && found.start === typed.start && found.query === typed.query) return;
    setTyped(found);
    setActive(0);
    soon.schedule();
  }

  function choose({ ref, name }: Suggestion) {
    // Only the reference and name are kept with the draft.
    const person = { ref, name };
    if (!typed) return;
    const inserted = `@${person.name} `;
    const next = value.slice(0, typed.start) + inserted + value.slice(typed.start + 1 + typed.query.length).replace(/^ /, "");
    if (textarea.maxLength && next.length > textarea.maxLength) return close();
    caretAfterPick.current = typed.start + inserted.length;
    onValueChange(next);
    onPickedChange(writtenPicks(next, [...picked.filter((item) => item.name !== person.name), person]));
    close();
  }

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${current}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, current, listId]);

  useEffect(() => {
    if (caretAfterPick.current === null) return;
    box.current?.focus();
    box.current?.setSelectionRange(caretAfterPick.current, caretAfterPick.current);
    caretAfterPick.current = null;
  }, [value]);

  return (
    <div className={styles.field}>
      <textarea
        {...textarea}
        aria-activedescendant={open ? `${listId}-${current}` : undefined}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        onBlur={close}
        onChange={(event) => {
          onValueChange(event.target.value);
          follow(event.target.value, event.target.selectionStart);
        }}
        // Also when the caret moves without typing, so a list never belongs to another "@".
        onSelect={(event) => follow(event.currentTarget.value, event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (!open || event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActive((current + (event.key === "ArrowDown" ? 1 : matching.length - 1)) % matching.length);
          } else if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) {
            event.preventDefault();
            choose(matching[current]!);
          } else if (event.key === "Escape") {
            event.preventDefault();
            close();
          }
        }}
        ref={box}
        value={value}
      />
      {open && (
        <ul aria-label="People you can mention" className={styles.list} id={listId} role="listbox">
          {matching.map((person, index) => (
            <li
              aria-selected={index === current}
              className={index === current ? `${styles.option} ${styles.active}` : styles.option}
              id={`${listId}-${index}`}
              key={person.ref}
              // Keeps the focus in the text box, so choosing does not close the list first.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(person)}
              role="option"
              translate="no"
            >
              <InitialsAvatar initials={initialsFor(person.name)} name={person.name} photo={person.photo} small />
              <span>{person.name}</span>
            </li>
          ))}
        </ul>
      )}
      <p className={full && typed ? styles.limit : "sr-only"} role="status">
        {typed && full
          ? `You can mention up to ${communityMentionLimit} people.`
          : open ? `${matching.length} ${matching.length === 1 ? "person" : "people"} to mention. Use the up and down arrows, then Enter.` : ""}
      </p>
    </div>
  );
}
