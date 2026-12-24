import type { Prisma } from "@prisma/client";
import { loadPersonIdentity } from "@/modules/people/person-tree";

/**
 * Personal-data removal: forgets the devices of every account tied to this person or a record merged with them, by the
 * account itself or by a club group membership that chose one of those records. Runs before the email is cleared. Kept
 * apart so the caller loads nothing else from club groups.
 */
export async function removeClubChatPushForPerson(tx: Prisma.TransactionClient, personId: string) {
  const identity = await loadPersonIdentity(tx, personId);
  await tx.clubChatPushSubscription.deleteMany({
    where: {
      OR: [
        { accountId: { in: identity.accountIds } },
        { account: { clubChatMemberships: { some: { personId: { in: identity.personIds } } } } },
      ],
    },
  });
}
