import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";

/** A system administrator's "this is not that child". It stays cleared, and is audited without names or addresses. */
export async function clearRosterMatch(accountId: string, actorUserId: string, now = new Date()) {
  return getPrisma().$transaction(async (tx) => {
    const result = await tx.attendeeAccount.updateMany({
      where: { id: accountId, youthMatchClearedAt: null },
      data: { youthMatchClearedAt: now, youthMatchClearedByUserId: actorUserId },
    });
    // Already cleared, or no such account.
    if (result.count !== 1) return false;
    await writeAuditLog({
      actorUserId,
      action: "YOUTH_ROSTER_MATCH_CLEARED",
      entityType: "AttendeeAccount",
      entityId: accountId,
      summary: "Cleared an account's match to an under-18 roster member.",
    }, tx);
    return true;
  });
}
