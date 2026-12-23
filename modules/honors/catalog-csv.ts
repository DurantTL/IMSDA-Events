import { isClassListEntry } from "@/modules/honors/class-list-entries";
import { type HonorCategory, normalizeHonorCode, normalizeHonorText, resolveHonorCategory, stripZeroWidth } from "@/modules/honors/domain";
import { parseCsvMatrix } from "@/modules/imports/csv-parser";
import { toCsv } from "@/modules/reporting/csv";
import { requirementSourceForUrl } from "@/modules/requirements/sources";

/**
 * Honor catalog CSV (#385). Honors are matched by code: a new code is added,
 * a known code is updated with what the file fills in. An honor that isn't in
 * the file is left alone; imports never delete or deactivate by omission.
 *
 * The catalog number and category columns (#531) are optional, for staff
 * setting them directly on this same import rather than through the club
 * supply catalog CSV import (`modules/club-supplies/catalog-csv.ts`), which
 * sets them by matching honors by name instead of by code.
 *
 * The four wiki fact columns (#2111) are optional too: Skill Level, Year
 * Introduced, Approval Authority and Answer Key URL. A blank cell leaves the
 * stored value as it is.
 */

export const HONOR_CSV_HEADERS = ["Code", "Name", "Description", "Active", "Catalog Number", "Category"] as const
/** The optional wiki fact columns (#2111), after the six above in the template. */
export const HONOR_FACT_COLUMNS = ["Skill Level", "Year Introduced", "Approval Authority", "Answer Key URL"] as const;
/** The columns the wiki facts file written by `scripts/fetch-honor-requirements.ts --facts-out` uses (#2111). */
export const HONOR_FACTS_CSV_HEADERS = ["Code", "Name", ...HONOR_FACT_COLUMNS] as const;
export const MAX_HONOR_CSV_ROWS = 2000;
export const MAX_HONOR_CSV_BYTES = 1_000_000;

export function honorCsvTemplate() {
  return toCsv([[...HONOR_CSV_HEADERS, ...HONOR_FACT_COLUMNS]]);
}

export type HonorCsvRow = {
  line: number;
  code: string;
  name: string;
  description?: string;
  isActive?: boolean;
  catalogNumber?: string;
  category?: HonorCategory;
  skillLevel?: number;
  yearIntroduced?: number;
  approvalAuthority?: string;
  answerKeyUrl?: string;
  problems: string[];
};

export class HonorCsvError extends Error {}

