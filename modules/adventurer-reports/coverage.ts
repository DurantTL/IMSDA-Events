import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { ADVENTURER_REPORTS_OFF, replacedFromFor, type AdventurerReportSetting } from "@/modules/adventurer-reports/domain";

/**
 * Reading the switch, for the pages and counts that must not treat a covered Adventurer month as a missing Pathfinder
 * record. Kept apart from the report storage so those readers do not pull it in.
 */

type Client = Prisma.TransactionClient | ReturnType<typeof getPrisma>;

export const ADVENTURER_SETTING_ID = "single";

export async function getAdventurerReportSetting(client: Client = getPrisma()): Promise<AdventurerReportSetting> {
  const row = await client.adventurerMonthlyReportSetting.findUnique({
    where: { id: ADVENTURER_SETTING_ID },
    select: { enabled: true, startMonth: true, dueDay: true },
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
