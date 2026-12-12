import { z } from "zod";
import { isEmail } from "@/lib/field-validation";
import { parseCsvMatrix } from "@/modules/imports/csv-parser";

/**
 * Saved people lists for the form creator (#2185). Pure rules, shared by the routes and the builder panel: the shapes a
 * request may take and the paste / CSV reader. A list is personal data, so nothing here echoes an address back in a message.
 */

/** The most people on one list, so a paste can never grow a list without bound. */
export const ROSTER_MAX_ENTRIES = 2000;
export const ROSTER_MAX_LISTS_PER_SCOPE = 50;
export const ROSTER_NAME_MAX = 120;
/** The most text one paste or CSV may carry. */
export const ROSTER_TEXT_MAX = 200_000;
export const ROSTER_PICK_MAX = 100;
const PERSON_NAME_MAX = 120;

export const rosterNameSchema = z.string().trim().min(2, "Give the list a name of at least 2 characters.").max(ROSTER_NAME_MAX);

export const createRosterSchema = z.object({ name: rosterNameSchema }).strict();

const personNameSchema = z.string().trim().max(PERSON_NAME_MAX).default("");

/** One request adds people in exactly one way: pasted text or a CSV, one typed person, or people picked from the directory. */
export const addRosterEntriesSchema = z.union([
  z.object({ text: z.string().max(ROSTER_TEXT_MAX) }).strict(),
  z.object({ email: z.string().trim().max(254), name: personNameSchema }).strict(),
  z.object({ people: z.array(z.object({ kind: z.enum(["staff", "account"]), id: z.string().trim().min(1).max(100) }).strict()).min(1).max(ROSTER_PICK_MAX) }).strict(),
]);

export const peopleSearchSchema = z.object({ q: z.string().trim().max(120).default("") });

export type RosterPerson = { email: string; name: string };
export type RosterTextResult = {
  people: RosterPerson[];
  /** One line number and a reason each. Never the text of the line, so an address is not repeated back. */
  skipped: Array<{ line: number; reason: string }>;
  /** Addresses that appeared more than once in the text (kept once). */
  duplicateCount: number;
};

const NO_ADDRESS = "No email address found.";
const BAD_ADDRESS = "That is not a valid email address.";

function cleanName(value: string) {
  return value.replace(/\s+/g, " ").trim().slice(0, PERSON_NAME_MAX);
}

/** "Name <a@b.test>" in one cell: the address inside the brackets and the text before it as the name. */
function splitAngle(cell: string): { email: string; name: string } | null {
  const match = /^(.*?)<\s*([^<>\s]+)\s*>\s*$/.exec(cell.trim());
  return match ? { email: match[2]!, name: cleanName(match[1]!.replace(/^["']|["']$/g, "")) } : null;
}

/**
 * Reads pasted lines or a CSV. Accepts a bare address, "Name <address>", "address, name", "name, address", or a CSV whose first row
 * has an email column (and a name, or first and last name, column). Commas, semicolons and tabs separate cells, so a column copied
 * from a spreadsheet works. Addresses are lower-cased and de-duplicated; a line that has no valid address is skipped with its number.
 */
export function parseRosterText(text: string): RosterTextResult {
  const result: RosterTextResult = { people: [], skipped: [], duplicateCount: 0 };
  const trimmed = text.replace(/^﻿/, "");
  if (trimmed.trim() === "") return result;
  const source = trimmed.replace(/\r\n?/g, "\n").replace(/[;\t]/g, ",");
  // A line-by-line read keeps the line numbers true; quoted cells on one line are still understood.
  const lines = source.split("\n");
  type Columns = { email: number; name: number; first: number; last: number };
  let columns: Columns | null = null;
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    if (line.trim() === "") continue;
    let cells: string[];
    try {
      cells = parseCsvMatrix(line)[0] ?? [];
    } catch {
      result.skipped.push({ line: index + 1, reason: "This line has an unclosed quotation mark." });
      continue;
    }
    cells = cells.map((cell) => cell.trim());
    const lowered = cells.map((cell) => cell.toLowerCase().replace(/[\s_-]+/g, " "));
    if (!columns && index === lines.findIndex((candidate) => candidate.trim() !== "") && lowered.some((cell) => /^e ?mail( address)?$/.test(cell))) {
      columns = {
        email: lowered.findIndex((cell) => /^e ?mail( address)?$/.test(cell)),
        name: lowered.findIndex((cell) => /^(full |display )?name$/.test(cell)),
        first: lowered.findIndex((cell) => /^first( name)?$/.test(cell)),
        last: lowered.findIndex((cell) => /^(last|surname)( name)?$/.test(cell)),
      };
      continue;
    }
    let email = "";
    let name = "";
    if (columns) {
      email = (cells[columns.email] ?? "").trim();
      name = columns.name >= 0 ? cells[columns.name] ?? "" : [columns.first >= 0 ? cells[columns.first] : "", columns.last >= 0 ? cells[columns.last] : ""].filter(Boolean).join(" ");
    } else {
      const angled = cells.map(splitAngle).find((value) => value && isEmail(value.email));
      if (angled) {
        email = angled.email;
        name = angled.name;
      } else {
        const emailCell = cells.findIndex((cell) => isEmail(cell));
        if (emailCell >= 0) {
          email = cells[emailCell]!;
          name = cells.filter((_, position) => position !== emailCell).filter(Boolean).join(" ");
        } else if (cells.every((cell) => !cell.includes("@"))) {
          result.skipped.push({ line: index + 1, reason: NO_ADDRESS });
          continue;
        } else {
          result.skipped.push({ line: index + 1, reason: BAD_ADDRESS });
          continue;
        }
      }
    }
    email = email.trim().toLowerCase();
    if (!isEmail(email)) {
      result.skipped.push({ line: index + 1, reason: email ? BAD_ADDRESS : NO_ADDRESS });
      continue;
    }
    if (seen.has(email)) {
      result.duplicateCount += 1;
      continue;
    }
    seen.add(email);
    result.people.push({ email, name: cleanName(name) });
  }
  return result;
}

/** One typed person: a valid address (lower-cased) and an optional name; the message never repeats the address. */
export function parseRosterPerson(input: { email: string; name?: string }): { ok: true; person: RosterPerson } | { ok: false; message: string } {
  const email = input.email.trim().toLowerCase();
  if (!isEmail(email)) return { ok: false, message: "Enter a valid email address." };
  return { ok: true, person: { email, name: cleanName(input.name ?? "") } };
}
