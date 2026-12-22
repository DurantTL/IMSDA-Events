import type { Prisma } from "@prisma/client";
import { lockNetworkingAccounts } from "@/modules/networking/locks";
import { loadPersonIdentity } from "@/modules/people/person-tree";

/**
 * Anonymizing a person (#127) takes them out of networking in the same transaction, before their email is cleared:
 * profiles deleted (a staff removal keeps its blank row), meetings cancelled, their names cleared from meetings, and
 * the names and words of any report they made or that is about them cleared. Blocks stay, so nobody is unblocked by it.
 */
export async function clearNetworkingForPerson(tx: Prisma.TransactionClient, personId: string) {
  const identity = await loadPersonIdentity(tx, personId);
  const profiles = await tx.networkingProfile.findMany({
    where: { OR: [{ personId: { in: identity.personIds } }, { attendeeAccountId: { in: identity.accountIds } }] },
    select: { attendeeAccountId: true },
  });
  const accountIds = [...new Set([...identity.accountIds, ...profiles.map((profile) => profile.attendeeAccountId)])];
  // The same locks a join or a request takes, so neither can land beside this.
  await lockNetworkingAccounts(tx, accountIds);
  await tx.networkingMeeting.updateMany({ where: { requesterAccountId: { in: accountIds } }, data: { requesterName: "" } });
  await tx.networkingMeeting.updateMany({ where: { inviteeAccountId: { in: accountIds } }, data: { inviteeName: "" } });
  await tx.networkingMeeting.updateMany({
    where: { status: { in: ["PENDING", "ACCEPTED"] }, OR: [{ requesterAccountId: { in: accountIds } }, { inviteeAccountId: { in: accountIds } }] },
    data: { status: "CANCELLED" },
  });
  await tx.networkingProfile.deleteMany({ where: { removedAt: null, OR: [{ personId: { in: identity.personIds } }, { attendeeAccountId: { in: accountIds } }] } });
  await tx.networkingReport.updateMany({
    where: { OR: [{ reportedPersonId: { in: identity.personIds } }, { reporterAccountId: { in: accountIds } }, { reportedAccountId: { in: accountIds } }] },
    data: { reporterName: "", reportedName: "", reason: "" },
  });
}
