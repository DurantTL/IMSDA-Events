import "server-only";

import { getPrisma } from "@/lib/prisma";
import { usageMonthKey } from "@/modules/image-generation/house-style";

/**
 * The monthly cap on AI header images (#1913 part 2), counted per generated image for the whole conference. The count
 * is reserved with one atomic statement before the provider is called, so two requests at the same moment can never
 * both pass when only one fits. A request that fails gives its reservation back.
 */

const SETTINGS_ID = "platform";
const FALLBACK_CAP = 20;

export type UsageSnapshot = { month: string; used: number; cap: number };

async function capAndZone() {
  const row = await getPrisma().platformSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { aiHeaderMonthlyCap: true, defaultTimezone: true },
  });
  return { cap: row?.aiHeaderMonthlyCap ?? FALLBACK_CAP, zone: row?.defaultTimezone ?? "America/Chicago" };
}

export async function getUsage(now = new Date()): Promise<UsageSnapshot> {
  const { cap, zone } = await capAndZone();
  const month = usageMonthKey(now, zone);
  const row = await getPrisma().aiImageUsageMonth.findUnique({ where: { month }, select: { imagesGenerated: true } });
  return { month, used: row?.imagesGenerated ?? 0, cap };
}

export type Reservation = { ok: true; month: string; used: number; cap: number } | { ok: false; month: string; used: number; cap: number };

/** Adds `count` to this month's total only if the total stays within the cap. */
export async function reserveImages(count: number, now = new Date()): Promise<Reservation> {
  const { cap, zone } = await capAndZone();
  const month = usageMonthKey(now, zone);
  if (count > cap) return { ok: false, month, used: (await getUsage(now)).used, cap };
  const rows = await getPrisma().$queryRaw<Array<{ imagesGenerated: number }>>`
    INSERT INTO "AiImageUsageMonth" ("month", "imagesGenerated", "updatedAt")
    VALUES (${month}, ${count}, now())
    ON CONFLICT ("month") DO UPDATE
      SET "imagesGenerated" = "AiImageUsageMonth"."imagesGenerated" + ${count}, "updatedAt" = now()
      WHERE "AiImageUsageMonth"."imagesGenerated" + ${count} <= ${cap}
    RETURNING "imagesGenerated"`;
  if (rows.length === 0) {
    return { ok: false, month, used: (await getUsage(now)).used, cap };
  }
  return { ok: true, month, used: Number(rows[0].imagesGenerated), cap };
}

/** Gives back images that were reserved but not made. */
export async function refundImages(month: string, count: number): Promise<void> {
  if (count <= 0) return;
  await getPrisma().$executeRaw`
    UPDATE "AiImageUsageMonth"
    SET "imagesGenerated" = GREATEST(0, "imagesGenerated" - ${count}), "updatedAt" = now()
    WHERE "month" = ${month}`;
}
