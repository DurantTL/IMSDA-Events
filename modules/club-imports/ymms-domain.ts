import { splitName } from "@/modules/club-imports/domain";
import {
  adventurerClassLevelLabels,
  adventurerClassLevels,
  ageOn,
  birthDateProblem,
  clubClassLevelLabels,
  clubClassLevels,
  parseRosterBirthDateInput,
  rosterClassProblem,
  rosterSectionOf,
  type AnyClubClassLevel,
  type RosterClassLevel,
} from "@/modules/club-rosters/domain";
import { formatPersonName } from "@/lib/person-name";

/**
 * Moving one Adventurer club's member list out of a YMMS export (#842). Pure: column matching, reading the mapped cells,
 * and planning. YMMS's column names aren't known, so staff match each field to a column. Only mapped columns are ever
 * read, and health, medical, insurance, address, emergency contact and Sterling/background check columns can't be
 * mapped at all.
 */

export const YMMS_FIELDS = ["firstName", "lastName", "fullName", "birthDate", "gender", "role", "classLevel"] as const;
export type YmmsField = (typeof YMMS_FIELDS)[number];

export const ymmsFieldLabels: Record<YmmsField, string> = {
  firstName: "First name",
  lastName: "Last name",
  fullName: "Full name (instead of first and last)",
  birthDate: "Birth date",
  gender: "Gender",
  role: "Role or member type",
  classLevel: "Class",
};

export const MAX_YMMS_ROWS = 500;
export const MAX_YMMS_COLUMNS = 80;
export const MAX_YMMS_FILE_BYTES = 2_000_000;

/** A column number per field, or null when the file has none for it. */
export type YmmsMapping = Record<YmmsField, number | null> & {
  /** Staff's own statement that everyone in a file with no role column is an Adventurer. Never assumed. */
  everyoneIsAdventurer: boolean;
};

const BLOCKED_HEADER = /health|medic|allerg|asthma|blood|inhaler|epi ?pen|seizure|diabet|pharmac|diagnos|illness|condition|immuni|vaccin|tetanus|diet|insur|policy|doctor|physician|hospital|disab|special need|\bnotes?\b|comment|remark|parent|guardian|mother|father|\bmom\b|\bdad\b|address|street|\bcity\b|state\b|zip|postal|county|emergency|contact|phone|\bcell\b|mobile|e-?mail|sterling|background|screening|ssn|social security|driver|licen[sc]e|verified volunteer/i;

/** Columns that are never offered for matching, whatever staff ask. */
export function isBlockedHeader(header: string): boolean {
  // "ParentName" and "Home_State" read as words.
  return BLOCKED_HEADER.test(header.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_.]+/g, " "));
}

const HEADER_GUESSES: Record<YmmsField, readonly string[]> = {
  firstName: ["firstname", "first", "givenname", "memberfirstname"],
  lastName: ["lastname", "last", "surname", "familyname", "memberlastname"],
  fullName: ["fullname", "name", "membername"],
  birthDate: ["birthdate", "dateofbirth", "dob", "birthday"],
  gender: ["gender", "sex"],
  role: ["role", "type", "membertype", "memberrole", "position"],
  classLevel: ["class", "classlevel", "currentclass", "adventurerclass", "level"],
};

const fold = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");

/** The first likely column for each field. A full name column is used only when there is no first and last pair. */
export function guessYmmsMapping(headers: readonly string[]): YmmsMapping {
  const used = new Set<number>();
  const find = (field: YmmsField) => {
    for (const guess of HEADER_GUESSES[field]) {
      const index = headers.findIndex((header, at) => !used.has(at) && !isBlockedHeader(header) && fold(header) === guess);
      if (index >= 0) {
        used.add(index);
        return index;
      }
    }
    return null;
  };
  const firstName = find("firstName");
  const lastName = find("lastName");
  const fullName = firstName === null || lastName === null ? find("fullName") : null;
  return { firstName, lastName, fullName, birthDate: find("birthDate"), gender: find("gender"), role: find("role"), classLevel: find("classLevel"), everyoneIsAdventurer: false };
}

export type YmmsMappingIssue = { field: YmmsField | "everyoneIsAdventurer"; message: string };

/** What is still missing or doubled in the matching, each with the choice it belongs to. */
export function ymmsMappingIssues(mapping: YmmsMapping): YmmsMappingIssue[] {
  const issues: YmmsMappingIssue[] = [];
  const used = new Set<number>();
  for (const field of YMMS_FIELDS) {
    const column = mapping[field];
    if (column === null) continue;
    if (used.has(column)) issues.push({ field, message: "Each column can be matched only once." });
    used.add(column);
  }
  if (mapping.fullName === null && (mapping.firstName === null || mapping.lastName === null)) {
    issues.push({ field: mapping.firstName === null ? "firstName" : "lastName", message: "Match First name and Last name, or Full name." });
  }
  if (mapping.birthDate === null) issues.push({ field: "birthDate", message: "Match the Birth date column." });
  if (mapping.role === null && !mapping.everyoneIsAdventurer) issues.push({ field: "role", message: "Match the Role column, or say that everyone in the file is an Adventurer." });
  return issues;
}

