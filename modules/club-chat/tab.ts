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
  if (!(await prisma.clubChatMembership.count({ where: { accountId, removedAt: null, leftAt: null } }))) return false;
  const { clubChatEligibility } = await import("@/modules/club-chat/eligibility");
  return (await clubChatEligibility(accountId)).eligible;
}
