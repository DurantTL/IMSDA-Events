import type { Prisma } from "@prisma/client";

/**
 * Anonymizing a person (#127) takes them out of networking in the same transaction, before their email is cleared:
 * profiles deleted (a staff removal keeps its blank row), meetings cancelled, and the names and words of any report
 * they made or that is about them cleared. Blocks stay, so nobody is unblocked by it.
 */
export async function clearNetworkingForPerson(tx: Prisma.TransactionClient, personId: string) {
  const person = await tx.person.findUnique({ where: { id: personId }, select: { normalizedEmail: true } });
  const accounts = await tx.attendeeAccount.findMany({
    where: { OR: [{ personLink: { is: { personId } } }, ...(person?.normalizedEmail ? [{ email: person.normalizedEmail }] : [])] },
    select: { id: true },
  });
  const profiles = await tx.networkingProfile.findMany({
    where: { OR: [{ personId }, { attendeeAccountId: { in: accounts.map((account) => account.id) } }] },
    select: { attendeeAccountId: true },
  });
  const accountIds = [...new Set([...accounts.map((account) => account.id), ...profiles.map((profile) => profile.attendeeAccountId)])];
  await tx.networkingMeeting.updateMany({
    where: { status: { in: ["PENDING", "ACCEPTED"] }, OR: [{ requesterAccountId: { in: accountIds } }, { inviteeAccountId: { in: accountIds } }] },
    data: { status: "CANCELLED" },
  });
  await tx.networkingProfile.deleteMany({ where: { removedAt: null, OR: [{ personId }, { attendeeAccountId: { in: accountIds } }] } });
  await tx.networkingReport.updateMany({
    where: { OR: [{ reportedPersonId: personId }, { reporterAccountId: { in: accountIds } }, { reportedAccountId: { in: accountIds } }] },
    data: { reporterName: "", reportedName: "", reason: "" },
  });
}
