import "server-only";

import type { Prisma } from "@prisma/client";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { openBirthDateOrNull, sealBirthDate } from "@/modules/club-rosters/birth-dates";

/**
 * A youth account keeps its own sealed copy of the birth date (ADR 0005). A roster correction for the same person
 * updates it in the roster's own transaction.
 */
export async function syncYouthAccountBirthDate(
  tx: Prisma.TransactionClient,
  input: { personId: string; birthDate: string; organizationId: string; actor: { accountId: string } | { userId: string } },
) {
  const rows = await tx.youthAccount.findMany({ where: { personId: input.personId }, select: { id: true, sealedBirthDate: true } });
  for (const row of rows) {
    // A cleared copy (an anonymized person) stays cleared.
    if (!row.sealedBirthDate || openBirthDateOrNull(row.sealedBirthDate) === input.birthDate) continue;
    await tx.youthAccount.update({ where: { id: row.id }, data: { sealedBirthDate: sealBirthDate(input.birthDate) } });
    await writeAuditLog({
      ...("userId" in input.actor ? { actorUserId: input.actor.userId } : {}),
      action: "YOUTH_ACCOUNT_BIRTH_DATE_UPDATED",
      entityType: "YouthAccount",
      entityId: row.id,
      summary: "A roster correction updated a youth account.",
      metadata: { organizationId: input.organizationId, ...("accountId" in input.actor ? { actorAttendeeAccountId: input.actor.accountId } : {}) },
    }, tx);
  }
}
