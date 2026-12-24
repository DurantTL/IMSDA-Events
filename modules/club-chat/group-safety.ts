import "server-only";

import type { ClubKind, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { hasAcceptedAgreement } from "@/modules/club-chat/agreement";
import { TEEN_GROUP_MIN_MEMBERS } from "@/modules/club-chat/domain";
import { clubChatEligibility } from "@/modules/club-chat/eligibility";
import { isMinorYouth } from "@/modules/youth-accounts/gate";

/** The members of a group who are youth accounts under 18, whether or not they can use it today. */
export async function teenMemberIds(groupId: string, now = new Date(), client: Pick<Prisma.TransactionClient, "clubChatMembership"> = getPrisma()) {
  const rows = await client.clubChatMembership.findMany({
    where: { groupId, removedAt: null, leftAt: null, account: { youthAccount: { isNot: null } } },
    select: { accountId: true, account: { select: { youthAccount: { select: { sealedBirthDate: true } } } } },
  });
  return new Set(rows.filter((row) => isMinorYouth(row.account.youthAccount, now)).map((row) => row.accountId));
}

/**
 * The memberships that open posting in a group with a member under 18: three who can use it now (eligible, and the
 * agreement accepted), at least one of them an adult. Null when there are not enough. So no thread is ever one adult and
 * one teen, or teens alone.
 */
export async function membersForTeens(groupId: string, ministry: ClubKind, teenIds: ReadonlySet<string>, now = new Date()) {
  const members = await getPrisma().clubChatMembership.findMany({
    where: { groupId, removedAt: null, leftAt: null },
    select: { id: true, accountId: true, personId: true, accountEmail: true },
  });
  // Adults first, so the search ends early.
  members.sort((a, b) => Number(teenIds.has(a.accountId)) - Number(teenIds.has(b.accountId)));
  const found: string[] = [];
  let adults = 0;
  for (const member of members) {
    const approval = { personId: member.personId, accountEmail: member.accountEmail, ministry, teensAllowed: true };
    if (!(await clubChatEligibility(member.accountId, approval, now)).eligible || !(await hasAcceptedAgreement(member.accountId))) continue;
    found.push(member.id);
    if (!teenIds.has(member.accountId)) adults += 1;
    if (found.length >= TEEN_GROUP_MIN_MEMBERS && adults > 0) return found;
    // No adult among those left.
    if (adults === 0 && teenIds.has(member.accountId)) return null;
  }
  return null;
}

/** Takes the group's row, so a post and a change of members never pass each other. */
export async function lockChatGroup(tx: Prisma.TransactionClient, groupId: string) {
  await tx.clubChatGroup.updateMany({ where: { id: groupId }, data: { updatedAt: new Date() } });
}
