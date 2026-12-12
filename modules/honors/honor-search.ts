import { formatPersonName } from "@/lib/person-name";
import { approvalGroup, parseAuthorityWords, stockRank, stockedFirst } from "@/modules/honors/honor-labels";
/**
 * Type-to-search for honors (#819). Pure, so the combobox and its tests share
 * one rule: a honor matches when every word typed is the start of some word in
 * its name, ignoring case and accents. "ab" finds "Abseiling - Advanced" and
 * "Aboriginal Lore", but not "Arab Culture" or "Lab Safety" (a match in the
 * middle of a word does not count).
 */

const wordsOf = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLocaleLowerCase("en-US")
    // An apostrophe joins, not splits: "Hiker's Guide" is the words "hikers" and "guide".
    .replace(/['’]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

function matchesWordPrefixes(text: string, query: string | undefined) {
  const typed = wordsOf(query ?? "");
  if (typed.length === 0) return true;
  const words = wordsOf(text);
  return typed.every((word) => words.some((candidate) => candidate.startsWith(word)));
}

/** Keeps the honors whose name has a word starting with each word typed. Blank keeps all. Never mutates the input. */
export function filterHonorsByWordPrefix<T extends { name: string }>(options: readonly T[], query: string | undefined): T[] {
  return options.filter((option) => matchesWordPrefixes(option.name, query));
}

/**
 * Forgiving, ranked honor search (#2112). `filterHonorsByWordPrefix` above stays the strict rule; this adds, in order:
 * the exact name, a name that starts with the words typed, every typed word starting a word of the name (the #819
 * rule), "similar names" (a typed word of 4+ letters one edit away, two from 8 letters, from a word of the name), then
 * a code or catalog number match. Variants count as the same: "&" and "and", roman numerals and digits (I/1, II/2,
 * III/3), a trailing plural "s", "adv" for "Advanced", punctuation and accents. Blank keeps everything.
 */
export type HonorSearchKind = "all" | "exact" | "starts" | "words" | "similar" | "code";
export type HonorSearchable = { name: string; code?: string | null; catalogNumber?: string | null; approvalAuthority?: string | null };
export type HonorSearchMatch<T> = { option: T; kind: HonorSearchKind };

const VARIANT_WORDS: Record<string, string> = { i: "1", ii: "2", iii: "3", adv: "advanced" };

/** One word with its variants folded: numerals to digits, "adv" to "advanced", a trailing plural "s" dropped. */
function canonicalWord(word: string) {
  const known = VARIANT_WORDS[word];
  if (known) return known;
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

const rawWordsOf = (value: string) => wordsOf(value.replace(/&/g, " and "));
/** A typed word's alternatives: as typed, and folded. A name word is matched by either, so folding never hides a real word ("adv" still finds "Adventist"). */
const alternativesOf = (value: string) => rawWordsOf(value).map((word) => [...new Set([word, canonicalWord(word)])]);
const compactOf = (value: string | null | undefined) =>
  (value ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("en-US").replace(/[^\p{L}\p{N}]+/gu, "");

/** Edit distance counting an insert, a delete, a changed letter or two swapped neighbours as one. */
function editDistance(a: string, b: string) {
  const rows = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i += 1) rows[i]![0] = i;
  for (let j = 0; j <= b.length; j += 1) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

/** Whether a typed word (4+ letters) is within the allowed edits of a name word, or of the same-length start of a longer one. */
function isSimilarWord(typed: string, candidate: string) {
  if (typed.length < 4) return false;
  const allowed = typed.length >= 8 ? 2 : 1;
  return editDistance(typed, candidate) <= allowed || (candidate.length > typed.length && editDistance(typed, candidate.slice(0, typed.length)) <= allowed);
}

function classify(option: HonorSearchable, typed: string[][], typedCompact: string): HonorSearchKind | null {
  const words = rawWordsOf(option.name.replace(/&/g, " and "));
  const folded = words.map(canonicalWord);
  // A name word is the raw or the folded form, so either spelling of a typed word can start it.
  const starts = (alternatives: string[], index: number) => alternatives.some((word) => words[index]!.startsWith(word) || folded[index]!.startsWith(word));
  const startsAny = (alternatives: string[]) => words.some((_, index) => starts(alternatives, index));
  if (typed.length === words.length && typed.every((alternatives, index) => alternatives.some((word) => word === folded[index] || word === words[index]))) return "exact";
  if (typed.length <= words.length && typed.every((alternatives, index) => starts(alternatives, index))) return "starts";
  if (typed.every(startsAny)) return "words";
  if (typed.every((alternatives) => startsAny(alternatives) || alternatives.some((word) => folded.some((candidate) => isSimilarWord(word, candidate))))) return "similar";
  if (typedCompact.length >= 2 && [option.code, option.catalogNumber].some((value) => compactOf(value).includes(typedCompact))) return "code";
  return null;
}

const KIND_ORDER: Record<HonorSearchKind, number> = { all: 0, exact: 0, starts: 1, words: 2, similar: 3, code: 4 };

/**
 * The honors matching `query`, best first, each with how it matched (so a picker can label "similar" names). Blank
 * keeps all, stocked-first (#2134: honors AdventSource has a patch for, then the optional ones, the given order kept
 * inside each). Within the first three kinds the given order is kept (the catalog arrives sorted by name); similar and
 * code matches sort by name. Stock only breaks ties inside a tier, so the match ranking always comes first.
 * "GC" or "NAD" typed as a whole word filters by approval authority and is not matched against names (only when the
 * options carry the authority; `authorityWords: false` turns it off). Never mutates the input.
 */
export function searchHonors<T extends HonorSearchable>(options: readonly T[], query: string | undefined, settings: { authorityWords?: boolean } = {}): HonorSearchMatch<T>[] {
  const authority = settings.authorityWords !== false && options.some((option) => option.approvalAuthority !== undefined)
    ? parseAuthorityWords(query)
    : { groups: new Set<"GC" | "NAD">(), text: query ?? "" };
  const pool = authority.groups.size === 0 ? options : options.filter((option) => (authority.groups as ReadonlySet<string>).has(approvalGroup(option.approvalAuthority)));
  const typed = alternativesOf(authority.text);
  if (typed.length === 0) return stockedFirst(pool).map((option) => ({ option, kind: "all" as const }));
  const typedCompact = compactOf(authority.text);
  const matches: Array<HonorSearchMatch<T> & { index: number }> = [];
  pool.forEach((option, index) => {
    const kind = classify(option, typed, typedCompact);
    if (kind) matches.push({ option, kind, index });
  });
  return matches
    .sort((a, b) => {
      if (KIND_ORDER[a.kind] !== KIND_ORDER[b.kind]) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
      const stock = stockRank(a.option) - stockRank(b.option);
      if (stock !== 0) return stock;
      if (KIND_ORDER[a.kind] >= 3) return a.option.name.localeCompare(b.option.name, "en-US") || a.index - b.index;
      return a.index - b.index;
    })
    .map(({ option, kind }) => ({ option, kind }));
}

export type ComboboxKeyState = { open: boolean; active: number; count: number };
export type ComboboxKeyResult = { open: boolean; active: number; choose: boolean; handled: boolean };

/**
 * What a key does in the honor combobox (#819), kept pure so it can be tested
 * without a browser. Arrow keys open the list and wrap through the matches,
 * Enter chooses the active match (and is left alone while the list is closed,
 * so a form can still submit), Escape closes an open list and is left alone
 * otherwise so an enclosing dialog can close, Tab closes without handling.
 */
export function comboboxKeyResult(key: string, state: ComboboxKeyState): ComboboxKeyResult {
  const last = Math.max(state.count - 1, 0);
  const keep = { open: state.open, active: Math.min(state.active, last), choose: false, handled: false };
  switch (key) {
    case "ArrowDown":
      return { ...keep, open: true, handled: true, active: state.open && state.count > 0 ? (keep.active + 1) % state.count : 0 };
    case "ArrowUp":
      return { ...keep, open: true, handled: true, active: state.open && state.count > 0 ? (keep.active - 1 + state.count) % state.count : last };
    case "Enter":
      return state.open && state.count > 0 ? { ...keep, choose: true, handled: true } : { ...keep, handled: state.open };
    case "Escape":
      return state.open ? { ...keep, open: false, handled: true } : keep;
    case "Tab":
      return { ...keep, open: false };
    default:
      return keep;
  }
}

export type ComboboxPlacementInput = {
  /** The input's top and bottom edges, in viewport pixels. */
  anchorTop: number;
  anchorBottom: number;
  /** The visible area the list may use (the window, or the dialog or scroll box around the field), in viewport pixels. */
  boundsTop: number;
  boundsBottom: number;
  /** The full height of the list if nothing limited it. */
  contentHeight: number;
};
export type ComboboxPlacement = { side: "below" | "above"; maxHeight: number };

/** The tallest the floating list gets (14rem), and the least it is squeezed to so a few choices still show. */
export const COMBOBOX_LIST_MAX_HEIGHT = 224;
export const COMBOBOX_LIST_MIN_HEIGHT = 96;
const COMBOBOX_LIST_GAP = 4;
const COMBOBOX_EDGE_MARGIN = 8;

/**
 * Where the floating honor/class list goes (the owner's Oct 13 request), kept
 * pure so it can be tested without a browser. It opens below the field when it
 * fits there (or when below has more room than above), otherwise above, and its
 * height is capped to the room on that side so it never runs off the screen or
 * out of the dialog around it. It scrolls inside itself past that.
 */
export function comboboxPopoverPlacement(input: ComboboxPlacementInput): ComboboxPlacement {
  const wanted = Math.min(Math.max(input.contentHeight, 0), COMBOBOX_LIST_MAX_HEIGHT);
  const below = input.boundsBottom - input.anchorBottom - COMBOBOX_LIST_GAP - COMBOBOX_EDGE_MARGIN;
  const above = input.anchorTop - input.boundsTop - COMBOBOX_LIST_GAP - COMBOBOX_EDGE_MARGIN;
  const side = below >= wanted || below >= above ? "below" : "above";
  const room = side === "below" ? below : above;
  return {
    side,
    maxHeight: Math.floor(Math.max(COMBOBOX_LIST_MIN_HEIGHT, Math.min(COMBOBOX_LIST_MAX_HEIGHT, room))),
  };
}

/** The bulk popup's member search: first and last name, from the start of any word. */
export function filterPeopleByWordPrefix<T extends { firstName: string; lastName: string }>(people: readonly T[], query: string | undefined): T[] {
  return people.filter((person) => matchesWordPrefixes(formatPersonName(person), query));
}
