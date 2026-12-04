import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import {
  DEFAULT_HEALTH_RETENTION_PERIODS,
  HEALTH_RETENTION_PERIOD_KEYS,
  invalidRetentionPeriods,
  type HealthRetentionPeriods,
} from "@/modules/health-records/snapshot-retention";

/** The settings row's id: there is exactly one, for the whole conference (#2139). */
export const HEALTH_RETENTION_SETTINGS_ID = "health-retention";

type Client = Pick<PrismaClient, "healthRetentionSettings"> | Pick<Prisma.TransactionClient, "healthRetentionSettings">;

/**
 * The live retention periods. A missing row, or a row holding a value outside the bounds, falls back to the constants
 * in `snapshot-retention.ts`, so sealing never stops and never invents a period.
 */
export async function loadHealthRetentionPeriods(client: Client): Promise<HealthRetentionPeriods> {
  const row = await client.healthRetentionSettings.findUnique({ where: { id: HEALTH_RETENTION_SETTINGS_ID } });
  if (!row) return { ...DEFAULT_HEALTH_RETENTION_PERIODS };
  const periods = Object.fromEntries(HEALTH_RETENTION_PERIOD_KEYS.map((key) => [key, row[key]])) as HealthRetentionPeriods;
  return invalidRetentionPeriods(periods).length > 0 ? { ...DEFAULT_HEALTH_RETENTION_PERIODS } : periods;
}
