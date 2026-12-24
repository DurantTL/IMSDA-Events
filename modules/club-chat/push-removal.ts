import type { Prisma } from "@prisma/client";

/**
 * Personal-data removal: forgets the devices of any account tied to this person, by its link or by a club group
 * membership that chose the person. Kept apart so the caller loads nothing else from club groups.
 */
export async function removeClubChatPushForPerson(tx: Prisma.TransactionClient, personId: string) {
  await tx.clubChatPushSubscription.deleteMany({
    where: { account: { OR: [{ personLink: { is: { personId } } }, { clubChatMemberships: { some: { personId } } }] } },
  });
}
