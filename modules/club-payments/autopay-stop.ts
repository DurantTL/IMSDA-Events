import "server-only";

import type { Prisma } from "@prisma/client";
import { writeAuditLog } from "@/modules/audit/audit-service";
import type { AutopayStopReason } from "@/modules/club-payments/autopay-domain";

/**
 * Ends permissions to charge a saved card (#2366), inside the caller's transaction. Stopping twice changes nothing. A charge
 * already sent to the payment company is not affected: only its confirmation says what happened. The payer's address is
 * dropped with it. Audited with ids only.
 */
export async function stopClubAutopays(
  tx: Prisma.TransactionClient,
  where: { id?: string; planId?: string; organizationId?: string; connectionId?: string },
  reason: AutopayStopReason,
  now: Date,
  actor: { actorUserId?: string; metadata?: Record<string, string> } = {},
): Promise<number> {
  const live = await tx.clubAutopay.findMany({
    where: { ...where, status: { in: ["PENDING", "ACTIVE"] } },
    select: { id: true, organizationId: true, planId: true },
  });
  let stopped = 0;
  for (const autopay of live) {
    const changed = await tx.clubAutopay.updateMany({
      where: { id: autopay.id, status: { in: ["PENDING", "ACTIVE"] } },
      data: { status: "STOPPED", stoppedAt: now, stopReason: reason, livePlanKey: null, payerEmail: null },
    });
    if (changed.count !== 1) continue;
    stopped += 1;
    await writeAuditLog({
      ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
      action: "CLUB_AUTOPAY_STOPPED",
      entityType: "ClubAutopay",
      entityId: autopay.id,
      summary: "Automatic charges for a club payment plan were stopped.",
      metadata: { organizationId: autopay.organizationId, planId: autopay.planId, reason, ...actor.metadata },
    }, tx);
  }
  return stopped;
}
