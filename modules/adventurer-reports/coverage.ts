import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { ADVENTURER_REPORTS_OFF, replacedFromFor, type AdventurerCoverage, type AdventurerReportSetting } from "@/modules/adventurer-reports/domain";

/**
 * Reading the switch, for the pages and counts that must not treat a covered Adventurer month as a missing Pathfinder
 * record. Kept apart from the report storage so those readers do not pull it in.
 */

type Client = Prisma.TransactionClient | ReturnType<typeof getPrisma>;

export const ADVENTURER_SETTING_ID = "single";

export async function getAdventurerReportSetting(client: Client = getPrisma()): Promise<AdventurerReportSetting> {
  const row = await client.adventurerMonthlyReportSetting.findUnique({
    where: { id: ADVENTURER_SETTING_ID },
    select: { enabled: true, startMonth: true, dueDay: true, areaReview: true },
  });
  return row ?? ADVENTURER_REPORTS_OFF;
}

/**
 * Each Adventurer club's `replacedFrom` month, empty while the switch is off. Nothing is read when none of the clubs is
 * an Adventurer club.
 */
export async function loadReplacedFrom(clubs: ReadonlyArray<{ id: string; clubKind?: string | null }>): Promise<Map<string, string>> {
  const adventurers = clubs.filter((club) => club.clubKind === "ADVENTURER");
  if (adventurers.length === 0) return new Map();
  const setting = await getAdventurerReportSetting();
  return new Map(adventurers.flatMap((club) => {
    const from = replacedFromFor(setting, club.clubKind);
    return from ? [[club.id, from] as const] : [];
  }));
}

/** A covered club's own reports for one club year: month and status only, no answers. */
export async function loadAdventurerCoverage(organizationId: string, clubYear: string, client: Client = getPrisma()): Promise<AdventurerCoverage> {
  const [setting, reports] = await Promise.all([
    getAdventurerReportSetting(client),
    client.adventurerMonthlyReport.findMany({ where: { organizationId, clubYear }, select: { reportMonth: true, status: true, firstSubmittedAt: true } }),
  ]);
  return { dueDay: setting.dueDay, reports };
}

/** Each covered club's months with a submitted Adventurer report, so lists can link to them. Nothing is read when no club is covered. */
export async function loadSubmittedAdventurerMonths(replacedFrom: ReadonlyMap<string, string>, clubYear: string): Promise<Map<string, string[]>> {
  if (replacedFrom.size === 0) return new Map();
  const reports = await getPrisma().adventurerMonthlyReport.findMany({
    where: { clubYear, status: "SUBMITTED", organizationId: { in: [...replacedFrom.keys()] } },
    select: { organizationId: true, reportMonth: true },
  });
  const months = new Map<string, string[]>();
  for (const report of reports) months.set(report.organizationId, [...(months.get(report.organizationId) ?? []), report.reportMonth]);
  return months;
}
