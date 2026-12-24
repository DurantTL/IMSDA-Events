import type { Prisma, PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";

/**
 * The one rule for "is this an active Union Admin" (#2365): the grant is not revoked AND this copy is marked as a union's
 * copy in Platform settings. Every gate asks here (most through `modules/access/club-event-access.ts`); nothing else
 * reads the grant to decide access. On a copy that is not a union's, a grant row has no effect. Everything is read from
 * the database on each call, never cached, so a revoke or the switch takes effect on the next request.
 */
type Client = Prisma.TransactionClient | PrismaClient;

/** Whether this copy is marked as a union's copy. */
export async function isUnionCopy(client: Client = getPrisma()): Promise<boolean> {
  const row = await client.platformSettings.findUnique({ where: { id: "platform" }, select: { unionCopyEnabled: true } });
  return row?.unionCopyEnabled === true;
}

/** For a caller that already read the grant with the user: the setting is read only when the grant is not revoked. */
export async function unionAdministratorFromGrant(grant: { revokedAt: Date | null } | null | undefined, client: Client = getPrisma()): Promise<boolean> {
  if (!grant || grant.revokedAt) return false;
  return isUnionCopy(client);
}

/** Whether this staff user is an active Union Admin on a union's copy. */
export async function hasActiveUnionAdministratorGrant(userId: string, client: Client = getPrisma()): Promise<boolean> {
  const grant = await client.unionAdministratorGrant.findFirst({ where: { userId, revokedAt: null }, select: { id: true } });
  return grant ? isUnionCopy(client) : false;
}

/**
 * Whether an Event Admin assignment alone opens club forms' sensitive answers for this person (#2365). Not on a union's
 * copy, and not for anyone who has ever held a Union Admin grant, removed or not: there only system administrators and
 * people with their own Clubs Administrator grant read them. A copy that is not a union's, and a person with no grant
 * row, are unaffected.
 */
export async function eventAdminOpensClubFormAnswers(userId: string, client: Client = getPrisma()): Promise<boolean> {
  if (await isUnionCopy(client)) return false;
  const grant = await client.unionAdministratorGrant.findUnique({ where: { userId }, select: { id: true } });
  return !grant;
}
