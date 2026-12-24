import "server-only";

import type { ClubKind } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { hasAcceptedAgreement } from "@/modules/club-chat/agreement";
import { TEEN_GROUP_MIN_MEMBERS } from "@/modules/club-chat/domain";
import { clubChatEligibility } from "@/modules/club-chat/eligibility";
import { isMinorYouth } from "@/modules/youth-accounts/gate";

/** The members of a group who are youth accounts under 18, whether or not they can use it today. */
export async function teenMemberIds(groupId: string, now = new Date()) {
  const rows = await getPrisma().clubChatMembership.findMany({
    where: { groupId, removedAt: null, leftAt: null, account: { youthAccount: { isNot: null } } },
    select: { accountId: true, account: { select: { youthAccount: { select: { sealedBirthDate: true } } } } },
  });
  return new Set(rows.filter((row) => isMinorYouth(row.account.youthAccount, now)).map((row) => row.accountId));
}

/**
 * Whether anyone may post in a group with a member under 18: at least three members who can use it now (eligible, and
 * the agreement accepted). So no thread is ever one adult and one teen, and a director alone with a teen is not enough.
 */
export async function hasEnoughMembersForTeens(groupId: string, ministry: ClubKind, now = new Date()) {
  const members = await getPrisma().clubChatMembership.findMany({
    where: { groupId, removedAt: null, leftAt: null },
    select: { accountId: true, personId: true, accountEmail: true },
  });
  let count = 0;
  for (const member of members) {
    const approval = { personId: member.personId, accountEmail: member.accountEmail, ministry, teensAllowed: true };
    if ((await clubChatEligibility(member.accountId, approval, now)).eligible && await hasAcceptedAgreement(member.accountId)) count += 1;
    if (count >= TEEN_GROUP_MIN_MEMBERS) return true;
  }
  return false;
}
