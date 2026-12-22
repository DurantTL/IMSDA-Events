/**
 * The club roster report (#1704), pure: the columns a director or deputy may choose for a spreadsheet of their own
 * active roster. Only the Roster charts feature offers it, and only to the roles that already see birth dates.
 *
 * Deliberately never offered: a full birth date column, an exact age, health, medical or insurance data, emergency
 * contacts, and any contact detail. A birth date appears only as a month and day (the same as the birthdays list), and
 * the age appears only as an age group (the same as the charts). Grade plus birthday together can still reveal a birth
 * year, so the file is for the club's own use and should be kept private.
 */

import { z } from "zod";
import { ageOn, clubBaptizedLabels, anyClubClassLevelLabels, clubRosterAttendeeTypeLabels, clubRosterGenderLabels, clubSchoolGradeLabels, rosterTltCell } from "@/modules/club-rosters/domain";
import { AGE_BANDS, MONTH_NAMES, canSeeRosterBirthdays, canSeeRosterCharts } from "@/modules/club-roster-charts/domain";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/** Who may build the report: the director and deputy (roster access and birth-date access), never a registrar. */
export function canExportRosterReport(capabilities: Pick<ClubCapabilities, "roster" | "seeBirthDates">): boolean {
  return canSeeRosterCharts(capabilities) && canSeeRosterBirthdays(capabilities);
}

/** In the order they appear in the file. */
export const ROSTER_REPORT_COLUMNS = {
  firstName: "First name",
  lastName: "Last name",
  memberType: "Member type",
  classLevel: "Class",
  schoolGrade: "Grade",
  gender: "Gender",
  role: "Role",
  tlt: "TLT",
  baptized: "Baptized",
  ageGroup: "Age group",
  birthday: "Birthday (month and day)",
} as const;

export type RosterReportColumnKey = keyof typeof ROSTER_REPORT_COLUMNS;
export const ROSTER_REPORT_COLUMN_KEYS = Object.keys(ROSTER_REPORT_COLUMNS) as RosterReportColumnKey[];
export const DEFAULT_ROSTER_REPORT_COLUMN_KEYS: RosterReportColumnKey[] = ["firstName", "lastName", "classLevel"];

/** Columns that need the sealed birth date opened (and so an audit entry that says so). */
export function reportColumnsNeedBirthDate(keys: readonly RosterReportColumnKey[]): boolean {
  return keys.includes("ageGroup") || keys.includes("birthday");
}

export const rosterReportRequestSchema = z.object({
  columns: z.array(z.enum(ROSTER_REPORT_COLUMN_KEYS as [RosterReportColumnKey, ...RosterReportColumnKey[]])).min(1, "Choose at least one column.").max(ROSTER_REPORT_COLUMN_KEYS.length),
});

/** The chosen keys, without repeats, in the file's own column order (not the order they were sent). */
export function orderedReportColumns(keys: readonly RosterReportColumnKey[]): RosterReportColumnKey[] {
  return ROSTER_REPORT_COLUMN_KEYS.filter((key) => keys.includes(key));
}

export type RosterReportMember = {
  firstName: string;
  lastName: string;
  attendeeType: string;
  classLevel: keyof typeof anyClubClassLevelLabels | null;
  schoolGrade: keyof typeof clubSchoolGradeLabels | null;
  gender: keyof typeof clubRosterGenderLabels | null;
  role: string | null;
  isTlt: boolean;
  baptized: keyof typeof clubBaptizedLabels | null;
  /** Opened by the caller, only when a birth-date column was chosen; never written to the file as it is. */
  birthDate: string | null;
};

function ageGroupOf(birthDate: string | null, today: string): string {
  if (!birthDate) return "";
  const age = ageOn(birthDate, today);
  const band = age === null || age < 0 || age > 120 ? null : AGE_BANDS.find((candidate) => age >= candidate.min && age <= candidate.max);
  return band ? band.label : "";
}

function birthdayOf(birthDate: string | null): string {
  const match = birthDate ? /^\d{4}-(\d{2})-(\d{2})$/.exec(birthDate) : null;
  if (!match) return "";
  const month = Number(match[1]);
  return month >= 1 && month <= 12 ? `${MONTH_NAMES[month - 1]} ${Number(match[2])}` : "";
}

function cell(member: RosterReportMember, key: RosterReportColumnKey, today: string): string {
  switch (key) {
    case "firstName": return member.firstName;
    case "lastName": return member.lastName;
    case "memberType": return (clubRosterAttendeeTypeLabels as Record<string, string>)[member.attendeeType] ?? member.attendeeType;
    case "classLevel": return member.classLevel ? anyClubClassLevelLabels[member.classLevel] : "";
    case "schoolGrade": return member.schoolGrade ? clubSchoolGradeLabels[member.schoolGrade] : "";
    case "gender": return member.gender ? clubRosterGenderLabels[member.gender] : "";
    case "role": return member.role ?? "";
    case "tlt": return rosterTltCell(member);
    case "baptized": return member.baptized ? clubBaptizedLabels[member.baptized] : "";
    case "ageGroup": return ageGroupOf(member.birthDate, today);
    case "birthday": return birthdayOf(member.birthDate);
  }
}

/** Header row and one row per person, in last name then first name order. Cells are plain text; `toCsv` guards formulas. */
export function buildRosterReportTable(members: readonly RosterReportMember[], keys: readonly RosterReportColumnKey[], today: string): { headers: string[]; rows: string[][] } {
  const columns = orderedReportColumns(keys);
  const sorted = [...members].sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName));
  return { headers: columns.map((key) => ROSTER_REPORT_COLUMNS[key]), rows: sorted.map((member) => columns.map((key) => cell(member, key, today))) };
}
