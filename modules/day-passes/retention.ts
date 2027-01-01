import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { removeDayPassCancelEmails } from "@/modules/communications/decision-emails";
import { dayPassRetentionCutoff, dayPassRetentionCutoffDay, todayInZone } from "@/modules/day-passes/domain";

const BATCH = 500;

/**
 * Deletes buyer details from day pass orders once the event ended more than `DAY_PASS_BUYER_RETENTION_DAYS` days ago
 * (owner decision, December 22). Every order is covered, paid ones too. Name and email are removed, a typed cancel reason
 * is removed, the stored retry fingerprint (which is derived from the buyer's details) is overwritten, and a cancellation
 * email holding those details is deleted.
 *
 * What stays: the order, its lines, amounts, payment method and reference, status and confirmation code, so money
 * reporting is unchanged. Status is not touched.
 *
 * "Ended" is judged by calendar date in the event's time zone, and an order with a pass dated on or after the cutoff day is
 * left alone. The same date conditions are repeated inside the UPDATE, so a date changed after the read is respected.
 *
 * Idempotent and safe from two places at once: only rows still holding details are updated (`buyerClearedAt IS NULL`),
 * so a row another run cleared is not counted or audited twice. Each run takes at most one batch and writes one audit entry
 * per event in that batch, counts only, never a name, email or order id. The scheduled sweep calls it on every pass until
 * nothing is left.
 */
export async function deleteExpiredDayPassBuyerDetails(now = new Date()): Promise<{ deleted: number; events: number }> {
  const prisma = getPrisma();
  const events = await prisma.event.findMany({
    where: { endsAt: { lt: dayPassRetentionCutoff(now) }, dayPassOrders: { some: { buyerClearedAt: null } } },
    select: { id: true, endsAt: true, timezone: true },
    orderBy: { id: "asc" },
  });
  const due: Array<{ eventId: string; cutoffDay: string; ids: string[] }> = [];
  let room = BATCH;
  for (const event of events) {
    if (room === 0) break;
    const cutoffDay = dayPassRetentionCutoffDay(now, event.timezone);
    if (todayInZone(event.endsAt, event.timezone) >= cutoffDay) continue;
    const orders = await prisma.dayPassOrder.findMany({
      where: { eventId: event.id, buyerClearedAt: null, lines: { none: { validOnSnapshot: { gte: new Date(`${cutoffDay}T00:00:00.000Z`) } } } },
      select: { id: true },
      orderBy: { id: "asc" },
      take: room,
    });
    if (orders.length === 0) continue;
    room -= orders.length;
    due.push({ eventId: event.id, cutoffDay, ids: orders.map((order) => order.id) });
  }
  if (due.length === 0) return { deleted: 0, events: 0 };
  return prisma.$transaction(async (tx) => {
    let deleted = 0;
    let touched = 0;
    for (const { eventId, cutoffDay, ids } of due) {
      const count = await tx.$executeRaw(Prisma.sql`
        UPDATE "DayPassOrder" AS o
        SET "buyerName" = NULL,
            "buyerEmail" = NULL,
            "cancelReason" = NULL,
            "requestFingerprint" = 'cleared:' || gen_random_uuid()::text,
            "buyerClearedAt" = ${now},
            "updatedAt" = ${now}
        FROM "Event" AS e
        WHERE o."id" IN (${Prisma.join(ids)}) AND o."eventId" = ${eventId} AND e."id" = o."eventId" AND o."buyerClearedAt" IS NULL
          AND (e."endsAt" AT TIME ZONE 'UTC' AT TIME ZONE e."timezone")::date < ${cutoffDay}::date
          AND NOT EXISTS (SELECT 1 FROM "DayPassOrderLine" AS l WHERE l."orderId" = o."id" AND l."validOnSnapshot" >= ${cutoffDay}::date)
      `);
      if (count === 0) continue;
      const cleared = await tx.dayPassOrder.findMany({ where: { eventId, id: { in: ids }, buyerClearedAt: { not: null } }, select: { id: true } });
      await removeDayPassCancelEmails(tx, eventId, cleared.map((order) => order.id));
      deleted += count;
      touched += 1;
      await writeAuditLog({
        eventId, action: "DAY_PASS_BUYER_DETAILS_EXPIRED", entityType: "DayPassOrder", entityId: eventId,
        summary: "Deleted buyer details from day pass orders after the retention period.", metadata: { count },
      }, tx);
    }
    return { deleted, events: touched };
  });
}