const clean = (value: string | undefined) => (value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();

export function parseHonorCsv(text: string): HonorCsvRow[] {
  if (text.length > MAX_HONOR_CSV_BYTES) throw new HonorCsvError("That file is too large. Import up to 2,000 honors at a time.");
  const matrix = parseCsvMatrix(text.replace(/^﻿/, ""));
  if (matrix.length === 0) throw new HonorCsvError("That file is empty. Download the template and fill it in.");
  const headers = matrix[0].map((header) => header.toLowerCase().replace(/[^a-z]/g, ""));
  const column = (...names: string[]) => headers.findIndex((header) => names.includes(header));
  const code = column("code", "honorcode", "number");
  const name = column("name", "honor", "honorname");
  const description = column("description");
  const active = column("active", "isactive");
  const catalogNumber = column("catalognumber", "adventsourcecatalognumber", "adventsourcenumber");
  const category = column("category", "honorcategory");
  const skillLevel = column("skilllevel", "level");
  const yearIntroduced = column("yearintroduced", "year");
  const approvalAuthority = column("approvalauthority", "authority");
  const answerKeyUrl = column("answerkeyurl", "answerkey");
  if (code < 0 || name < 0) throw new HonorCsvError("The first row needs the column names from the template, including Code and Name.");
  const body = matrix.slice(1);
  if (body.length > MAX_HONOR_CSV_ROWS) throw new HonorCsvError("Import up to 2,000 honors at a time.");

  return body.map((cells, index) => {
    const row: HonorCsvRow = {
      line: index + 2,
      code: normalizeHonorCode(clean(cells[code])).slice(0, 40),
      name: clean(cells[name]).slice(0, 120),
      problems: [],
    };
    if (description >= 0 && clean(cells[description])) row.description = (cells[description] ?? "").trim().slice(0, 2000);
    if (active >= 0 && clean(cells[active])) {
      const value = clean(cells[active]).toLowerCase();
      if (["yes", "y", "true", "1", "active"].includes(value)) row.isActive = true;
      else if (["no", "n", "false", "0", "inactive"].includes(value)) row.isActive = false;
      else row.problems.push(`Active "${clean(cells[active])}" should be Yes or No.`);
    }
    if (catalogNumber >= 0 && clean(cells[catalogNumber])) {
      const number = clean(cells[catalogNumber]);
      if (/^[A-Za-z0-9-]{1,40}$/.test(number)) row.catalogNumber = number;
      else row.problems.push(`Catalog number "${number}" should be up to 40 letters, digits, or dashes.`);
    }
    if (category >= 0 && clean(cells[category])) {
      const resolved = resolveHonorCategory(clean(cells[category]));
      if (resolved) row.category = resolved;
      else row.problems.push(`Category "${clean(cells[category])}" isn't one of the honor catalog's categories.`);
    }
    if (skillLevel >= 0 && clean(cells[skillLevel])) {
      const level = clean(cells[skillLevel]);
      if (/^[1-3]$/.test(level)) row.skillLevel = Number(level);
      else row.problems.push(`Skill level "${level}" should be 1, 2, or 3.`);
    }
    if (yearIntroduced >= 0 && clean(cells[yearIntroduced])) {
      const year = clean(cells[yearIntroduced]);
      if (/^\d{4}$/.test(year) && Number(year) >= 1900 && Number(year) <= new Date().getFullYear()) row.yearIntroduced = Number(year);
      else row.problems.push(`Year introduced "${year}" should be a four-digit year from 1900 to this year.`);
    }
    if (approvalAuthority >= 0 && clean(cells[approvalAuthority])) {
      const authority = clean(cells[approvalAuthority]);
      if (authority.length <= 120) row.approvalAuthority = authority;
      else row.problems.push("Approval authority should be 120 characters or fewer.");
    }
    if (answerKeyUrl >= 0 && clean(cells[answerKeyUrl])) {
      const address = clean(cells[answerKeyUrl]);
      if (address.length <= 500 && requirementSourceForUrl(address)) row.answerKeyUrl = address;
      else row.problems.push(`Answer key URL "${address.slice(0, 80)}" should be an https page address on the Pathfinder Wiki.`);
    }
    if (!row.code) row.problems.push("Every honor needs a code.");
    if (!row.name) row.problems.push("Every honor needs a name.");
    return row;
  });
}

export type HonorImportStep = {
  line: number;
  name: string;
  action: "ADD" | "UPDATE" | "SKIP";
  honorId: string | null;
  message: string;
  row: HonorCsvRow;
};

type ExistingHonor = {
  id: string;
  code: string;
  name: string;
  description: string;
  isActive: boolean;
  catalogNumber: string | null;
  category: string | null;
  skillLevel?: number | null;
  yearIntroduced?: number | null;
  approvalAuthority?: string | null;
  answerKeyUrl?: string | null;
};

export function planHonorImport(rows: readonly HonorCsvRow[], existing: readonly ExistingHonor[]) {
  const byCode = new Map(existing.map((honor) => [honor.code, honor]));
  const seen = new Set<string>();
  // A new code for a name the catalog already has would list the same honor twice.
  const nameKey = (name: string) => normalizeHonorText(stripZeroWidth(name));
  // A class-list entry doesn't hold a name: the real honor must be able to come in so the entry can be combined into it.
  const names = new Map(existing.filter((honor) => !isClassListEntry(honor)).map((honor) => [nameKey(honor.name), honor.code]));
  return rows.map((row): HonorImportStep => {
    const name = row.code ? `${row.name} (${row.code})` : row.name;
    const skip = (message: string, honorId: string | null = null): HonorImportStep => ({ line: row.line, name, action: "SKIP", honorId, message, row });
    if (row.problems.length > 0) return skip(row.problems.join(" "));
    if (seen.has(row.code)) return skip("This code is already earlier in the file.");
    seen.add(row.code);
    const honor = byCode.get(row.code);
    if (!honor) {
      if (isClassListEntry({ code: row.code, description: row.description ?? "" })) return skip("This looks like a class, not an honor. Add classes on the event's Classes page.");
      const sameName = names.get(nameKey(row.name));
      if (sameName) return skip(`An honor with this name is already in the catalog as ${sameName}. Use that code to update it.`);
      names.set(nameKey(row.name), row.code);
      return { line: row.line, name, action: "ADD", honorId: null, message: "Will be added.", row };
    }
    const changed = honor.name !== row.name
      || (row.description !== undefined && row.description !== honor.description)
      || (row.isActive !== undefined && row.isActive !== honor.isActive)
      || (row.catalogNumber !== undefined && row.catalogNumber !== honor.catalogNumber)
      || (row.category !== undefined && row.category !== honor.category)
      || (row.skillLevel !== undefined && row.skillLevel !== (honor.skillLevel ?? null))
      || (row.yearIntroduced !== undefined && row.yearIntroduced !== (honor.yearIntroduced ?? null))
      || (row.approvalAuthority !== undefined && row.approvalAuthority !== (honor.approvalAuthority ?? null))
      || (row.answerKeyUrl !== undefined && row.answerKeyUrl !== (honor.answerKeyUrl ?? null));
    if (!changed) return skip("Already in the catalog; nothing to change.", honor.id);
    return { line: row.line, name, action: "UPDATE", honorId: honor.id, message: "Will update the name, description, active setting, catalog number, category, or wiki facts.", row };
  });
}
