"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { focusSearchInput, SearchClearButton } from "@/components/search-clear-button";
import { visibleBottomBarTop } from "@/components/fixed-bottom-bars";
import styles from "@/components/honor-combobox.module.css";
import { comboboxKeyResult, comboboxPopoverPlacement, searchHonors, type ComboboxPlacement } from "@/modules/honors/honor-search";
import { HonorLabels } from "@/components/honor-labels";
import { approvalGroup, hasPatch, honorKindLabel, parseAuthorityWords, type HonorKindValue } from "@/modules/honors/honor-labels";
import { requirementSearchWords, type HonorRequirementMatch } from "@/modules/requirements/search";

export type HonorComboboxOption = {
  id: string;
  name: string;
  /** Short text shown after the name (for example the seats left). Not searched. */
  detail?: string;
  /**
   * Lists the choice but does not let it be picked (#1600): greyed, with this short reason ("Full"), `aria-disabled`,
   * skipped by the arrow keys, ignored by click and Enter.
   */
  unavailableReason?: string;
  /** Searched like the name, so a code or an AdventSource catalog number finds the honor (#2112). */
  code?: string | null;
  /** Empty (null) means AdventSource has no patch; left out means not loaded (#2134). */
  catalogNumber?: string | null;
  kind?: HonorKindValue | null;
  /** Who approved the honor, shown as a quiet "GC" or "NAD" tag; "GC" or "NAD" typed as a word filters by it (#2134). */
  approvalAuthority?: string | null;
};

/** A listed choice with how it was found: a similar name, or a line of its requirements (#2112). */
type Choice = HonorComboboxOption & { similar?: boolean; snippet?: string };

/** The pause after the last keystroke before honors are looked up by what their requirements say (#2112). */
const REQUIREMENT_SEARCH_PAUSE_MS = 300;

const isUnavailable = (choice: Choice | undefined) => Boolean(choice?.unavailableReason);

/** The index of the nearest pickable choice from `from`, stepping by `step` and wrapping; `from` itself when none can be picked. */
function nextPickable(choices: readonly Choice[], from: number, step: 1 | -1) {
  for (let tried = 0, index = from; tried < choices.length; tried += 1, index = (index + step + choices.length) % choices.length) {
    if (!isUnavailable(choices[index])) return index;
  }
  return from;
}