/** Why the matching can't be used, or null. */
export function ymmsMappingProblem(mapping: YmmsMapping, headers: readonly string[]): string | null {
  const chosen = YMMS_FIELDS.map((field) => mapping[field]).filter((value): value is number => value !== null);
  if (chosen.some((index) => !Number.isInteger(index) || index < 0 || index >= headers.length)) return "A matched column isn't in this file. Match the columns again.";
  if (chosen.some((index) => isBlockedHeader(headers[index]!))) return "Health, insurance, address, contact and Sterling Volunteers check columns can't be brought over.";
  return ymmsMappingIssues(mapping)[0]?.message ?? null;
}

export type YmmsAttendeeType = "YOUTH" | "STAFF" | "ADULT";

const YOUTH_ROLES = ["adventurer", "adventurers", "child", "children", "member", "clubmember", "youth", "student"];
const STAFF_ROLES: Record<string, string> = {
  staff: "Staff", director: "Director", clubdirector: "Director", assistantdirector: "Assistant director", associatedirector: "Associate director",
  deputy: "Deputy director", deputydirector: "Deputy director", counselor: "Counselor", counsellor: "Counselor", teacher: "Teacher",
  instructor: "Instructor", secretary: "Secretary", treasurer: "Treasurer", chaplain: "Chaplain",
};
const ADULT_ROLES: Record<string, string> = { adult: "Adult", parent: "Parent", guardian: "Guardian", helper: "Helper" };

/** The type and stored role for a role cell, or null when it isn't recognised. Nothing typed in the file is stored. */
export function ymmsRoleFrom(value: string): { attendeeType: YmmsAttendeeType; role: string } | null {
  const wanted = fold(value);
  if (YOUTH_ROLES.includes(wanted)) return { attendeeType: "YOUTH", role: "Adventurer" };
  if (STAFF_ROLES[wanted]) return { attendeeType: "STAFF", role: STAFF_ROLES[wanted] };
  if (ADULT_ROLES[wanted]) return { attendeeType: "ADULT", role: ADULT_ROLES[wanted] };
  return null;
}

/** A class cell. `undefined`: not recognised. `null`: blank or "none". */
export function ymmsClassFrom(value: string): RosterClassLevel | null | undefined {
  const wanted = fold(value);
  if (wanted === "" || wanted === "none" || wanted === "na") return null;
  const adventurer = adventurerClassLevels.find((level) => {
    const label = fold(adventurerClassLevelLabels[level]);
    return wanted === label || wanted === `${label}s` || wanted === `${label}class`;
  });
  if (adventurer) return adventurer;
  const other = clubClassLevels.find((level) => fold(clubClassLevelLabels[level]) === wanted);
  return other && other !== "TLT" ? other : undefined;
}

/**
 * A birth date cell. A spreadsheet stores a date as a day count; only an .xlsx file's numbers in the range of a real
 * birth date are read that way. Anything else unreadable is null and flagged, never guessed.
 */
export function ymmsBirthDateFrom(value: string, options: { spreadsheet: boolean; today: string; date1904?: boolean }): string | null {
  const trimmed = value.trim().replace(/(?:[ T]00:00(?::00(?:\.0+)?)?Z?)$/, "");
  let date = parseRosterBirthDateInput(trimmed, Number(options.today.slice(0, 4)));
  if (!date && options.spreadsheet && /^\d{5}(?:\.0+)?$/.test(trimmed)) {
    const day = Number(trimmed);
    // 10000 is in 1927; 60000 is in 2064.
    // A workbook saved with the 1904 date system counts from 1,462 days later.
    const offset = options.date1904 ? 1_462 : 0;
    if (day >= 10_000 && day <= 60_000) date = new Date(Date.UTC(1899, 11, 30) + (day + offset) * 86_400_000).toISOString().slice(0, 10);
  }
  return date && !birthDateProblem(date, options.today) ? date : null;
}

export type YmmsRow = {
  line: number;
  firstName: string;
  lastName: string;
  birthDate: string | null;
  gender: "FEMALE" | "MALE" | null;
  attendeeType: YmmsAttendeeType | null;
  role: string;
  classLevel: RosterClassLevel | null;
  problems: string[];
};

