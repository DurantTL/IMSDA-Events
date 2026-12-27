import { formatPersonName } from "@/lib/person-name";
import { closeHonor, closeName, honorWords, partOfLongerTitle, type NameParts } from "@/modules/honors/grid-match-domain";
import { searchHonors, type HonorSearchable } from "@/modules/honors/honor-search";

/**
 * Reading a club's own honors spreadsheet: a grid with people on one side,
 * honors on the other, and an X where a person has that honor. Pure (no
 * database, no file reading), and safe to use in the browser.
 *
 * Nothing here decides what an X means (finished, or only worked on), and
 * nothing is saved: this builds a preview. Only exact name matches are chosen
 * for the director; anything looser is offered as a suggestion.
 */

export const GRID_MAX_PEOPLE = 500;
export const GRID_MAX_HONORS = 800;
const GRID_MAX_ROW_PEOPLE = 2_000;
const HEADER_SEARCH_ROWS = 15;
const MAX_SUGGESTIONS = 5;
const MAX_OTHER_VALUES = 20;
/** Longer titles are matched exactly or not at all: the loose search grows with the length of what it is given. */
const MAX_LOOSE_SEARCH_LENGTH = 40;
/** And only this many titles are searched loosely, so one file's work stays small. */
const MAX_LOOSE_SEARCHES = 40;
/** Titles past this are not compared word by word. */
const MAX_CLOSE_TITLE_LENGTH = 60;

export type GridSheet = { name: string; matrix: string[][]; hidden?: ReadonlySet<number> };
export type GridHonorOption = HonorSearchable & { id: string };
export type GridRosterMember = {
  memberId: string;
  firstName: string;
  lastName: string;
  classLevel?: string | null;
  honors: Array<{ honorId: string; status: "IN_PROGRESS" | "COMPLETED" }>;
};

export type GridHonor = {
  key: string;
  label: string;
  honorId: string | null;
  /** The one catalog honor this is close to, offered for the director to accept. */
  closeId: string | null;
  suggestions: string[];
};
export type GridPerson = {
  key: string;
  label: string;
  memberId: string | null;
  /** The one roster member this is close to, offered for the director to accept. */
  closeId: string | null;
  suggestions: string[];
  honorKeys: string[];
  marks: Array<{ honorKey: string; code: string }>;
  /** The same name is on two rows of one tab, so it may be two people: never matched automatically. */
  repeated: boolean;
  /** A one-word name found on several tabs and listed once. */
  mergedTabs: boolean;
};
export type GridPreview = {
  sheets: Array<{ name: string; read: boolean }>;
  honors: GridHonor[];
  people: GridPerson[];
  /** Cells that held something other than a mark; they are not counted. */
  otherValues: string[];
  /** Each kind of mark found, with the sheet's own word for it when it has a key. */
  codes: Array<{ code: string; count: number; keyLabel: string }>;
  /** Rows hidden in the workbook. Clubs hide former members there. */
  hiddenRows: number;
  /** People only on hidden rows who aren't on the roster: offered for the club's past-member archive, never saved as members. */
  past: Array<{ key: string; label: string; repeated: boolean; marks: Array<{ honorKey: string; code: string }> }>;
};

/** What a mark is saved as. "" is not saved. */
export type MarkMeaning = "HAS" | "NEEDS" | "IN_PROGRESS" | "";

export class HonorsGridError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HonorsGridError";
  }
}

const MARKS = new Set(["x", "xx", "✓", "✔", "✔️", "☑", "✅", "✗", "✘"]);
export const isGridMark = (value: string) => MARKS.has(value.trim().toLowerCase());

/** The code a cell holds: "X" for any tick, or, on a sheet with its own key, a digit or "?". Null for anything else. */
function cellCode(value: string, keyed: boolean) {
  const trimmed = value.trim();
  if (isGridMark(trimmed)) return "X";
  if (!keyed) return null;
  return /^[0-9?]$/.test(trimmed) ? trimmed : null;
}

