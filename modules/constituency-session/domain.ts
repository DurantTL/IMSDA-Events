import { createHash } from "node:crypto";
import { z } from "zod";
import { isLooseEmail } from "@/lib/field-validation";
import { formatPersonName } from "@/lib/person-name";
import { makeSearchMatcher } from "@/lib/search-match";
import { parseSortParams, sortRows, type SortState } from "@/lib/list-sort";
import { splitName } from "@/modules/club-imports/domain";
import { parseCsvMatrix } from "@/modules/imports/csv-parser";
import { normalizeOrganizationName } from "@/modules/organizations/domain";

/**
 * The constituency session delegate list (#2047, slice 1): pure rules for the delegate types, the CSV import with its
 * preview, matching on a re-import, and the list's search, filters, sort and counts. No database here. Delegate data is
 * personal: nothing in this file writes a name anywhere but the rows the caller asked for.
 */

export const CONSTITUENCY_MODULE_KEY = "constituency-session" as const;

export const DELEGATE_TYPES = ["REGULAR", "AT_LARGE", "ALTERNATE", "OBSERVER"] as const;
export type DelegateType = (typeof DELEGATE_TYPES)[number];

export const delegateTypeLabels: Record<DelegateType, string> = {
  REGULAR: "Regular delegate",
  AT_LARGE: "Delegate at large",
  ALTERNATE: "Alternate",
  OBSERVER: "Observer",
};

const TYPE_ALIASES: Record<string, DelegateType> = {
  regular: "REGULAR",
  regular_delegate: "REGULAR",
  church_delegate: "REGULAR",
  delegate: "REGULAR",
  at_large: "AT_LARGE",
  delegate_at_large: "AT_LARGE",
  delegates_at_large: "AT_LARGE",
  alternate: "ALTERNATE",
  alternate_delegate: "ALTERNATE",
  observer: "OBSERVER",
  guest: "OBSERVER",
};

/** "At-large", "Delegate at large" and "AT_LARGE" all read as the at-large type; anything else is not a type. */
export function parseDelegateType(value: string): DelegateType | null {
  const key = value.normalize("NFKC").trim().toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_+|_+$/g, "");
  return TYPE_ALIASES[key] ?? null;
}

// ---------------------------------------------------------------------------------------------
// Limits and small text helpers
// ---------------------------------------------------------------------------------------------

/** A conference sends under a thousand delegates; the cap leaves room and keeps one request small. */
export const MAX_IMPORT_ROWS = 1_500;
export const MAX_IMPORT_CHARACTERS = 600_000;
export const NAME_MAX = 80;
export const CHURCH_MAX = 160;
export const AREA_MAX = 80;
export const EMAIL_MAX = 254;

const text = (value: unknown, max: number) => (typeof value === "string" ? value.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, max) : "");

/** A cell a spreadsheet would run as a formula. Names, churches and areas never need to start this way. */
const startsLikeFormula = (value: string) => /^[=+@\t\r]/.test(value);

/** The quote `toCsv` puts before a cell starting with = + - @ (or a tab or return), so an exported list imports back unchanged. */
const EXPORT_GUARD = /^'(?=[=+\-@\t\r])/;

export const normalizeKey = normalizeOrganizationName;

export const nameKey = (firstName: string, lastName: string) => normalizeKey(formatPersonName({ firstName, lastName }));

