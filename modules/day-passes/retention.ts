import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { dayPassRetentionCutoff } from "@/modules/day-passes/domain";

const BATCH = 500;

/**
 * Deletes buyer details from day pass orders once the event ended more than `DAY_PASS_BUYER_RETENTION_DAYS` days ago
 * (owner decision, December 22). Every order is covered, paid ones too. Name and email are removed, a typed cancel reason
 * is removed, and the stored retry fingerprint (which is derived from the buyer's details) is overwritten.
 *
 * What stays: the order, its lines, amounts, payment method and reference, status and confirmation code, so money
 * reporting is unchanged. Status is not touched.
 *
 * Idempotent and safe from two places at once: only rows still holding details are updated (`buyerClearedAt IS NULL`),
 * so a row another run cleared is not counted or audited twice. One audit entry per event, counts only, never a name,
 * email or order id. Runs in batches; the scheduled sweep calls it on every pass until nothing is left.
 */
export async function deleteExpiredDayPassBuyerDetails(now = new Date()): Promise<{ deleted: number; events: number }> {
  const cutoff = dayPassRetentionCutoff(now);
  const prisma = getPrisma();
  const due = await prisma.dayPassOrder.findMany({
    where: { buyerClearedAt: null, event: { endsAt: { lt: cutoff } } },
    select: { id: true },
    orderBy: { id: "asc" },
    take: BATCH,
  });
  if (due.length === 0) return { deleted: 0, events: 0 };
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ eventId: string }>>(Prisma.sql`
      UPDATE "DayPassOrder"
      SET "buyerName" = NULL,
          "buyerEmail" = NULL,
          "cancelReason" = NULL,
          "requestFingerprint" = 'cleared:' || gen_random_uuid()::text,
          "buyerClearedAt" = ${now},
          "updatedAt" = ${now}
      WHERE "id" IN (${Prisma.join(due.map((row) => row.id))}) AND "buyerClearedAt" IS NULL
      RETURNING "eventId"
    `);
    const perEvent = new Map<string, number>();
    for (const row of rows) perEvent.set(row.eventId, (perEvent.get(row.eventId) ?? 0) + 1);
    for (const [eventId, count] of perEvent) {
      await writeAuditLog({
        eventId, action: "DAY_PASS_BUYER_DETAILS_EXPIRED", entityType: "DayPassOrder", entityId: eventId,
        summary: "Deleted buyer details from day pass orders after the retention period.", metadata: { count },
      }, tx);
    }
    return { deleted: rows.length, events: perEvent.size };
  });
}
