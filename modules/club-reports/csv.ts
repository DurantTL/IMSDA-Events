import { clubYearMonths, isLockedForClub, monthNotDueForClub, reportMonthLabel, yearToDate } from "@/modules/club-reports/domain";
import { toCsv } from "@/modules/reporting/csv";

type ClubYearRow = {
  name: string;
  church: string;
  registrationOnTime: boolean;
  /** Attendance points from events (#1677), part of Year to date; left out means none. */
  eventPoints?: number;
  joinedOn?: string | null;
  replacedFrom?: string | null;
  draftMonths?: readonly string[];
  reports: Record<string, { totalPoints: number; onTime: boolean }>;
};

/** One row per club: points per month ("missing" once a month is past due), registration, and year to date. */
export function clubYearReportCsv(clubYear: string, clubs: readonly ClubYearRow[], now: Date) {
  const months = clubYearMonths(clubYear);
  const rows: Array<Array<string | number>> = [[
    "Club", "Sponsoring church", ...months.map(reportMonthLabel), "Yearly registration", "Reports missing", "Year to date",
  ]];
  for (const club of clubs) {
    const cells = months.map((month) => {
      const report = club.reports[month];
      if (report) return report.totalPoints;
      if (club.replacedFrom && month >= club.replacedFrom && !club.draftMonths?.includes(month) && !monthNotDueForClub(month, club.joinedOn, false)) return "Adventurer report";
      return isLockedForClub(month, now) && !monthNotDueForClub(month, club.joinedOn, club.draftMonths?.includes(month) ?? false, club.replacedFrom) ? "missing" : "";
    });
    rows.push([
      club.name,
      club.church,
      ...cells,
      club.registrationOnTime ? 1500 : 0,
      cells.filter((cell) => cell === "missing").length,
      yearToDate(Object.values(club.reports), club.registrationOnTime, club.eventPoints ?? 0),
    ]);
  }
  return toCsv(rows);
}
