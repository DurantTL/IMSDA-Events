import { parseCsvMatrix } from "@/modules/imports/csv-parser";
import { parseHonorCsv, type HonorCsvRow } from "@/modules/honors/catalog-csv";
import { normalizeHonorCode, normalizeHonorText, stripZeroWidth } from "@/modules/honors/domain";
import {
  type ExistingHonorForRequirements,
  parseRequirementCsv,
  planRequirementImport,
  type RequirementCsvRow,
  type RequirementImportStep,
} from "@/modules/requirements/requirements-csv";

/**
 * The deploy-time honor sync (#2133): `npm run honors:sync` loads the honor
 * catalog, the wiki facts and the requirement text that ship with the app
 * (`docs/reference/imports/honors.csv`, `prisma/seed-data/honors/`) so staff
 * never upload them by hand. This is the pure planning step: given the files
 * and what is stored, it says what to create or fill. It never reads or writes
 * the database, so every rule here is covered by a unit test.
 *
 * The rule is "add what is missing, never change what is there":
 *  - an honor is created only when no honor has its code or its name
 *    (compared the way the catalog compares names);
 *  - an existing honor is never renamed, deactivated, deleted or moved to a
 *    category; its catalog number and category are filled only when empty;
 *  - skill level, year introduced, approval authority and answer key address
 *    are filled only where the stored value is empty;
 *  - requirement text is added only for an honor with no current set in that
 *    language; a set already there (whoever imported it) is never retired or
 *    replaced.
 */

/** An honor as stored, for matching and filling. */
export type SyncExistingHonor = {
  id: string;
  code: string;
  name: string;
  catalogNumber: string | null;
  category: string | null;
  skillLevel: number | null;
  yearIntroduced: number | null;
  approvalAuthority: string | null;
  answerKeyUrl: string | null;
  /** Left out by older callers; only STANDARD honors take catalog numbers and facts from the sync. */
  kind?: "STANDARD" | "REGIONAL" | "CUSTOM";
};

export type HonorFactFields = Pick<HonorCsvRow, "skillLevel" | "yearIntroduced" | "approvalAuthority" | "answerKeyUrl">;
const FACT_KEYS = ["skillLevel", "yearIntroduced", "approvalAuthority", "answerKeyUrl"] as const;

export type HonorSyncCreate = {
  code: string;
  name: string;
  description: string;
  isActive: boolean;
  catalogNumber: string | null;
  category: HonorCsvRow["category"] | null;
} & { [K in (typeof FACT_KEYS)[number]]: NonNullable<HonorCsvRow[K]> | null };

export type HonorSyncFill = {
  honorId: string;
  code: string;
  catalogNumber?: string;
  category?: NonNullable<HonorCsvRow["category"]>;
} & HonorFactFields;

export type SyncProblem = { file: string; line: number; label: string; message: string };

export type HonorSyncPlan = {
  creates: HonorSyncCreate[];
  fills: HonorSyncFill[];
  /** Catalog rows for an honor that is already stored and needs nothing filled, plus repeats of a code or name earlier in the file. */
  unchanged: number;
  problems: SyncProblem[];
};

/** The text of a data file with the invisible characters a name cell can carry (a zero-width space before a name) removed. */
export function cleanSyncFileText(text: string) {
  return stripZeroWidth(text);
}

function hasFact(row: HonorFactFields) {
  return FACT_KEYS.some((key) => row[key] !== undefined);
}

function factsOf(row: HonorFactFields): HonorFactFields {
  const facts: HonorFactFields = {};
  for (const key of FACT_KEYS) {
    if (row[key] !== undefined) (facts as Record<string, unknown>)[key] = row[key];
  }
  return facts;
}

/** Finds the stored honor a file row means: by code first, then by normalized name. */
export function honorMatcher<T extends { code: string; name: string }>(honors: readonly T[]) {
  const byCode = new Map<string, T>();
  const byName = new Map<string, T>();
  for (const honor of honors) {
    byCode.set(normalizeHonorCode(honor.code), honor);
    const name = normalizeHonorText(stripZeroWidth(honor.name));
    if (!byName.has(name)) byName.set(name, honor);
  }
  return {
    find(code: string, name: string): T | null {
      return byCode.get(normalizeHonorCode(code)) ?? (name ? byName.get(normalizeHonorText(stripZeroWidth(name))) ?? null : null) ?? null;
    },
    addCode(honor: T) {
      byCode.set(normalizeHonorCode(honor.code), honor);
      const name = normalizeHonorText(stripZeroWidth(honor.name));
      if (!byName.has(name)) byName.set(name, honor);
    },
  };
}