/** The visible box the list may use: the window, narrowed by the keyboard and by any scrolling or clipping parent (a dialog). */
function visibleBounds(from: HTMLElement) {
  const viewport = window.visualViewport;
  let top = viewport ? viewport.offsetTop : 0;
  let bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
  const barTop = visibleBottomBarTop();
  if (barTop !== null) bottom = Math.min(bottom, barTop);
  for (let node = from.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    if (window.getComputedStyle(node).overflowY === "visible") continue;
    const rect = node.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  return { top, bottom };
}

/**
 * The search-as-you-type honor picker (#819), used wherever a honor is chosen (and, with `noun`, a class on the class tracking page, #827). An
 * ARIA 1.2 editable combobox with a listbox popup: typing filters by the start
 * of any word in the name; the list opens when the field takes focus (click or Tab), so an empty field shows every choice; Arrow Up/Down move through the matches, Enter
 * chooses, Escape closes the list (and never closes a dialog around it).
 * `allLabel` adds an "All honors" choice with the empty value, for filters.
 * `name` posts the chosen id with a plain form; `onChange` reports it.
 *
 * The list is a floating popover anchored under the input (CSS `position:
 * absolute`), so opening it never moves anything else on the page. It is as wide
 * as the input, scrolls inside itself, and flips above the input (and shrinks)
 * when there is not room below inside the window or the dialog around it.
 */
export function HonorCombobox({
  options,
  value,
  onChange,
  label,
  allLabel,
  name,
  required = false,
  describedBy,
  disabled = false,
  placeholder,
  noun = "honor",
  nounPlural = `${noun}s`,
}: {
  options: readonly HonorComboboxOption[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  allLabel?: string;
  name?: string;
  required?: boolean;
  describedBy?: string;
  disabled?: boolean;
  placeholder?: string;
  /** What is being chosen, in the words the page uses. Honors by default; the class tracking page passes "class" (#827). */
  noun?: string;
  nounPlural?: string;
}) {
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (index: number) => `${baseId}-opt-${index}`;
  const selectedName = value ? options.find((option) => option.id === value)?.name ?? "" : (allLabel ?? "");
  const [open, setOpen] = useState(false);
  // While the list is open the field shows what was typed; closed, it shows the choice.
  const [typed, setTyped] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // `lift` is how far above the wrapper's bottom edge the list sits when it flips above the field.
  const [placement, setPlacement] = useState<ComboboxPlacement & { lift: number }>({ side: "below", maxHeight: 224, lift: 48 });

  const query = typed ?? "";
  const found = useMemo(() => searchHonors(options, query), [options, query]);
  // Honors whose requirements mention what was typed (#2112): only for honors, only ones this picker offers, after the name matches.
  const authorityActive = useMemo(() => options.some((option) => option.approvalAuthority !== undefined), [options]);
  const authority = useMemo(() => (authorityActive ? parseAuthorityWords(query) : { groups: new Set<"GC" | "NAD">(), text: query }), [authorityActive, query]);
  const requirementWords = useMemo(() => (noun === "honor" ? requirementSearchWords(authority.text) : null), [noun, authority.text]);
  // The name list narrows on every keystroke; the requirement lookup waits for a short pause after the last one.
  const [settledQuery, setSettledQuery] = useState(query);
  useEffect(() => {
    if (query === settledQuery) return;
    const timer = setTimeout(() => setSettledQuery(query), REQUIREMENT_SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query, settledQuery]);
  const [requirementMatches, setRequirementMatches] = useState<{ query: string; matches: HonorRequirementMatch[] }>({ query: "", matches: [] });
  const requirementsRefused = useRef(false);
  useEffect(() => {
    const settledText = authorityActive ? parseAuthorityWords(settledQuery).text : settledQuery;
    const words = noun === "honor" && open ? requirementSearchWords(settledText) : null;
    if (!words || requirementsRefused.current) return;
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch(`/api/honors/requirement-search?q=${encodeURIComponent(settledText.trim())}`, { cache: "no-store", signal: controller.signal });
        // Not allowed to ask (a staff role without the catalog): stop asking; the name matches carry on alone.
        if (response.status === 401 || response.status === 403) { requirementsRefused.current = true; return; }
        if (!response.ok) return;
        const body = await response.json() as { matches?: HonorRequirementMatch[] };
        if (!controller.signal.aborted) setRequirementMatches({ query: settledQuery, matches: Array.isArray(body.matches) ? body.matches : [] });
      } catch {
        // A failed or cancelled request leaves the name matches as they are.
      }
    })();
    return () => controller.abort();
  }, [settledQuery, noun, open, authorityActive]);
  const requirementChoices: Choice[] = useMemo(() => {
    if (!requirementWords || requirementMatches.query !== settledQuery || settledQuery !== query) return [];
    const shown = new Set(found.map((match) => match.option.id));
    const byId = new Map(options.map((option) => [option.id, option]));
    const seen = new Set<string>();
    const listed: Choice[] = [];
    for (const match of requirementMatches.matches) {
      const option = byId.get(match.honorId);
      if (!option || shown.has(option.id) || seen.has(option.id)) continue;
      if (authority.groups.size > 0 && !(authority.groups as ReadonlySet<string>).has(approvalGroup(option.approvalAuthority))) continue;
      seen.add(option.id);
      listed.push({ ...option, snippet: match.snippet });
      if (listed.length === 8) break;
    }
    return listed;
  }, [requirementWords, requirementMatches, settledQuery, query, found, options, authority.groups]);
  const matches: Choice[] = useMemo(
    () => [...found.map((match) => ({ ...match.option, similar: match.kind === "similar" })), ...requirementChoices],
    [found, requirementChoices],
  );
  const firstRequirementIndex = (allLabel !== undefined && query.trim() === "" ? 1 : 0) + found.length;
  const choices: Choice[] = useMemo(
    () => (allLabel !== undefined && query.trim() === "" ? [{ id: "", name: allLabel }, ...matches] : [...matches]),
    [allLabel, matches, query],
  );
  // The highlighted choice is always one that can be picked; if none can, it stays where it is and Enter does nothing.
  const clampedActive = Math.min(active, Math.max(choices.length - 1, 0));
  const safeActive = nextPickable(choices, clampedActive, 1);
  const activeIsPickable = choices.length > 0 && !isUnavailable(choices[safeActive]);

  // Place the floating list each time it opens or its matches change, and again if the window,
  // the on-screen keyboard or any scrolling box moves the field.
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      // The wrapper is the field the person sees, so the list anchors to it.
      const input = fieldRef.current;
      const list = listRef.current;
      if (!input || !list) return;
      const rect = input.getBoundingClientRect();
      const bounds = visibleBounds(input);
      const next = {
        ...comboboxPopoverPlacement({
          anchorTop: rect.top,
          anchorBottom: rect.bottom,
          boundsTop: bounds.top,
          boundsBottom: bounds.bottom,
          contentHeight: list.scrollHeight,
        }),
        lift: input.offsetHeight + 4,
      };
      setPlacement((current) => (current.side === next.side && current.maxHeight === next.maxHeight && current.lift === next.lift ? current : next));
    }
    // Re-measure at most once per frame, and not for the list's own scrolling.
    let pending = 0;
    function schedule(event?: Event) {
      if (event && event.target === listRef.current) return;
      if (pending === 0) pending = window.requestAnimationFrame(() => { pending = 0; place(); });
    }
    place();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      if (pending !== 0) window.cancelAnimationFrame(pending);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [open, choices.length]);

  // Keep the active match in view inside the list as the arrow keys move through it.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const option = list?.querySelector<HTMLElement>(`[id="${baseId}-opt-${safeActive}"]`);
    if (!list || !option) return;
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
  }, [open, safeActive, baseId]);

  function choose(choice: Choice | undefined) {
    if (!choice || isUnavailable(choice)) return;
    onChange(choice.id);
    setTyped(null);
    setOpen(false);
  }

  function close() {
    setOpen(false);
    setTyped(null);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    const result = comboboxKeyResult(event.key, { open, active: safeActive, count: choices.length });
    if (result.handled) {
      // Handled keys stay here: Enter must not submit a form around the field, Escape must not close a dialog around it.
      event.preventDefault();
      event.stopPropagation();
    }
    if (result.choose) { choose(choices[result.active]); return; }
    if (!result.open && event.key === "Tab") { close(); return; }
    setOpen(result.open);
    // Only the arrow keys move the highlight, and they skip choices that are listed but unavailable. Home and End are not handled here;
    // if comboboxKeyResult ever handles them, End must search backward from the last choice.
    const step = event.key === "ArrowUp" ? -1 : 1;
    setActive(event.key === "ArrowDown" || event.key === "ArrowUp" ? nextPickable(choices, result.active, step) : result.active);
    if (!result.open && event.key === "Escape" && result.handled) setTyped(null);
  }

  function renderChoice(choice: Choice, index: number) {
    const unavailable = isUnavailable(choice);
    const note = choice.unavailableReason ?? choice.detail;
    const tagged = Boolean(choice.id) && (approvalGroup(choice.approvalAuthority) !== "NONE" || hasPatch(choice.catalogNumber) === false || honorKindLabel(choice.kind) !== null);
    const plain = !(note || choice.similar || choice.snippet || tagged);
    return (
      <li
        aria-disabled={unavailable ? "true" : undefined}
        aria-selected={!unavailable && index === safeActive}
        className={[!unavailable && index === safeActive ? "active" : "", unavailable ? styles.unavailable : ""].filter(Boolean).join(" ") || undefined}
        id={optionId(index)}
        key={choice.id || "all"}
        // mousedown, not click: the input's blur would otherwise close the list first. An unavailable choice only keeps focus in the input.
        onMouseDown={(event) => { event.preventDefault(); choose(choice); }}
        role="option"
        // A plain name is the item's only child, so the item carries the mark. The "All" choice (no id) still translates.
        translate={plain && choice.id ? "no" : undefined}
      >
        {/* One wrapper keeps the name and its note together on the phone flex row; plain names stay unwrapped. */}
        {!plain ? (
          <span className={styles.label}>
            <span translate={choice.id ? "no" : undefined}>{choice.name}</span>
            {note && <span className={styles.detail}>{" "}({note})</span>}
            {tagged && <>{" "}<HonorLabels approvalAuthority={choice.approvalAuthority} catalogNumber={choice.catalogNumber} kind={choice.kind} /></>}
            {choice.similar && <><span className="sr-only">, similar name</span><span aria-hidden="true" className={styles.detail}>{" "}Similar name</span></>}
            {choice.snippet && <><span className="sr-only">, requirements: </span><span className={styles.snippet}>{choice.snippet}</span></>}
          </span>
        ) : (
          choice.name
        )}
      </li>
    );
  }

  return (
    <div className="honor-combobox">
      <label htmlFor={`${baseId}-input`}>{label}</label>
      <div className="search-field" onMouseDown={focusSearchInput} ref={fieldRef}>
      <Search aria-hidden="true" size={16} />
      <input
        aria-activedescendant={open && activeIsPickable ? optionId(safeActive) : undefined}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-describedby={describedBy}
        aria-expanded={open}
        autoComplete="off"
        disabled={disabled}
        id={`${baseId}-input`}
        ref={inputRef}
        onBlur={close}
        onChange={(event) => { setTyped(event.target.value); setOpen(true); setActive(0); }}
        onClick={() => setOpen(true)}
        onFocus={(event) => { event.currentTarget.select(); setOpen(true); }}
        onKeyDown={onKeyDown}
        placeholder={placeholder ?? `Search ${nounPlural}`}
        required={required && !value}
        role="combobox"
        type="text"
        value={typed ?? selectedName}
      />
      <SearchClearButton
        onClear={() => { if (value) onChange(""); setTyped(""); setOpen(true); setActive(0); }}
        visible={(typed ?? selectedName) !== ""}
      />
      </div>
      {name && <input name={name} type="hidden" value={value} />}
      <ul
        aria-label={`${label} matches`}
        className="honor-combobox-list"
        data-placement={placement.side}
        hidden={!open}
        id={listId}
        // Keep focus in the input when the list's own scrollbar or padding is pressed.
        onMouseDown={(event) => event.preventDefault()}
        ref={listRef}
        role="listbox"
        style={placement.side === "above" ? { maxHeight: placement.maxHeight, top: "auto", bottom: placement.lift } : { maxHeight: placement.maxHeight }}
      >
        {choices.slice(0, firstRequirementIndex).map((choice, index) => renderChoice(choice, index))}
        {requirementChoices.length > 0 && (
          <li className={styles.groupWrap} role="presentation">
            <ul aria-labelledby={`${baseId}-req-heading`} className={styles.group} role="group">
              <li aria-hidden="true" className={styles.groupHeading} id={`${baseId}-req-heading`}>Requirements mention &ldquo;{query.trim()}&rdquo;</li>
              {requirementChoices.map((choice, offset) => renderChoice(choice, firstRequirementIndex + offset))}
            </ul>
          </li>
        )}
        {choices.length === 0 && <li className="honor-combobox-empty" role="presentation">No {noun} matches</li>}
      </ul>
      <span aria-live="polite" className="sr-only" role="status">
        {open ? `${matches.length} ${matches.length === 1 ? `${noun} matches` : `${nounPlural} match`}` : ""}
      </span>
    </div>
  );
}