export function normalizeDelegateEmail(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// One delegate, as stored
// ---------------------------------------------------------------------------------------------

export type DelegateFields = {
  firstName: string;
  lastName: string;
  churchName: string;
  area: string;
  delegateType: DelegateType;
  email: string | null;
};

export type DelegateRecord = DelegateFields & {
  id: string;
  alternateForId: string | null;
  /** The delegate an alternate stands in for, by name, for the list. */
  alternateForName: string | null;
  /** True when the church name matched a church organization in the directory. */
  churchLinked: boolean;
};

const optionalText = (max: number) => z.string().max(max).optional().default("").transform((value) => text(value, max));

/** The fields staff type for one delegate, by hand. Checked again by the route and the repository. */
export const delegateFormSchema = z.object({
  firstName: z.string().transform((value) => text(value, NAME_MAX)).pipe(z.string().min(1, "Enter a first name.")),
  lastName: z.string().transform((value) => text(value, NAME_MAX)).pipe(z.string().min(1, "Enter a last name.")),
  churchName: z.string().transform((value) => text(value, CHURCH_MAX)).pipe(z.string().min(1, "Enter the church.")),
  area: optionalText(AREA_MAX),
  delegateType: z.enum(DELEGATE_TYPES, { error: "Choose a delegate type." }),
  email: z.string().max(EMAIL_MAX).optional().default("").transform(normalizeDelegateEmail).refine((value) => value === "" || isLooseEmail(value, EMAIL_MAX), "Enter a valid email address, or leave it blank."),
  alternateForId: z.string().max(60).nullable().optional().default(null),
}).strict().superRefine((value, ctx) => {
  for (const [field, content] of [["firstName", value.firstName], ["lastName", value.lastName], ["churchName", value.churchName], ["area", value.area]] as const) {
    if (startsLikeFormula(content)) ctx.addIssue({ code: "custom", path: [field], message: "Start this with a letter or number." });
  }
  if (value.alternateForId && value.delegateType !== "ALTERNATE") {
    ctx.addIssue({ code: "custom", path: ["alternateForId"], message: "Only an alternate can stand in for another delegate." });
  }
});

export type DelegateForm = z.infer<typeof delegateFormSchema>;

// ---------------------------------------------------------------------------------------------
// The CSV import
// ---------------------------------------------------------------------------------------------

export class DelegateCsvError extends Error {
  constructor(public readonly code: "INVALID_CSV" | "MISSING_COLUMNS" | "TOO_MANY_ROWS" | "EMPTY", message: string) {
    super(message);
    this.name = "DelegateCsvError";
  }
}

type Column = "name" | "firstName" | "lastName" | "church" | "area" | "type" | "email" | "alternateFor";

const HEADER_ALIASES: Record<string, Column> = {
  name: "name",
  full_name: "name",
  delegate: "name",
  delegate_name: "name",
  first_name: "firstName",
  firstname: "firstName",
  first: "firstName",
  given_name: "firstName",
  last_name: "lastName",
  lastname: "lastName",
  last: "lastName",
  surname: "lastName",
  family_name: "lastName",
  church: "church",
  church_name: "church",
  organization: "church",
  org: "church",
  church_org: "church",
  area: "area",
  district: "area",
  region: "area",
  type: "type",
  delegate_type: "type",
  category: "type",
  email: "email",
  e_mail: "email",
  email_address: "email",
  alternate_for: "alternateFor",
  alternate_of: "alternateFor",
  replaces: "alternateFor",
};

function headerKey(value: string) {
  return value.replace(/^﻿/, "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/** "Jane Q Example" or "Example, Jane Q". A trailing suffix after a comma ("Faux, Jr.") is not a first name. */
export function splitDelegateName(full: string): { firstName: string; lastName: string } {
  const cleaned = text(full, 200);
  const comma = cleaned.indexOf(",");
  if (comma > 0) {
    const after = cleaned.slice(comma + 1).trim();
    if (after && !/^(jr|sr|ii|iii|iv)\.?$/i.test(after)) {
      return { firstName: after.slice(0, NAME_MAX), lastName: cleaned.slice(0, comma).trim().slice(0, NAME_MAX) };
    }
  }
  return splitName(cleaned);
}

export type ParsedDelegateRow = {
  /** The row's line in the file, counting the header as line 1. */
  line: number;
  fields: DelegateFields | null;
  /** The text of the "alternate for" cell, if the file had one. */
  alternateFor: string;
  /** Which columns the file gave a value for: a blank cell never erases what is stored. */
  given: { area: boolean; email: boolean };
  problems: string[];
};

/**
 * Reads the CSV once. Needs a name (one `name` column, or first and last name columns), a church and a type column; area,
 * email and "alternate for" are optional. Throws `DelegateCsvError` for a file that cannot be read at all; otherwise every row
 * comes back with the plain-words problems it has on its own, if any.
 */
export function parseDelegateCsv(csv: string): ParsedDelegateRow[] {
  if (csv.length > MAX_IMPORT_CHARACTERS) throw new DelegateCsvError("INVALID_CSV", "That file is too large. Split it into smaller files.");
  let matrix: string[][];
  try {
    matrix = parseCsvMatrix(csv.replace(/^﻿/, ""));
  } catch (error) {
    throw new DelegateCsvError("INVALID_CSV", error instanceof Error ? error.message : "The file could not be read as a CSV.");
  }
  const columns = new Map<Column, number>();
  matrix[0].forEach((header, index) => {
    const key = HEADER_ALIASES[headerKey(header)];
    if (key && !columns.has(key)) columns.set(key, index);
  });
  const hasName = columns.has("name") || (columns.has("firstName") && columns.has("lastName"));
  const missing = [
    ...(hasName ? [] : ["name (or first name and last name)"]),
    ...(columns.has("church") ? [] : ["church"]),
    ...(columns.has("type") ? [] : ["type"]),
  ];
  if (missing.length > 0) throw new DelegateCsvError("MISSING_COLUMNS", `The first row needs these columns: ${missing.join(", ")}.`);
  const dataRows = matrix.slice(1);
  if (dataRows.length === 0) throw new DelegateCsvError("EMPTY", "The file has a header row but no delegates in it.");
  if (dataRows.length > MAX_IMPORT_ROWS) throw new DelegateCsvError("TOO_MANY_ROWS", `This file has more than ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Split it into smaller files.`);

  return dataRows.map((values, index): ParsedDelegateRow => {
    const cell = (column: Column) => {
      const position = columns.get(column);
      // The export puts a single quote in front of a cell a spreadsheet could run (a leading "-" included); a re-import takes it back off.
      return position === undefined ? "" : (values[position] ?? "").replace(EXPORT_GUARD, "");
    };
    const problems: string[] = [];
    let firstName: string;
    let lastName: string;
    if (columns.has("firstName") && columns.has("lastName")) {
      firstName = text(cell("firstName"), NAME_MAX);
      lastName = text(cell("lastName"), NAME_MAX);
    } else {
      ({ firstName, lastName } = splitDelegateName(cell("name")));
    }
    const churchName = text(cell("church"), CHURCH_MAX);
    const area = text(cell("area"), AREA_MAX);
    const typeText = cell("type").trim();
    const delegateType = typeText ? parseDelegateType(typeText) : null;
    const rawEmail = normalizeDelegateEmail(cell("email"));
    const alternateFor = text(cell("alternateFor"), 160);

    if (!firstName || !lastName) problems.push("Needs a first and last name.");
    if (!churchName) problems.push("Needs a church.");
    if (!typeText) problems.push("Needs a delegate type.");
    else if (!delegateType) problems.push("The delegate type is not one of regular, at large, alternate or observer.");
    if (rawEmail && !isLooseEmail(rawEmail, EMAIL_MAX)) problems.push("The email address is not valid.");
    if ([firstName, lastName, churchName, area, alternateFor].some(startsLikeFormula)) problems.push("A cell starts with a symbol a spreadsheet could run as a formula. Start it with a letter or number.");

    const given = { area: area !== "", email: rawEmail !== "" };
    const fields: DelegateFields | null = problems.length === 0 && delegateType
      ? { firstName, lastName, churchName, area, delegateType, email: rawEmail || null }
      : null;
    return { line: index + 2, fields, alternateFor, given, problems };
  });
}

// ---------------------------------------------------------------------------------------------
// Matching and the preview
// ---------------------------------------------------------------------------------------------

export type ExistingDelegate = DelegateFields & { id: string; alternateForId: string | null };

export type ImportStatus = "NEW" | "UPDATED" | "UNCHANGED" | "PROBLEM";
export const IMPORT_STATUSES: readonly ImportStatus[] = ["NEW", "UPDATED", "UNCHANGED", "PROBLEM"];

/** Who an alternate stands in for: a delegate already stored, or one created from an earlier line of the same file. */
export type AlternateRef = { kind: "existing"; id: string } | { kind: "file"; line: number } | null;

export type PlannedRow = {
  line: number;
  status: ImportStatus;
  /** What the delegate will look like after the import (the stored row with the file's values on top). Null for a problem row. */
  fields: DelegateFields | null;
  existingId: string | null;
  /** Plain-words reasons: what is wrong with a problem row, or what changes on an updated one, or a note on any row. */
  reasons: string[];
  alternateFor: AlternateRef;
  /** Set when the stored alternate link should be left alone. */
  keepAlternateFor: boolean;
};

export type ImportPlan = {
  rows: PlannedRow[];
  counts: Record<ImportStatus, number>;
  /** What confirming would write: confirm refuses when it no longer matches the preview. */
  digest: string;
};

const FIELD_LABELS: Record<keyof DelegateFields, string> = {
  firstName: "first name",
  lastName: "last name",
  churchName: "church",
  area: "area",
  delegateType: "type",
  email: "email",
};

/**
 * Says, row by row, what confirming would do. Matching: on email when the row has one; otherwise on the normalized name and
 * church. A row with an email that no stored row holds can still take over a stored row with no email and the same name and
 * church. A blank area or email in the file leaves the stored value alone. Two rows of the file for one person are a problem for
 * the second, and so is a name and church that two stored delegates share (add an email to tell them apart).
 */
export function planDelegateImport(parsed: readonly ParsedDelegateRow[], existing: readonly ExistingDelegate[]): ImportPlan {
  const byEmail = new Map<string, ExistingDelegate>();
  const byName = new Map<string, ExistingDelegate[]>();
  const personKey = (fields: Pick<DelegateFields, "firstName" | "lastName" | "churchName">) => `${nameKey(fields.firstName, fields.lastName)}|${normalizeKey(fields.churchName)}`;
  for (const row of existing) {
    if (row.email) byEmail.set(row.email, row);
    const key = personKey(row);
    byName.set(key, [...(byName.get(key) ?? []), row]);
  }

  const seenEmails = new Map<string, number>();
  const seenNames = new Map<string, Array<{ line: number; email: string | null }>>();
  const takenExisting = new Set<string>();
  const planned: PlannedRow[] = [];
  const matched = new Map<number, { storedAlternateForId: string | null; changed: string[]; notes: string[] }>();

  // First pass: which rows are problems, and which stored row each other row is. The alternate-for links are settled afterwards,
  // against the list as it will be once the file applies.
  type Candidate = { row: ParsedDelegateRow; fields: DelegateFields; merged: DelegateFields; match: ExistingDelegate | undefined; notes: string[]; planned: PlannedRow | null };
  const candidates: Candidate[] = [];
  const problem = (line: number, reasons: string[]): PlannedRow => ({ line, status: "PROBLEM", fields: null, existingId: null, reasons, alternateFor: null, keepAlternateFor: false });
  for (const row of parsed) {
    if (!row.fields) {
      candidates.push({ row, fields: null as never, merged: null as never, match: undefined, notes: [], planned: problem(row.line, row.problems) });
      continue;
    }
    const fields = row.fields;
    const key = personKey(fields);
    const skip = (reason: string) => candidates.push({ row, fields, merged: fields, match: undefined, notes: [], planned: problem(row.line, [reason]) });

    // The same person twice in one file.
    const emailLine = fields.email ? seenEmails.get(fields.email) : undefined;
    const sameName = seenNames.get(key) ?? [];
    const nameClash = sameName.find((earlier) => !fields.email || !earlier.email);
    const duplicateLine = emailLine ?? nameClash?.line;
    if (duplicateLine !== undefined) {
      skip(`The same person as line ${duplicateLine} of this file. Remove one of the two rows.`);
      continue;
    }
    if (fields.email) seenEmails.set(fields.email, row.line);
    seenNames.set(key, [...sameName, { line: row.line, email: fields.email }]);

    // Find the stored row this one is.
    let match: ExistingDelegate | undefined;
    let ambiguous = false;
    const notes: string[] = [];
    if (fields.email) {
      match = byEmail.get(fields.email);
      if (!match) {
        const emailless = (byName.get(key) ?? []).filter((candidate) => !candidate.email);
        if (emailless.length === 1) match = emailless[0];
        else if (emailless.length > 1) notes.push("Two delegates with this name and church are already on the list without an email, so this row is added as another person.");
      }
    } else {
      const same = byName.get(key) ?? [];
      if (same.length === 1) match = same[0];
      else if (same.length > 1) ambiguous = true;
    }
    if (ambiguous) {
      skip("Two delegates already share this name and church, and this row has no email to tell them apart.");
      continue;
    }
    if (match && takenExisting.has(match.id)) {
      skip("An earlier row of this file already updates this delegate.");
      continue;
    }
    if (match) takenExisting.add(match.id);
    const merged: DelegateFields = match
      ? { ...fields, area: row.given.area ? fields.area : match.area, email: row.given.email ? fields.email : match.email }
      : fields;
    candidates.push({ row, fields, merged, match, notes, planned: null });
  }

  // The regular delegates an alternate can stand in for, as they will be after the import: a stored delegate a file row matched
  // is what that row makes them (so a regular the file turns into an at-large delegate drops out), and a stored one the file
  // does not touch stays as stored. A person named twice in the file counts once, at the first line (the later one is a problem).
  const regulars: Array<{ church: string; names: string[]; ref: AlternateRef }> = [];
  const regularEntry = (fields: DelegateFields, ref: AlternateRef) => ({ church: normalizeKey(fields.churchName), names: [nameKey(fields.firstName, fields.lastName), normalizeKey(formatPersonName(fields, "sorted"))], ref });
  for (const row of existing) if (row.delegateType === "REGULAR" && !takenExisting.has(row.id)) regulars.push(regularEntry(row, { kind: "existing", id: row.id }));
  for (const candidate of candidates) {
    if (candidate.planned || candidate.merged.delegateType !== "REGULAR") continue;
    regulars.push(regularEntry(candidate.merged, candidate.match ? { kind: "existing", id: candidate.match.id } : { kind: "file", line: candidate.row.line }));
  }

  for (const candidate of candidates) {
    if (candidate.planned) {
      planned.push(candidate.planned);
      continue;
    }
    const { row, merged, match } = candidate;
    const reasons = [...candidate.notes];

    // "Alternate for": a regular delegate of the same church, stored or from this file.
    let alternateFor: AlternateRef = null;
    let keepAlternateFor = false;
    if (row.alternateFor) {
      if (merged.delegateType !== "ALTERNATE") {
        reasons.push("The alternate-for cell was ignored: only an alternate stands in for someone.");
      } else {
        const target = normalizeKey(row.alternateFor);
        const church = normalizeKey(merged.churchName);
        const found = regulars.filter((entry) => entry.church === church && entry.names.includes(target));
        // A saved alternate keeps its current link when the cell cannot be used; a new one has none.
        const outcome = match?.alternateForId ? "the current link was kept" : "it was left blank";
        if (found.length === 1) alternateFor = found[0].ref;
        else if (found.length > 1) reasons.push(`The alternate-for name matches more than one regular delegate of this church, so ${outcome}.`);
        else reasons.push(`The alternate-for name is not a regular delegate of this church, so ${outcome}.`);
      }
    } else if (match) {
      keepAlternateFor = true;
    }

    if (!match) {
      planned.push({ line: row.line, status: "NEW", fields: merged, existingId: null, reasons, alternateFor, keepAlternateFor: false });
      continue;
    }
    const changed = (Object.keys(FIELD_LABELS) as Array<keyof DelegateFields>).filter((field) => (match[field] ?? null) !== (merged[field] ?? null)).map((field) => FIELD_LABELS[field]);
    matched.set(row.line, { storedAlternateForId: match.alternateForId, changed, notes: reasons });
    planned.push({ line: row.line, status: "UNCHANGED", fields: merged, existingId: match.id, reasons: [], alternateFor, keepAlternateFor });
  }

  // A file row that stands in for another file row is the same stored delegate when that row matched one, so the link is
  // compared with what is stored (a second import of the same file changes nothing) before a row is called updated.
  const lineRows = new Map(planned.map((row) => [row.line, row]));
  for (const row of planned) {
    const info = matched.get(row.line);
    if (!info) continue;
    if (row.alternateFor?.kind === "file") {
      const target = lineRows.get(row.alternateFor.line);
      row.alternateFor = target?.existingId ? { kind: "existing", id: target.existingId } : row.alternateFor;
    }
    const alternateChanged = row.alternateFor !== null && !(row.alternateFor.kind === "existing" && row.alternateFor.id === info.storedAlternateForId);
    const changes = [...info.changed, ...(alternateChanged ? ["alternate for"] : [])];
    if (changes.length > 0) row.status = "UPDATED";
    row.reasons = [...(changes.length > 0 ? [`Changes: ${changes.join(", ")}.`] : []), ...info.notes];
  }

  const counts = Object.fromEntries(IMPORT_STATUSES.map((status) => [status, 0])) as Record<ImportStatus, number>;
  for (const row of planned) counts[row.status] += 1;
  return { rows: planned, counts, digest: importDigest(planned) };
}

/** A fingerprint of what confirming would write. It is never shown or logged, only compared. */
export function importDigest(rows: readonly PlannedRow[]): string {
  const writes = rows
    .filter((row) => row.status === "NEW" || row.status === "UPDATED")
    .map((row) => [row.status, row.existingId, row.fields, row.alternateFor, row.keepAlternateFor]);
  return createHash("sha256").update(JSON.stringify(writes)).digest("hex").slice(0, 32);
}

/** The preview as the screen needs it: counts and per-row words. Rows that change nothing are left out of the list. */
export type PreviewRow = {
  line: number;
  status: ImportStatus;
  name: string;
  church: string;
  type: string;
  reasons: string[];
};

export function previewRows(plan: ImportPlan, parsed: readonly ParsedDelegateRow[]): PreviewRow[] {
  const byLine = new Map(parsed.map((row) => [row.line, row]));
  return plan.rows.map((row) => {
    const source = row.fields ?? byLine.get(row.line)?.fields ?? null;
    return {
      line: row.line,
      status: row.status,
      name: source ? formatPersonName(source) : "",
      church: source?.churchName ?? "",
      type: source ? delegateTypeLabels[source.delegateType] : "",
      reasons: row.reasons,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// The list: search, filters, sort and counts
// ---------------------------------------------------------------------------------------------

export const DELEGATE_SORTS = ["name", "church", "area", "type"] as const;
export type DelegateSort = (typeof DELEGATE_SORTS)[number];
export const DEFAULT_DELEGATE_SORT: SortState<DelegateSort> = { key: "name", dir: "asc" };

export type DelegateFilters = { q: string; church: string; area: string; type: DelegateType | "" };

type Params = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");

export function parseDelegateFilters(params: Params): DelegateFilters {
  const type = one(params.type);
  return {
    q: text(one(params.q), 120),
    church: text(one(params.church), CHURCH_MAX),
    area: text(one(params.area), AREA_MAX),
    type: (DELEGATE_TYPES as readonly string[]).includes(type) ? (type as DelegateType) : "",
  };
}

export function parseDelegateSort(params: Params): SortState<DelegateSort> {
  return parseSortParams({ sort: params.sort, dir: params.dir }, DELEGATE_SORTS, DEFAULT_DELEGATE_SORT);
}

export function hasDelegateFilters(filters: DelegateFilters): boolean {
  return Boolean(filters.q || filters.church || filters.area || filters.type);
}

/** The filters and order as a query string (page left out), for links and the export. */
export function delegateQueryString(filters: DelegateFilters, sort: SortState<DelegateSort>, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  if (sort.key !== DEFAULT_DELEGATE_SORT.key || sort.dir !== DEFAULT_DELEGATE_SORT.dir) {
    params.set("sort", sort.key ?? DEFAULT_DELEGATE_SORT.key!);
    params.set("dir", sort.dir);
  }
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** Search matches the name only; church, area and type are their own filters. */
export function filterDelegates<T extends DelegateFields>(rows: readonly T[], filters: DelegateFilters): T[] {
  const matches = makeSearchMatcher(filters.q);
  const church = filters.church ? normalizeKey(filters.church) : "";
  const area = filters.area ? normalizeKey(filters.area) : "";
  return rows.filter((row) =>
    matches([row.firstName, row.lastName, formatPersonName(row), formatPersonName(row, "sorted")])
    && (!church || normalizeKey(row.churchName) === church)
    && (!area || normalizeKey(row.area) === area)
    && (!filters.type || row.delegateType === filters.type));
}

export function sortDelegates<T extends DelegateFields>(rows: readonly T[], sort: SortState<DelegateSort> = DEFAULT_DELEGATE_SORT): T[] {
  // Last name, then first name, then church settle ties so the order never shuffles between loads.
  const settled = [...rows].sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.churchName.localeCompare(b.churchName));
  return sortRows(settled, sort.key ?? DEFAULT_DELEGATE_SORT.key, sort.dir, {
    name: (row) => formatPersonName(row, "sorted"),
    church: (row) => row.churchName,
    area: (row) => row.area,
    type: (row) => DELEGATE_TYPES.indexOf(row.delegateType),
  });
}

/** Regular and at-large delegates are counted apart on purpose: only regular delegates count toward a quorum (a later slice). */
export function delegateCounts(rows: readonly Pick<DelegateFields, "delegateType">[]): Record<DelegateType, number> & { total: number } {
  const counts = { REGULAR: 0, AT_LARGE: 0, ALTERNATE: 0, OBSERVER: 0, total: rows.length };
  for (const row of rows) counts[row.delegateType] += 1;
  return counts;
}

/** The distinct, sorted church names and areas in the list, for the filter choices. */
export function filterChoices(rows: readonly Pick<DelegateFields, "churchName" | "area">[]): { churches: string[]; areas: string[] } {
  const distinct = (values: string[]) => {
    const seen = new Map<string, string>();
    for (const value of values) if (value && !seen.has(normalizeKey(value))) seen.set(normalizeKey(value), value);
    return [...seen.values()].sort((a, b) => a.localeCompare(b, "en-US", { numeric: true }));
  };
  return { churches: distinct(rows.map((row) => row.churchName)), areas: distinct(rows.map((row) => row.area)) };
}

/** The export's columns: the same ones the import reads, so a downloaded list can be edited and imported again. */
export const DELEGATE_CSV_HEADER = ["Last name", "First name", "Church", "Area", "Type", "Email", "Alternate for"] as const;

export function delegateCsvRows(rows: readonly DelegateRecord[]): Array<Array<string | number>> {
  return [
    [...DELEGATE_CSV_HEADER],
    ...rows.map((row) => [row.lastName, row.firstName, row.churchName, row.area, delegateTypeLabels[row.delegateType], row.email ?? "", row.alternateForName ?? ""]),
  ];
}