/**
 * Plans the honor and fact part of the sync. `catalogText` is the catalog file
 * (the staff import format), `factsText` the wiki facts file (Code, Name, Skill
 * Level, Year Introduced, Approval Authority, Answer Key URL); either may be
 * null when the file is absent. A row that fails the staff import's own checks
 * is reported and skipped, never stored.
 */
export function planHonorSync(
  catalogText: string | null,
  factsText: string | null,
  existing: readonly SyncExistingHonor[],
): HonorSyncPlan {
  const problems: SyncProblem[] = [];
  const parse = (text: string | null, file: string): HonorCsvRow[] => {
    if (text === null) return [];
    try {
      return parseHonorCsv(cleanSyncFileText(text));
    } catch (error) {
      problems.push({ file, line: 0, label: file, message: error instanceof Error ? error.message : "The file could not be read." });
      return [];
    }
  };
  const catalogRows = parse(catalogText, "honors.csv");
  const factRows = parse(factsText, "honor-facts.csv");

  const matcher = honorMatcher(existing);
  const reportable = (file: string, rows: readonly HonorCsvRow[]) => rows.filter((row) => {
    if (row.problems.length === 0) return true;
    problems.push({ file, line: row.line, label: row.code || row.name || `line ${row.line}`, message: row.problems.join(" ") });
    return false;
  });
  const catalog = reportable("honors.csv", catalogRows);
  const facts = reportable("honor-facts.csv", factRows);

  // What the facts file says, by code and by name, so a fact reaches the honor whichever of the two matches.
  const factsByCode = new Map<string, HonorCsvRow>();
  const factsByName = new Map<string, HonorCsvRow>();
  for (const row of facts) {
    if (!hasFact(row)) continue;
    if (!factsByCode.has(row.code)) factsByCode.set(row.code, row);
    const name = normalizeHonorText(row.name);
    if (!factsByName.has(name)) factsByName.set(name, row);
  }
  const factsFor = (code: string, name: string, own: HonorFactFields): HonorFactFields => {
    const wiki = factsByCode.get(code) ?? factsByName.get(normalizeHonorText(name));
    // A fact the catalog row carries itself wins over the facts file, as with the staff import.
    return { ...(wiki ? factsOf(wiki) : {}), ...factsOf(own) };
  };

  const creates: HonorSyncCreate[] = [];
  const fills = new Map<string, HonorSyncFill>();
  let unchanged = 0;
  const seenCodes = new Set<string>();
  const seenNames = new Set<string>();

  const fill = (honor: SyncExistingHonor, wanted: { catalogNumber?: string; category?: HonorCsvRow["category"] } & HonorFactFields) => {
    const patch: HonorSyncFill = fills.get(honor.id) ?? { honorId: honor.id, code: honor.code };
    let changed = false;
    if (wanted.catalogNumber !== undefined && !honor.catalogNumber && patch.catalogNumber === undefined) { patch.catalogNumber = wanted.catalogNumber; changed = true; }
    if (wanted.category !== undefined && !honor.category && patch.category === undefined) { patch.category = wanted.category; changed = true; }
    if (wanted.skillLevel !== undefined && honor.skillLevel === null && patch.skillLevel === undefined) { patch.skillLevel = wanted.skillLevel; changed = true; }
    if (wanted.yearIntroduced !== undefined && honor.yearIntroduced === null && patch.yearIntroduced === undefined) { patch.yearIntroduced = wanted.yearIntroduced; changed = true; }
    if (wanted.approvalAuthority !== undefined && honor.approvalAuthority === null && patch.approvalAuthority === undefined) { patch.approvalAuthority = wanted.approvalAuthority; changed = true; }
    if (wanted.answerKeyUrl !== undefined && honor.answerKeyUrl === null && patch.answerKeyUrl === undefined) { patch.answerKeyUrl = wanted.answerKeyUrl; changed = true; }
    if (changed) fills.set(honor.id, patch);
    return changed;
  };

  for (const row of catalog) {
    const name = normalizeHonorText(row.name);
    if (seenCodes.has(row.code) || seenNames.has(name)) { unchanged += 1; continue; }
    seenCodes.add(row.code);
    seenNames.add(name);
    const wantedFacts = factsFor(row.code, row.name, row);
    const honor = matcher.find(row.code, row.name);
    if (honor && honor.kind && honor.kind !== "STANDARD") {
      // A custom or regional honor with this code or name: never given a patch number or turned standard by the sync. Staff decide.
      problems.push({ file: "honors.csv", line: row.line, label: row.code, message: `A ${honor.kind.toLowerCase()} honor already uses this name or code, so it was left as it is. Staff can decide whether it should become a standard honor.` });
      unchanged += 1;
      continue;
    }
    if (honor) {
      if (!fill(honor, { catalogNumber: row.catalogNumber, category: row.category, ...wantedFacts })) unchanged += 1;
      continue;
    }
    creates.push({
      code: row.code,
      name: row.name,
      description: row.description ?? "",
      isActive: row.isActive ?? true,
      catalogNumber: row.catalogNumber ?? null,
      category: row.category ?? null,
      skillLevel: wantedFacts.skillLevel ?? null,
      yearIntroduced: wantedFacts.yearIntroduced ?? null,
      approvalAuthority: wantedFacts.approvalAuthority ?? null,
      answerKeyUrl: wantedFacts.answerKeyUrl ?? null,
    });
    matcher.addCode({ id: `new:${row.code}`, code: row.code, name: row.name, catalogNumber: null, category: null, skillLevel: null, yearIntroduced: null, approvalAuthority: null, answerKeyUrl: null });
  }

  // Facts for an honor that is in the facts file but not in the catalog file: fill the stored one, never create from facts alone.
  for (const row of facts) {
    if (!hasFact(row)) continue;
    const honor = matcher.find(row.code, row.name);
    if (!honor || honor.id.startsWith("new:") || (honor.kind && honor.kind !== "STANDARD")) continue;
    fill(honor, { ...factsOf(row) });
  }

  return { creates, fills: [...fills.values()], unchanged, problems };
}

