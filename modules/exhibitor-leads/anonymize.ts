import type { Prisma } from "@prisma/client";
import { lockExhibitorShareAccounts } from "@/modules/exhibitor-leads/locks";
import { loadPersonIdentity } from "@/modules/people/person-tree";

/** What a withdrawn or anonymized share keeps: nothing. Withdrawal and anonymization clear the same fields. */
export const CLEARED_LEAD_VALUES = {
  sharedName: null,
  sharedEmail: null,
  sharedPhone: null,
  sharedChurch: null,
  followUpNote: null,
  followUpStatus: "NEW",
} as const;

/**
 * Anonymizing a person (#127) also clears every contact card shared as them or any record merged with them, or by an
 * account linked to them or using their email, inside the same transaction and before the person's email is cleared.
 */
export async function clearExhibitorLeadsForPerson(tx: Prisma.TransactionClient, personId: string, now = new Date()) {
  const identity = await loadPersonIdentity(tx, personId);
  const theirs: Prisma.ExhibitorLeadWhereInput = { OR: [{ personId: { in: identity.personIds } }, { attendeeAccountId: { in: identity.accountIds } }] };
  // The same lock a share takes, so none can land beside this.
  await lockExhibitorShareAccounts(tx, identity.accountIds);
  // Their emails also stop granting access to any exhibitor's leads.
  await tx.exhibitorContact.deleteMany({ where: { email: { in: identity.emails } } });
  // An earlier withdrawal keeps its own time.
  await tx.exhibitorLead.updateMany({ where: { ...theirs, withdrawnAt: null }, data: { withdrawnAt: now } });
  await tx.exhibitorLead.updateMany({ where: theirs, data: { ...CLEARED_LEAD_VALUES } });
}