const clean = (value: string | undefined) => (value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();

/** The mapped cells of each row. No other column is read. */
export function readYmmsRows(matrix: readonly string[][], mapping: YmmsMapping, options: { spreadsheet: boolean; today: string; date1904?: boolean }): YmmsRow[] {
  return matrix.slice(1).map((cells, index) => {
    const at = (column: number | null) => (column === null ? "" : clean(cells[column]));
    const problems: string[] = [];
    let firstName = at(mapping.firstName).slice(0, 80);
    let lastName = at(mapping.lastName).slice(0, 80);
    if (mapping.fullName !== null && (mapping.firstName === null || mapping.lastName === null)) {
      const full = at(mapping.fullName);
      // "Sample, Sam" is last then first, unless what follows the comma is a suffix.
      const comma = /^([^,]+),\s*(?!(?:jr|sr|ii|iii|iv)\.?$)(.+)$/i.exec(full);
      const name = comma ? { firstName: comma[2]!.slice(0, 80), lastName: comma[1]!.slice(0, 80) } : splitName(full);
      firstName = name.firstName;
      lastName = name.lastName;
    }
    if (!firstName || !lastName) problems.push("A first and last name are both needed.");

    const birthText = at(mapping.birthDate);
    const birthDate = birthText ? ymmsBirthDateFrom(birthText, options) : null;
    if (birthText && !birthDate) problems.push("The birth date can't be read.");

    const genderText = at(mapping.gender);
    const genderWord = fold(genderText);
    const gender = ["f", "female", "girl"].includes(genderWord) ? "FEMALE" as const : ["m", "male", "boy"].includes(genderWord) ? "MALE" as const : null;
    if (genderText && !gender) problems.push("The gender should be Female or Male.");

    let role: ReturnType<typeof ymmsRoleFrom> = null;
    if (mapping.role === null) {
      role = mapping.everyoneIsAdventurer ? { attendeeType: "YOUTH", role: "Adventurer" } : null;
    } else {
      const roleText = at(mapping.role);
      role = roleText ? ymmsRoleFrom(roleText) : null;
      if (!roleText) problems.push("The role is blank.");
      else if (!role) problems.push("The role isn't recognised.");
    }

    if (role?.attendeeType === "YOUTH" && birthDate && (ageOn(birthDate, options.today) ?? 0) >= 18) {
      problems.push("This birth date makes them 18 or older, but the role is a youth. Check the birth date and role.");
    }

    const classText = at(mapping.classLevel);
    const parsed = ymmsClassFrom(classText);
    if (parsed === undefined) problems.push("The class isn't recognised.");
    const classLevel = parsed ?? null;
    if (role && classLevel) {
      const problem = rosterClassProblem("ADVENTURER", { attendeeType: role.attendeeType, classLevel });
      if (problem) problems.push(problem);
    }
    return { line: index + 2, firstName, lastName, birthDate, gender, attendeeType: role?.attendeeType ?? null, role: role?.role ?? "", classLevel, problems };
  }).filter((row) => row.firstName || row.lastName || row.birthDate || row.problems.some((problem) => !problem.startsWith("A first") && problem !== "The role is blank."));
}

export type YmmsExisting = {
  id: string;
  firstName: string;
  lastName: string;
  attendeeType: "YOUTH" | "STAFF" | "ADULT" | "UNDERAGE";
  gender: string | null;
  classLevel: AnyClubClassLevel | null;
  birthDateNeeded: boolean;
  /** The age on file, only for a member with no birth date. */
  reportedAge: number | null;
};

export type YmmsStatus = "NEW" | "UPDATE" | "NEEDS_CHECK" | "SKIP";

/** What an UPDATE fills in: only what the roster has blank. */
export type YmmsFill = { birthDate?: string; gender?: "FEMALE" | "MALE"; classLevel?: RosterClassLevel };

export type YmmsStep = {
  line: number;
  name: string;
  status: YmmsStatus;
  reason: string;
  memberId: string | null;
  fill: YmmsFill;
  row: YmmsRow;
};

export function ymmsNameKey(firstName: string, lastName: string) {
  return formatPersonName({ firstName, lastName }).replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

/**
 * What each row would do, against the club's roster for the year. `sameBirthDate` holds, per row line, the roster
 * members with that row's name and birth date (the server compares; no stored birth date reaches this function).
 * Nothing already on the roster is overwritten: an update only fills blanks.
 */
export function planYmmsImport(
  rows: readonly YmmsRow[],
  existing: readonly YmmsExisting[],
  sameBirthDate: ReadonlyMap<number, readonly string[]>,
  options: { canUpdate: boolean; today: string; otherYears?: ReadonlyMap<number, { clubYear: string; byNameOnly: boolean }> },
): YmmsStep[] {
  const byName = new Map<string, YmmsExisting[]>();
  for (const member of existing) {
    const key = ymmsNameKey(member.firstName, member.lastName);
    byName.set(key, [...(byName.get(key) ?? []), member]);
  }
  const namesInFile = new Map<string, number>();
  for (const row of rows) namesInFile.set(ymmsNameKey(row.firstName, row.lastName), (namesInFile.get(ymmsNameKey(row.firstName, row.lastName)) ?? 0) + 1);
  const seen = new Set<string>();
  const claimed = new Set<string>();

  return rows.map((row): YmmsStep => {
    const name = formatPersonName(row);
    const step = (status: YmmsStatus, reason: string, memberId: string | null = null, fill: YmmsFill = {}): YmmsStep => ({ line: row.line, name, status, reason, memberId, fill, row });
    if (row.problems.length > 0) return step("NEEDS_CHECK", row.problems.join(" "));
    const key = ymmsNameKey(row.firstName, row.lastName);
    const personKey = `${key}|${row.birthDate ?? ""}`;
    if (row.birthDate && seen.has(personKey)) return step("SKIP", "The same name and birth date are earlier in the file.");
    seen.add(personKey);
    const named = byName.get(key) ?? [];
    if (named.length === 0) {
      if (!row.birthDate) return step("NEEDS_CHECK", "New people need a birth date.");
      // Adding them again would make a second record of the same person.
      const elsewhere = options.otherYears?.get(row.line);
      if (elsewhere) {
        return step("NEEDS_CHECK", elsewhere.byNameOnly
          ? `Someone with this name, with no birth date, is on the ${elsewhere.clubYear} roster. Check; if it's them, use carry-forward when it's open or add them by hand.`
          : `Already on the ${elsewhere.clubYear} roster. Use carry-forward when it's open, or add them by hand.`);
      }
      return step("NEW", "Will be added.");
    }
    if (!row.birthDate) return step("NEEDS_CHECK", "Someone with this name is on the roster, and the file has no birth date to tell them apart.");

    const exact = (sameBirthDate.get(row.line) ?? []).flatMap((id) => named.filter((member) => member.id === id));
    let match: YmmsExisting | undefined;
    let byNameOnly = false;
    if (exact.length === 1) match = exact[0];
    else if (exact.length > 1) return step("NEEDS_CHECK", "More than one person on the roster has this name and birth date.");
    else if (named.length === 1 && named[0]!.birthDateNeeded && namesInFile.get(key) === 1) {
      const age = named[0]!.reportedAge;
      if (age !== null && Math.abs((ageOn(row.birthDate, options.today) ?? 0) - age) > 1) {
        return step("NEEDS_CHECK", "Someone with this name is on the roster, but their age there doesn't fit this birth date. Check, then add or edit them by hand.");
      }
      match = named[0];
      byNameOnly = true;
    }
    else return step("NEEDS_CHECK", "Someone with this name is on the roster, and the birth dates don't settle whether it's the same person. Check, then add or edit them by hand.");

    if (claimed.has(match!.id)) return step("SKIP", "This person is already matched by an earlier row.");
    claimed.add(match!.id);
    const member = match!;
    if (rosterSectionOf(member.attendeeType) !== rosterSectionOf(row.attendeeType!)) {
      return step("NEEDS_CHECK", "The roster has this person as a different member type. Check which is right.", member.id);
    }
    const fill: YmmsFill = {};
    if (member.birthDateNeeded) fill.birthDate = row.birthDate;
    if (!member.gender && row.gender) fill.gender = row.gender;
    if (!member.classLevel && row.classLevel && !rosterClassProblem("ADVENTURER", { attendeeType: member.attendeeType, classLevel: row.classLevel })) fill.classLevel = row.classLevel;
    const kept = [
      member.gender && row.gender && member.gender !== row.gender ? "gender" : "",
      member.classLevel && row.classLevel && member.classLevel !== row.classLevel ? "class" : "",
    ].filter(Boolean);
    const keptNote = kept.length > 0 ? ` The roster's ${kept.join(" and ")} differs from the file and is kept.` : "";
    const filled = [fill.birthDate ? "birth date" : "", fill.gender ? "gender" : "", fill.classLevel ? "class" : ""].filter(Boolean);
    if (filled.length === 0) return step("SKIP", `Already on the roster; nothing to add.${keptNote}`, member.id);
    if (!options.canUpdate) return step("NEEDS_CHECK", `Already on that year's roster, which can't be edited yet. Add the ${filled.join(", ")} once the year starts.`, member.id);
    return step("UPDATE", `${byNameOnly ? "Matched by name only. " : ""}Will fill in the ${filled.join(", ")}.${keptNote}`, member.id, fill);
  });
}