export type RequirementSyncPlan = {
  /** Sets to create: one per honor and language. */
  adds: RequirementImportStep[];
  /** Honors and languages that already have a current set and so are left as they are. */
  kept: number;
  /** Rows for an honor that isn't stored. */
  unmatched: number;
  problems: SyncProblem[];
};

/**
 * Plans the requirement text part of the sync. Only an honor with no current
 * set in the language gets one; the staff import's validation (source page and
 * license, numbering) decides whether a group of rows is good enough to store.
 */
export function planRequirementSync(
  requirementsText: string | null,
  honors: readonly ExistingHonorForRequirements[],
  currentSets: ReadonlyArray<{ honorId: string; language: string }>,
): RequirementSyncPlan {
  const empty: RequirementSyncPlan = { adds: [], kept: 0, unmatched: 0, problems: [] };
  if (requirementsText === null) return empty;
  let rows: RequirementCsvRow[];
  try {
    rows = parseRequirementCsv(requirementsText);
  } catch (error) {
    return { ...empty, problems: [{ file: "honor-requirements.csv", line: 0, label: "honor-requirements.csv", message: error instanceof Error ? error.message : "The file could not be read." }] };
  }

  const matcher = honorMatcher(honors);
  const hasCurrent = new Set(currentSets.map((set) => `${set.honorId}\u0000${set.language}`));
  // A row whose code isn't stored but whose honor name is takes the stored honor's code, so name-matched honors still get their text.
  const resolved: RequirementCsvRow[] = [];
  const groups = new Map<string, { honor: ExistingHonorForRequirements | null; rows: RequirementCsvRow[] }>();
  for (const row of rows) {
    const honor = matcher.find(row.code, row.honorName);
    const key = `${honor?.id ?? `missing:${row.code}`}\u0000${row.language}`;
    const group = groups.get(key) ?? { honor, rows: [] };
    group.rows.push(honor ? { ...row, code: honor.code } : row);
    groups.set(key, group);
  }

  let kept = 0;
  let unmatched = 0;
  for (const { honor, rows: groupRows } of groups.values()) {
    if (!honor) { unmatched += 1; continue; }
    if (hasCurrent.has(`${honor.id}\u0000${groupRows[0]!.language}`)) { kept += 1; continue; }
    resolved.push(...groupRows);
  }

  const problems: SyncProblem[] = [];
  const adds: RequirementImportStep[] = [];
  // No current sets are passed in: every group left here has none, so the staff import's plan can only add or skip it as invalid.
  for (const step of planRequirementImport(resolved, honors, [])) {
    if (step.action === "ADD") adds.push(step);
    else problems.push({ file: "honor-requirements.csv", line: step.line, label: step.name, message: step.message });
  }
  return { adds, kept, unmatched, problems };
}


