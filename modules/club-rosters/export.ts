import { clubBaptizedLabels, anyClubClassLevelLabels, rosterTltCell, clubRosterGenderLabels, clubSchoolGradeLabels } from "@/modules/club-rosters/domain";
import { contactColumnField, guardianColumnParts, type RosterExportColumn } from "@/modules/club-rosters/export-columns";
import type { ContactValues, GuardianRecord } from "@/modules/club-rosters/guardians-domain";
import type { RosterMemberRecord } from "@/modules/club-rosters/repository";

/**
 * Turns roster members into the export builder's table (#490): one cell per
 * chosen column, in the chosen order, under the chosen header. The same
 * function backs both the preview and the CSV download, so the CSV always
 * matches what the director previewed.
 *
 * `birthDates` is only ever populated by an authorized, audited reveal in
 * `runRosterExport`; a member missing from it (or a blank map, when
 * the birth-date column wasn't chosen) renders as an empty cell rather than
 * throwing, since a roster row can genuinely have no birth date on file yet.
 * `guardians` (#510) is likewise only passed by `runRosterExport` after it has
 * confirmed the actor may see guardians; without it guardian cells are empty. `contacts` (#2060) is passed the same way.
 * `unitNames` (#1690) is the unit name by member id, passed only while the club has units on; without it the Unit cell is empty.
 */
export function buildRosterExportTable(
  members: RosterMemberRecord[],
  columns: RosterExportColumn[],
  birthDates: Record<string, string> | null = null,
  guardians: Record<string, GuardianRecord[]> | null = null,
  contacts: Record<string, ContactValues> | null = null,
  unitNames: Record<string, string> | null = null,
) {
  const headers = columns.map((column) => column.header);
  const rows = members.map((member) => columns.map((column) => rosterExportCell(member, column.key, birthDates, guardians, contacts, unitNames)));
  return { headers, rows };
}

function rosterExportCell(
  member: RosterMemberRecord,
  key: RosterExportColumn["key"],
  birthDates: Record<string, string> | null,
  guardians: Record<string, GuardianRecord[]> | null,
  contacts: Record<string, ContactValues> | null,
  unitNames: Record<string, string> | null,
): string {
  const guardianPart = guardianColumnParts(key);
  if (guardianPart) {
    return guardians?.[member.id]?.find((guardian) => guardian.position === guardianPart.position)?.[guardianPart.field] ?? "";
  }
  const contactField = contactColumnField(key);
  if (contactField) return contacts?.[member.id]?.[contactField] ?? "";
  switch (key) {
    case "firstName":
      return member.firstName;
    case "lastName":
      return member.lastName;
    case "birthDate":
      return birthDates?.[member.id] ?? "";
    case "age":
      return member.age !== null ? String(member.age) : member.reportedAge !== null ? String(member.reportedAge) : "";
    case "gender":
      return member.gender ? clubRosterGenderLabels[member.gender] : "";
    case "classLevel":
      return member.classLevel ? anyClubClassLevelLabels[member.classLevel] : "";
    case "isTlt":
      return rosterTltCell(member);
    case "schoolGrade":
      return member.schoolGrade ? clubSchoolGradeLabels[member.schoolGrade] : "";
    case "baptized":
      return member.baptized ? clubBaptizedLabels[member.baptized] : "";
    case "role":
      return member.role || "";
    case "unit":
      return unitNames?.[member.id] ?? "";
    default:
      return "";
  }
}
