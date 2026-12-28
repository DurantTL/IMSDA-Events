import type { Prisma } from "@prisma/client";
import { matchPeopleByEmailAndName } from "@/modules/event-adults/repository";
import { loadPersonIdentity } from "@/modules/people/person-tree";
import { allAccountNames } from "@/modules/youth-accounts/roster-match";

/**
 * Unlinked accounts that community points would count as these people: the same email and any name the account has had
 * (modules/community/points.ts matches check-ins that way).
 */
async function accountsMatchedByPastName(tx: Prisma.TransactionClient, personIds: string[]) {
  const people = await tx.person.findMany({ where: { id: { in: personIds } }, select: { normalizedEmail: true } });
  const accounts = await tx.attendeeAccount.findMany({
    where: { personLink: { is: null }, email: { in: people.flatMap((person) => person.normalizedEmail ?? []) } },
    select: { id: true, email: true, firstName: true, lastName: true, displayName: true },
  });
  const names = await allAccountNames(tx, accounts);
  const matched = await matchPeopleByEmailAndName(tx, accounts.map((account) => ({ ...account, pastNames: names.get(account.id) })));
  return accounts.filter((account) => matched.get(account.id)?.some((id) => personIds.includes(id))).map((account) => account.id);
}

/**
 * Personal-data removal: deletes the poll votes of every account that is this person's (a shared address alone does not
 * count), the records that they were mentioned and their community points. Runs before the email is cleared.
 */
export async function removeCommunityVotesAndMentionsForPerson(tx: Prisma.TransactionClient, personId: string) {
  const { accountIds, personIds } = await loadPersonIdentity(tx, personId);
  const pointAccountIds = [...new Set([...accountIds, ...await accountsMatchedByPastName(tx, personIds)])];
  await tx.communityPollVote.deleteMany({ where: { accountId: { in: accountIds } } });
  await tx.communityMention.deleteMany({ where: { accountId: { in: accountIds } } });
  // Marked first: the mark stays, so nothing fills the points in again from posts that are still held.
  await tx.attendeeAccount.updateMany({ where: { id: { in: pointAccountIds } }, data: { communityPointsErasedAt: new Date(), showBadgesToMembers: false } });
  await tx.communityPointAward.deleteMany({ where: { accountId: { in: pointAccountIds } } });
}