export type RegionalHonorCreate = { code: string; name: string; approvalAuthority: string | null; sourceUrl: string | null; kind: "STANDARD" | "REGIONAL"; catalogNumber: string | null };

/**
 * Plans the extra honors part of the sync: `regional-honors.csv` (Code, Name, Approval Authority, Wiki URL, Kind, Catalog Number), names
 * and facts only. Kind is REGIONAL (a union, conference or division honor the conference can't order) or STANDARD (a General
 * Conference or North American Division honor with no AdventSource patch in our catalog); blank means REGIONAL. Each was
 * found on the Pathfinder Wiki or the Pathfinder Strong honor list. Add-only like the rest: a regional honor is
 * created only when no honor has its code or its name, so a standard honor of the same name is never replaced, and an
 * honor already stored (whoever added it) is never changed. Rows missing a code or name are reported and skipped.
 */
export function planRegionalSync(text: string | null, existing: readonly Pick<SyncExistingHonor, "code" | "name">[]) {
  const creates: RegionalHonorCreate[] = [];
  const problems: SyncProblem[] = [];
  let unchanged = 0;
  if (text === null) return { creates, unchanged, problems };
  const matrix = parseCsvMatrix(cleanSyncFileText(text).replace(/^\uFEFF/, ""));
  const header = (matrix[0] ?? []).map((cell) => cell.trim().toLowerCase());
  const at = (name: string) => header.indexOf(name);
  const [codeAt, nameAt, authorityAt, urlAt, kindAt, numberAt] = [at("code"), at("name"), at("approval authority"), at("wiki url"), at("kind"), at("catalog number")];
  if (codeAt < 0 || nameAt < 0) {
    problems.push({ file: "regional-honors.csv", line: 1, label: "header", message: "The file needs Code and Name columns." });
    return { creates, unchanged, problems };
  }
  const codes = new Set(existing.map((honor) => normalizeHonorCode(honor.code)));
  const names = new Set(existing.map((honor) => normalizeHonorText(stripZeroWidth(honor.name))));
  matrix.slice(1).forEach((cells, index) => {
    if (cells.every((cell) => !cell.trim())) return;
    const code = normalizeHonorCode(cells[codeAt] ?? "");
    const name = stripZeroWidth(cells[nameAt] ?? "").trim();
    const authority = authorityAt >= 0 ? (cells[authorityAt] ?? "").trim() : "";
    if (/\[\[|\]\]|<|>/.test(authority) || /\[\[|\]\]|<|>/.test(name)) {
      problems.push({ file: "regional-honors.csv", line: index + 2, label: code || name, message: "A name or approval authority still has wiki markup in it." });
      return;
    }
    const kindText = kindAt >= 0 ? (cells[kindAt] ?? "").trim().toUpperCase() : "";
    if (kindText && kindText !== "REGIONAL" && kindText !== "STANDARD") {
      problems.push({ file: "regional-honors.csv", line: index + 2, label: code || name, message: "Kind must be REGIONAL or STANDARD." });
      return;
    }
    if (!code || !name) {
      problems.push({ file: "regional-honors.csv", line: index + 2, label: code || name || `line ${index + 2}`, message: "A regional honor needs a code and a name." });
      return;
    }
    const key = normalizeHonorText(name);
    if (codes.has(code) || names.has(key)) { unchanged += 1; return; }
    codes.add(code);
    names.add(key);
    creates.push({
      code,
      name,
      approvalAuthority: authorityAt >= 0 ? (cells[authorityAt] ?? "").trim() || null : null,
      sourceUrl: urlAt >= 0 ? (cells[urlAt] ?? "").trim() || null : null,
      kind: kindText === "STANDARD" ? "STANDARD" : "REGIONAL",
      catalogNumber: numberAt >= 0 && /^[A-Za-z0-9-]{1,40}$/.test((cells[numberAt] ?? "").trim()) ? (cells[numberAt] ?? "").trim() : null,
    });
  });
  return { creates, unchanged, problems };
}