/** A note written out in place of the code, like "Needs, order elsewhere", is read as the key's Needs code. */
function writtenNeeds(value: string, key: ReadonlyMap<string, string>) {
  // Only a plain "Needs", or one that goes on to say where to order: "Needs 2 more requirements" is not earned.
  if (!/^needs?(\s*[,;(-].*\b(order|advent ?source)\b.*)?$/i.test(value.trim())) return null;
  return [...key].find(([, label]) => defaultMeaning(label) === "NEEDS")?.[0] ?? null;
}

/** A sheet's own key, written as rows like `(2)  =  Has`. */
function findKey(matrix: readonly string[][], into: Map<string, string>) {
  for (const row of matrix) {
    const equals = row.findIndex((cell) => cell?.trim() === "=");
    if (equals < 1) continue;
    const code = /^\(?([0-9?])\)?$/.exec((row[equals - 1] ?? "").trim())?.[1];
    const label = (row[equals + 1] ?? "").trim();
    if (code && label && !into.has(code)) into.set(code, label.slice(0, 40));
  }
}

/** The starting choice for a mark, only where the sheet's own key says it plainly: the director can change it. */
export function defaultMeaning(keyLabel: string): MarkMeaning {
  const label = keyLabel.trim();
  if (/^has( it)?$/i.test(label)) return "HAS";
  return /^needs?( (it|patch))?$/i.test(label) ? "NEEDS" : "";
}

/** A banner spaced out letter by letter reads as one word once the spaces are gone. */
const squashed = (value: string) => normalizeGridText(value).replaceAll(" ", "");

/**
 * Some club sheets put honors after uniforms, camporees and other records, under
 * banners such as "Miscellaneous Honors". The columns those banners cover are
 * then the only honor columns: from the first one that says "honors" to the
 * first after it that says "awards". Null when there is no such banner.
 */
function honorBannerRange(grid: readonly string[][], headerRow: number) {
  for (let row = 0; row < headerRow; row += 1) {
    const from = grid[row]!.findIndex((cell) => squashed(cell ?? "").endsWith("honors"));
    if (from < 0) continue;
    const after = grid[row]!.findIndex((cell, column) => column > from && squashed(cell ?? "").endsWith("awards"));
    return { from, to: after < 0 ? Number.MAX_SAFE_INTEGER : after };
  }
  return null;
}

/** Lower case, no accents or punctuation, single spaces. */
export function normalizeGridText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function honorIndex(honors: readonly GridHonorOption[]) {
  const index = new Map<string, string[]>();
  for (const honor of honors) {
    const key = normalizeGridText(honor.name);
    index.set(key, [...(index.get(key) ?? []), honor.id]);
  }
  return index;
}

type CatalogWords = Array<{ id: string; words: string[] }>;

/** The single catalog honor a title is close to; none when two fit. */
function closeHonorId(typed: string, catalog: CatalogWords) {
  if (typed.length > MAX_CLOSE_TITLE_LENGTH) return null;
  const words = honorWords(typed);
  let found: string | null = null;
  for (const honor of catalog) {
    // "Leather" may well mean Leather Craft, so nothing else is offered for it.
    if (partOfLongerTitle(words, honor.words)) return null;
    if (!closeHonor(words, honor.words)) continue;
    if (found) return null;
    found = honor.id;
  }
  return found;
}

function matchHonor(label: string, index: Map<string, string[]>, honors: readonly GridHonorOption[], catalog: CatalogWords, budget: { left: number }) {
  const exact = index.get(normalizeGridText(label)) ?? [];
  if (exact.length === 1) return { honorId: exact[0]!, closeId: null, suggestions: [] as string[] };
  const typed = normalizeGridText(label);
  let loose: string[] = [];
  if (typed && typed.length <= MAX_LOOSE_SEARCH_LENGTH && budget.left > 0) {
    budget.left -= 1;
    loose = searchHonors(honors, typed).slice(0, MAX_SUGGESTIONS).map((match) => match.option.id);
  }
  const closeId = exact.length > 1 ? null : closeHonorId(typed, catalog);
  const suggestions = [...new Set([...(closeId ? [closeId] : []), ...exact, ...loose])].slice(0, MAX_SUGGESTIONS);
  return { honorId: null, closeId, suggestions };
}

/** "Doe, Sam" and "Sam Doe" read the same way. */
export function nameKey(value: string) {
  const comma = value.indexOf(",");
  const ordered = comma < 0 ? value : `${value.slice(comma + 1)} ${value.slice(0, comma)}`;
  return normalizeGridText(ordered);
}

function matchPerson(label: string, roster: readonly GridRosterMember[]) {
  const key = nameKey(label);
  const exact = roster.filter((member) => normalizeGridText(formatPersonName(member)) === key);
  if (exact.length === 1) return { memberId: exact[0]!.memberId, suggestions: [] as string[] };
  if (exact.length > 1) return { memberId: null, suggestions: exact.map((member) => member.memberId) };
  const words = key.split(" ").filter(Boolean);
  const first = words[0] ?? "";
  const last = words.length > 1 ? words[words.length - 1]! : "";
  const close = roster.filter((member) => {
    const memberFirst = normalizeGridText(member.firstName);
    const memberLast = normalizeGridText(member.lastName);
    // A first name alone, a shared last name with the same initial, or the same first name with a last initial.
    if (!last) return memberFirst === first || memberLast === first;
    if (memberLast === last || memberLast.endsWith(` ${last}`)) return memberFirst.startsWith(first[0]!);
    return memberFirst === first && memberLast.startsWith(last);
  });
  return { memberId: null, suggestions: close.slice(0, MAX_SUGGESTIONS).map((member) => member.memberId) };
}

/** First word is the given name, the rest the last name; "Doe, Sam" is turned around first. */
function typedParts(label: string): NameParts {
  const [first = "", ...rest] = nameKey(label).split(" ");
  return { first, last: rest.join(" ") };
}

/** The single roster member a name is close to; none when two fit. */
function closeMemberId(label: string, roster: ReadonlyArray<NameParts & { memberId: string }>, taken: ReadonlySet<string | null>) {
  const typed = typedParts(label);
  const fits = roster.filter((member) => closeName(typed, member));
  return fits.length === 1 && !taken.has(fits[0]!.memberId) ? fits[0]!.memberId : null;
}

const NAME_HEADERS = new Set(["name", "full name", "pathfinder", "pathfinders", "pathfinder name", "adventurer", "adventurer name", "member", "member name", "student", "student name", "child", "child name"]);
const FIRST_HEADERS = new Set(["first", "first name"]);
const LAST_HEADERS = new Set(["last", "last name"]);
const HONOR_HEADERS = new Set(["honor", "honors", "honor name"]);
/** Rows or columns that describe the grid and are not a person. */
const NOT_A_PERSON = new Set(["total", "totals", "count", "key"]);

function transpose(matrix: string[][]) {
  const width = matrix.reduce((widest, row) => Math.max(widest, row.length), 0);
  return Array.from({ length: width }, (_, column) => matrix.map((row) => row[column] ?? ""));
}

/** The row that names the most honors, within the first few rows. */
function findHonorRow(matrix: string[][], index: Map<string, string[]>) {
  let best = { row: -1, score: 0 };
  for (let row = 0; row < Math.min(matrix.length, HEADER_SEARCH_ROWS); row += 1) {
    const score = matrix[row]!.filter((cell) => index.has(normalizeGridText(cell))).length;
    if (score > best.score) best = { row, score };
  }
  return best;
}

type SheetGrid = {
  honorLabels: Map<number, string>;
  people: Array<{ label: string; marks: Array<{ column: number; code: string }>; hidden: boolean }>;
  otherValues: string[];
  hiddenRows: number;
  banner: boolean;
};
type Candidate = { grid: string[][]; row: number; score: number };

const headerHas = (candidate: Candidate, names: Set<string>) => candidate.grid[candidate.row]!.some((cell) => names.has(normalizeGridText(cell)));

/** How many roster members are named down the side, under the honor row. */
function rosterNamesIn(candidate: Candidate, rosterKeys: ReadonlySet<string>) {
  const body = candidate.grid.slice(candidate.row + 1);
  const width = Math.min(3, candidate.grid[candidate.row]!.length);
  let best = 0;
  for (let column = 0; column < width; column += 1) {
    best = Math.max(best, body.filter((row) => rosterKeys.has(nameKey(row[column] ?? ""))).length);
  }
  return best;
}

/** Whether honors run across the top (the usual layout) or down the side. Refuses to guess when nothing tells them apart. */
function chooseLayout(across: Candidate, down: Candidate, rosterKeys: ReadonlySet<string>): Candidate {
  if (down.score === 0) return across;
  if (across.score === 0) return down;
  if (headerHas(across, new Set([...NAME_HEADERS, ...FIRST_HEADERS, ...LAST_HEADERS]))) return across;
  // Roster names say more than a header word: a banner reading "Honors" can sit over either layout.
  const namesAcross = rosterNamesIn(across, rosterKeys);
  const namesDown = rosterNamesIn(down, rosterKeys);
  if (namesAcross !== namesDown) return namesAcross > namesDown ? across : down;
  if (across.score !== down.score) return across.score > down.score ? across : down;
  if (headerHas(down, HONOR_HEADERS)) return down;
  throw new HonorsGridError("It isn't clear which way this sheet runs. Put the word Name above the names, or Honor above the honor names, and upload it again.");
}

/** The column that holds names when no header says so: the first with words in it, so a "#" column is passed over. */
function firstWordColumn(body: string[][]) {
  for (let column = 0; column < 3; column += 1) {
    if (body.some((row) => /\p{L}/u.test(row[column] ?? "") && !isGridMark(row[column] ?? ""))) return column;
  }
  return 0;
}

/**
 * When no honor title in the whole file is spelled like the catalog's, a row
 * that says "Name" (or "Honor", for a sheet turned the other way) with marks
 * under it still shows where the grid is. Of several such rows, the one heading
 * the most marked columns wins, so a banner above it is passed over.
 */
function findLabelledGrid(matrix: string[][], turned: string[][]): Candidate | null {
  for (const [grid, labels] of [[matrix, new Set([...NAME_HEADERS, ...FIRST_HEADERS])], [turned, HONOR_HEADERS]] as const) {
    let best: { row: number; marked: number } | null = null;
    for (let row = 0; row < Math.min(grid.length, HEADER_SEARCH_ROWS); row += 1) {
      if (!grid[row]!.some((cell) => labels.has(normalizeGridText(cell)))) continue;
      const body = grid.slice(row + 1);
      const marked = grid[row]!.filter((title, column) => title.trim() !== "" && body.some((cells) => isGridMark(cells[column] ?? ""))).length;
      if (marked > 0 && (!best || marked > best.marked)) best = { row, marked };
    }
    if (best) return { grid, row: best.row, score: 0 };
  }
  return null;
}

function readSheet(sheet: GridSheet, index: Map<string, string[]>, rosterKeys: ReadonlySet<string>, byLabel: boolean, key: ReadonlyMap<string, string>): SheetGrid | null {
  const keyed = key.size > 0;
  const { matrix } = sheet;
  const turned = transpose(matrix);
  const acrossRow = findHonorRow(matrix, index);
  const downRow = findHonorRow(turned, index);
  const chosen = acrossRow.score === 0 && downRow.score === 0
    ? (byLabel ? findLabelledGrid(matrix, turned) : null)
    : chooseLayout({ grid: matrix, ...acrossRow }, { grid: turned, ...downRow }, rosterKeys);
  if (!chosen) return null;
  const header = chosen.grid[chosen.row]!.map((cell) => (cell ?? "").trim());
  // Hidden rows are only known for a sheet read the usual way round.
  const hidden = chosen.grid === matrix ? sheet.hidden : undefined;
  let hiddenRows = 0;
  const body: string[][] = [];
  const hiddenBody = new Set<string[]>();
  chosen.grid.forEach((row, position) => {
    if (position <= chosen.row || !row.some((cell) => cell && cell.trim() !== "")) return;
    if (hidden?.has(position)) {
      hiddenRows += 1;
      hiddenBody.add(row);
    }
    body.push(row);
  });

  const normalized = header.map(normalizeGridText);
  const firstColumn = normalized.findIndex((cell) => FIRST_HEADERS.has(cell));
  const lastColumn = normalized.findIndex((cell) => LAST_HEADERS.has(cell));
  let nameColumns: number[];
  if (firstColumn >= 0 && lastColumn >= 0) nameColumns = [firstColumn, lastColumn];
  else {
    const named = normalized.findIndex((cell) => NAME_HEADERS.has(cell) || HONOR_HEADERS.has(cell));
    nameColumns = [named >= 0 ? named : firstWordColumn(body)];
  }

  // An honor column is any other titled column that holds a mark, or that is named like a catalog honor.
  const range = honorBannerRange(chosen.grid, chosen.row);
  const honorLabels = new Map<number, string>();
  header.forEach((label, column) => {
    if (!label || nameColumns.includes(column)) return;
    if (range && (column < range.from || column >= range.to)) return;
    const known = index.has(normalizeGridText(label));
    if (!known && /\btotals?$/i.test(label)) return;
    if (known || body.some((row) => cellCode(row[column] ?? "", keyed) !== null)) honorLabels.set(column, label);
  });

  const otherValues = new Set<string>();
  const people: SheetGrid["people"] = [];
  for (const row of body) {
    const label = nameColumns.map((column) => (row[column] ?? "").trim()).filter(Boolean).join(" ");
    // Count rows at the foot of a sheet ("# to Order", "Honor Totals") are not people.
    if (!label || label.startsWith("#") || NOT_A_PERSON.has(normalizeGridText(label)) || /\btotals?\b/i.test(label)) continue;
    const marks: Array<{ column: number; code: string }> = [];
    for (const column of honorLabels.keys()) {
      const value = (row[column] ?? "").trim();
      if (!value) continue;
      const code = cellCode(value, keyed) ?? writtenNeeds(value, key);
      if (code !== null) marks.push({ column, code });
      else if (otherValues.size < MAX_OTHER_VALUES) otherValues.add(value.slice(0, 40));
    }
    people.push({ label, marks, hidden: hiddenBody.has(row) });
  }
  return { honorLabels, people, otherValues: [...otherValues], hiddenRows, banner: range !== null };
}

/**
 * The preview for every tab of a workbook. An honor on several tabs is listed
 * once. So is a person (one tab per class, say), unless a name is on two rows of
 * one tab: those rows are kept apart and left for the director.
 */
export function buildHonorsGridPreview(
  sheets: readonly GridSheet[],
  honors: readonly GridHonorOption[],
  roster: readonly GridRosterMember[],
): GridPreview {
  const index = honorIndex(honors);
  const rosterKeys = new Set(roster.map((member) => normalizeGridText(formatPersonName(member))));
  const honorByKey = new Map<string, GridHonor>();
  const searches = { left: MAX_LOOSE_SEARCHES };
  const catalog = honors.map((honor) => ({ id: honor.id, words: honorWords(normalizeGridText(honor.name)) }));
  const rosterParts = roster.map((member) => ({ memberId: member.memberId, first: normalizeGridText(member.firstName), last: normalizeGridText(member.lastName) }));
  const otherValues = new Set<string>();
  const read: GridPreview["sheets"] = [];
  const rows: Array<{ name: string; label: string; tab: number; marks: Array<{ honorKey: string; code: string }> }> = [];
  const key = new Map<string, string>();
  for (const sheet of sheets) findKey(sheet.matrix, key);
  let hiddenRows = 0;
  const hiddenPeople: typeof rows = [];

  // A tab of attendance or dues also has names and marks, so tabs are only read by their labels when no tab names an honor.
  const byLabel = !sheets.some((sheet) => findHonorRow(sheet.matrix, index).score > 0 || findHonorRow(transpose(sheet.matrix), index).score > 0);
  let grids = sheets.map((sheet) => ({ sheet, grid: sheet.matrix.length === 0 ? null : readSheet(sheet, index, rosterKeys, byLabel, key) }));
  // A workbook laid out under honor banners holds one honors tab; its other tabs are order forms and old copies.
  if (grids.some(({ grid }) => grid?.banner)) {
    const banners = grids.filter(({ grid }) => grid?.banner);
    const current = banners.filter(({ sheet }) => !/backup|\bold\b|copy|archive/i.test(sheet.name));
    const chosen = new Set((current.length > 0 ? current : banners).map(({ sheet }) => sheet));
    grids = grids.map((entry) => (chosen.has(entry.sheet) ? entry : { sheet: entry.sheet, grid: null }));
  }
  grids.forEach(({ sheet, grid }, tab) => {
    if (sheet.matrix.length === 0) return;
    read.push({ name: sheet.name, read: grid !== null });
    if (!grid) return;
    hiddenRows += grid.hiddenRows;
    for (const value of grid.otherValues) otherValues.add(value);
    // Only honors someone has a mark for are listed: a wide club sheet names hundreds it never used.
    const used = new Set(grid.people.flatMap((person) => person.marks.map((mark) => mark.column)));
    const keyByColumn = new Map<number, string>();
    for (const [column, label] of grid.honorLabels) {
      if (!used.has(column)) continue;
      const honorKey = normalizeGridText(label) || label;
      keyByColumn.set(column, honorKey);
      if (!honorByKey.has(honorKey)) {
        if (honorByKey.size >= GRID_MAX_HONORS) throw new HonorsGridError(`That file has more than ${GRID_MAX_HONORS} honors. Split it into smaller files.`);
        honorByKey.set(honorKey, { key: honorKey, label, ...matchHonor(label, index, honors, catalog, searches) });
      }
    }
    for (const person of grid.people) {
      if (rows.length + hiddenPeople.length >= GRID_MAX_ROW_PEOPLE) throw new HonorsGridError(`That file has too many rows of names. Split it into smaller files.`);
      (person.hidden ? hiddenPeople : rows).push({ name: nameKey(person.label) || person.label, label: person.label, tab, marks: person.marks.map((mark) => ({ honorKey: keyByColumn.get(mark.column)!, code: mark.code })) });
    }
  });

  const seenOnTab = new Set<string>();
  const repeatedNames = new Set<string>();
  for (const row of rows) {
    const onTab = `${row.tab}\n${row.name}`;
    if (seenOnTab.has(onTab)) repeatedNames.add(row.name);
    seenOnTab.add(onTab);
  }
  const personByKey = new Map<string, { label: string; name: string; tabs: Set<number>; marks: Map<string, string> }>();
  rows.forEach((row, position) => {
    // A row with no marks adds nothing (section titles have none), but it has already counted toward a repeated name.
    if (row.marks.length === 0) return;
    const personKey = repeatedNames.has(row.name) ? `${row.name} #${position + 1}` : row.name;
    let entry = personByKey.get(personKey);
    if (!entry) {
      if (personByKey.size >= GRID_MAX_PEOPLE) throw new HonorsGridError(`That file has more than ${GRID_MAX_PEOPLE} people. Split it into smaller files.`);
      entry = { label: row.label, name: row.name, tabs: new Set(), marks: new Map() };
      personByKey.set(personKey, entry);
    }
    entry.tabs.add(row.tab);
    for (const mark of row.marks) {
      const weight = (code: string) => ({ HAS: 2, NEEDS: 1, IN_PROGRESS: 0, "": 0 })[defaultMeaning(key.get(code) ?? "")];
      const earlier = entry.marks.get(mark.honorKey);
      if (earlier === undefined || weight(mark.code) > weight(earlier)) entry.marks.set(mark.honorKey, mark.code);
    }
  });

    // Where two marks for one honor differ, the one that says more stands.
  const weigh = (marks: Map<string, string>, honorKey: string, code: string) => {
    const weight = (value: string) => ({ HAS: 2, NEEDS: 1, IN_PROGRESS: 0, "": 0 })[defaultMeaning(key.get(value) ?? "")];
    const earlier = marks.get(honorKey);
    if (earlier === undefined || weight(code) > weight(earlier)) marks.set(honorKey, code);
  };
  // Clubs hide former members' rows. A hidden name that is, or may be, someone on the roster is matched like any other;
  // the rest are past members. A name that also has a marked visible row adds its marks to that person.
  const hiddenByName = new Map<string, { label: string; tabs: Set<number>; marks: Map<string, string>; repeated: boolean; seen: Set<number> }>();
  for (const row of hiddenPeople) {
    if (row.marks.length === 0) continue;
    const entry = hiddenByName.get(row.name) ?? { label: row.label, tabs: new Set<number>(), marks: new Map<string, string>(), repeated: false, seen: new Set<number>() };
    entry.repeated ||= entry.seen.has(row.tab);
    entry.seen.add(row.tab);
    entry.tabs.add(row.tab);
    for (const mark of row.marks) weigh(entry.marks, mark.honorKey, mark.code);
    hiddenByName.set(row.name, entry);
  }
  const sorted = (name: string) => name.split(" ").sort().join(" ");
  const rosterNames = new Set(roster.map((member) => sorted(nameKey(formatPersonName(member)))));
  const past: GridPreview["past"] = [];
  // First names and initials count too: the director decides, the same as for a visible row.
  const mayBeMember = (label: string) => {
    const match = matchPerson(label, roster);
    return Boolean(match.memberId) || match.suggestions.length > 0;
  };
  for (const [name, hiddenEntry] of hiddenByName) {
    const visible = personByKey.get(name);
    if (visible) {
      for (const [honorKey, code] of hiddenEntry.marks) weigh(visible.marks, honorKey, code);
    } else if (rosterNames.has(sorted(name)) || mayBeMember(hiddenEntry.label) || closeMemberId(hiddenEntry.label, rosterParts, new Set())) {
      if (hiddenEntry.repeated) repeatedNames.add(name);
      personByKey.set(name, { label: hiddenEntry.label, name, tabs: hiddenEntry.tabs, marks: hiddenEntry.marks });
    } else {
      if (past.length >= GRID_MAX_PEOPLE) throw new HonorsGridError(`That file has more than ${GRID_MAX_PEOPLE} past members. Split it into smaller files.`);
      past.push({ key: name, label: hiddenEntry.label, repeated: hiddenEntry.repeated, marks: [...hiddenEntry.marks].map(([honorKey, code]) => ({ honorKey, code })) });
    }
  }

  if (honorByKey.size === 0 || (personByKey.size === 0 && past.length === 0)) {
    throw new HonorsGridError("No honors grid was found. Put names down one side, honor names across the top, and an X where someone has the honor.");
  }

  /** Members another row already matched exactly are not offered to a second, differently spelled one. */
  const taken = new Set([...personByKey.values()].filter((person) => !repeatedNames.has(person.name)).map((person) => matchPerson(person.label, roster).memberId));

  const people = [...personByKey].map(([key, person]) => {
      const repeated = repeatedNames.has(person.name);
      const match = matchPerson(person.label, roster);
      const closeId = repeated || match.memberId
        ? null
        : closeMemberId(person.label, rosterParts, taken);
      return {
        key,
        label: person.label,
        memberId: repeated ? null : match.memberId,
        closeId,
        suggestions: repeated && match.memberId ? [match.memberId] : [...new Set([...(closeId ? [closeId] : []), ...match.suggestions])].slice(0, MAX_SUGGESTIONS),
        honorKeys: [...person.marks.keys()],
        marks: [...person.marks].map(([honorKey, code]) => ({ honorKey, code })),
        repeated,
        mergedTabs: !repeated && person.tabs.size > 1 && !person.name.includes(" "),
      };
    });
  // Two rows close to one member may be two people, so neither is offered for accepting together.
  const offered = new Map<string, number>();
  for (const person of people) if (person.closeId) offered.set(person.closeId, (offered.get(person.closeId) ?? 0) + 1);

  const counts = new Map<string, number>();
  for (const person of [...people, ...past]) for (const mark of person.marks) counts.set(mark.code, (counts.get(mark.code) ?? 0) + 1);

  return {
    codes: [...counts].sort(([, a], [, b]) => b - a).map(([code, count]) => ({ code, count, keyLabel: key.get(code) ?? "" })),
    hiddenRows,
    past,
    sheets: read,
    honors: [...honorByKey.values()],
    people: people.map((person) => (person.closeId && offered.get(person.closeId)! > 1 ? { ...person, closeId: null } : person)),
    otherValues: [...otherValues].slice(0, MAX_OTHER_VALUES),
  };
}

/** What the director chose for a name or honor: an id, or "" to leave it out. */
export type GridChoices = { people: Record<string, string>; honors: Record<string, string> };

export type GridRecord = { memberId: string; honorId: string; meaning: Exclude<MarkMeaning, ""> };

export type GridSummary = {
  /** What a save would send: one per member and honor. */
  records: GridRecord[];
  /** Records that would add something new. */
  newRecords: number;
  /** New records among them whose patch still has to be ordered. */
  toOrder: number;
  /** Records the member already has as completed. */
  alreadyCompleted: number;
  /** Marks set to in progress on an honor already in progress. */
  alreadyInProgress: number;
  /** Marks whose person or honor isn't chosen, or whose kind is set to not save. */
  notIncluded: number;
  /** Marks repeated because two names or two columns were matched to one. */
  duplicates: number;
  totalMarks: number;
};

/** When two marks land on one member and honor, the one saying the most is kept. */
const RANK = { HAS: 3, NEEDS: 2, IN_PROGRESS: 1 } as const;

export function summarizeHonorsGrid(
  preview: GridPreview,
  choices: GridChoices,
  roster: readonly GridRosterMember[],
  meanings: Readonly<Record<string, MarkMeaning>>,
): GridSummary {
  const members = new Map(roster.map((member) => [member.memberId, member]));
  const honorIds = new Map(preview.honors.map((honor) => [honor.key, choices.honors[honor.key] ?? honor.honorId ?? ""]));
  const summary: GridSummary = { records: [], newRecords: 0, toOrder: 0, alreadyCompleted: 0, alreadyInProgress: 0, notIncluded: 0, duplicates: 0, totalMarks: 0 };
  const records = new Map<string, GridRecord>();
  for (const person of preview.people) {
    const member = members.get(choices.people[person.key] ?? person.memberId ?? "");
    for (const mark of person.marks) {
      summary.totalMarks += 1;
      const honorId = honorIds.get(mark.honorKey);
      const meaning = meanings[mark.code] ?? "";
      if (!member || !honorId || !meaning) {
        summary.notIncluded += 1;
        continue;
      }
      const pair = `${member.memberId}:${honorId}`;
      const earlier = records.get(pair);
      if (earlier) summary.duplicates += 1;
      if (!earlier || RANK[meaning] > RANK[earlier.meaning]) records.set(pair, { memberId: member.memberId, honorId, meaning });
    }
  }
  summary.records = [...records.values()];
  for (const record of summary.records) {
    const current = members.get(record.memberId)!.honors.find((honor) => honor.honorId === record.honorId);
    if (current?.status === "COMPLETED") summary.alreadyCompleted += 1;
    else if (current && record.meaning === "IN_PROGRESS") summary.alreadyInProgress += 1;
    else {
      summary.newRecords += 1;
      if (record.meaning === "NEEDS") summary.toOrder += 1;
    }
  }
  return summary;
}

export type GridArchiveEntry = { name: string; honorIds: string[] };

/** The names and earned honors to keep in the club's archive. In-progress and unsaved marks are left out. */
export function buildArchiveEntries(
  people: ReadonlyArray<{ label: string; marks: ReadonlyArray<{ honorKey: string; code: string }> }>,
  preview: GridPreview,
  honorChoices: Readonly<Record<string, string>>,
  meanings: Readonly<Record<string, MarkMeaning>>,
): GridArchiveEntry[] {
  const honorIds = new Map(preview.honors.map((honor) => [honor.key, honorChoices[honor.key] ?? honor.honorId ?? ""]));
  return people.flatMap((person) => {
    const earned = new Set(person.marks.flatMap((mark) => {
      const meaning = meanings[mark.code];
      const honorId = honorIds.get(mark.honorKey);
      return honorId && (meaning === "HAS" || meaning === "NEEDS") ? [honorId] : [];
    }));
    return earned.size > 0 ? [{ name: person.label, honorIds: [...earned] }] : [];
  });
}
