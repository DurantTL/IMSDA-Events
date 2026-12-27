import type { Prisma } from "@prisma/client";
import { loadPersonIdentity } from "@/modules/people/person-tree";

/**
 * Personal-data removal: deletes the poll votes of every account that is this person's (a shared address alone does not
 * count) and the records that they were mentioned. Runs before the email is cleared.
 */
export async function removeCommunityVotesAndMentionsForPerson(tx: Prisma.TransactionClient, personId: string) {
  const { accountIds } = await loadPersonIdentity(tx, personId);
  await tx.communityPollVote.deleteMany({ where: { accountId: { in: accountIds } } });
  await tx.communityMention.deleteMany({ where: { accountId: { in: accountIds } } });
}
