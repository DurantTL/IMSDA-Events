import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { isUnionCopy } from "@/modules/access/union-copy";
import { writeAuditLog } from "@/modules/audit/audit-service";

export class UnionAdministratorError extends Error {
  constructor(public readonly code: "USER_NOT_FOUND" | "NOT_A_UNION_COPY", message: string) {
    super(message);
    this.name = "UnionAdministratorError";
  }
}

/**
 * Gives or takes away the Union Admin role (#2365). The caller must
 * already have passed `requireSystemAdministrator()`: only a system administrator
 * grants or revokes. One row per staff user, kept after a revoke for the record;
 * a later grant clears the revoke. The change and its audit entry (who, when) are
 * written in one transaction, and the role is read from this table on every
 * request, so a revoke takes effect on the next one. A grant ends the person's open sessions (see below), so their next
 * sign-in goes through two-step enrolment; a revoke needs no such step, since the role is read on every request. Nothing is written, or
 * audited, when the role is already in the wanted state.
 */
export async function setUnionAdministrator(userId: string, on: boolean, actorUserId: string, now = new Date()): Promise<{ changed: boolean }> {
  return getPrisma().$transaction((tx) => applyUnionAdministrator(tx, userId, on, actorUserId, now));
}

/** `setUnionAdministrator` inside a caller's transaction, so an invite can create the login and its role together (#1276). */
export async function applyUnionAdministrator(
  tx: Prisma.TransactionClient,
  userId: string,
  on: boolean,
  actorUserId: string,
  now = new Date(),
): Promise<{ changed: boolean }> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) throw new UnionAdministratorError("USER_NOT_FOUND", "That account could not be found.");
  // Not offered on a copy that is not a union's. Removing a grant is always allowed.
  if (on && !(await isUnionCopy(tx))) throw new UnionAdministratorError("NOT_A_UNION_COPY", "This role is only for a union's own copy. Turn on the union's copy setting in Platform settings first.");
  const existing = await tx.unionAdministratorGrant.findUnique({ where: { userId }, select: { revokedAt: true } });
  const active = Boolean(existing && !existing.revokedAt);
  if (on === active) return { changed: false };
  if (on) {
    await tx.unionAdministratorGrant.upsert({
      where: { userId },
      create: { userId, grantedByUserId: actorUserId, grantedAt: now },
      update: { revokedAt: null, revokedByUserId: null, grantedByUserId: actorUserId, grantedAt: now },
    });
    // The role needs two-step sign-in (#2365, modules/access/mfa-rules.ts). A password-only
    // session that predates the grant must not carry it, so it ends here, the same way a system administrator
    // grant does; the next sign-in enrols. Your own sessions are kept (a system administrator already has two-step).
    if (userId !== actorUserId) {
      await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
    }
  } else {
    await tx.unionAdministratorGrant.update({
      where: { userId },
      data: { revokedAt: now, revokedByUserId: actorUserId },
    });
  }
  await writeAuditLog({
    actorUserId,
    action: on ? "UNION_ADMINISTRATOR_GRANTED" : "UNION_ADMINISTRATOR_REVOKED",
    entityType: "User",
    entityId: userId,
    summary: on ? "Made a staff account a Union Admin." : "Removed a staff account's Union Admin role.",
    metadata: { targetUserId: userId, at: now.toISOString() },
  }, tx);
  return { changed: true };
}
