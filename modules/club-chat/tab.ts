import "server-only";

import { getPrisma } from "@/lib/prisma";

/**
 * Whether the account menu shows the Groups link: switched on, in a group, and eligible. Kept apart so the account
 * layout loads the rest of the module only for someone who is in a group.
 */
export async function hasClubChatTab(accountId: string) {
  const prisma = getPrisma();
  const settings = await prisma.platformSettings.findUnique({ where: { id: "platform" }, select: { clubChatEnabled: true } });
  if (settings?.clubChatEnabled !== true) return false;
  const memberships = await prisma.clubChatMembership.findMany({ where: { accountId, removedAt: null, leftAt: null }, select: { personId: true } });
  if (memberships.length === 0) return false;
  const { clubChatEligibility } = await import("@/modules/club-chat/eligibility");
  for (const personId of new Set(memberships.map((membership) => membership.personId))) {
    if ((await clubChatEligibility(accountId, personId)).eligible) return true;
  }
  return false;
}
