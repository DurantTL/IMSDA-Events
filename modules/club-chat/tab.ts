import "server-only";

import { getPrisma } from "@/lib/prisma";

/**
 * Whether the account menu shows the Groups link: switched on, and there is something on the page for this account (a
 * group they are eligible for, a group they may ask to join, or a decline or removal to tell them about). Kept apart so
 * the account layout loads the rest of the module only while the feature is on.
 */
export async function hasClubChatTab(accountId: string) {
  const prisma = getPrisma();
  const settings = await prisma.platformSettings.findUnique({ where: { id: "platform" }, select: { clubChatEnabled: true } });
  if (settings?.clubChatEnabled !== true) return false;
  const memberships = await prisma.clubChatMembership.findMany({ where: { accountId, removedAt: null, leftAt: null }, select: { personId: true, accountEmail: true, group: { select: { ministry: true, teensAllowed: true } } } });
  if (memberships.length > 0) {
    const { clubChatEligibility } = await import("@/modules/club-chat/eligibility");
    for (const membership of memberships) {
      if ((await clubChatEligibility(accountId, { ...membership, ministry: membership.group.ministry, teensAllowed: membership.group.teensAllowed })).eligible) return true;
    }
  }
  const { hasClubChatNoticeOrRequest } = await import("@/modules/club-chat/requests");
  return hasClubChatNoticeOrRequest(accountId);
}
