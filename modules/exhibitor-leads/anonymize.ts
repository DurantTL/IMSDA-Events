import type { Prisma } from "@prisma/client";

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
 * Anonymizing a person (#127) also clears every contact card shared as them, or by an account linked to them or using
 * their email, inside the same transaction and before the person's email is cleared.
 */
export async function clearExhibitorLeadsForPerson(tx: Prisma.TransactionClient, personId: string, now = new Date()) {
  const person = await tx.person.findUnique({ where: { id: personId }, select: { normalizedEmail: true } });
  const matches: Prisma.ExhibitorLeadWhereInput[] = [{ personId }, { attendeeAccount: { is: { personLink: { is: { personId } } } } }];
  if (person?.normalizedEmail) matches.push({ attendeeAccount: { is: { email: person.normalizedEmail } } });
  // Their email also stops granting access to any exhibitor's leads.
  if (person?.normalizedEmail) await tx.exhibitorContact.deleteMany({ where: { email: person.normalizedEmail } });
  await tx.exhibitorLead.updateMany({ where: { OR: matches }, data: { ...CLEARED_LEAD_VALUES, withdrawnAt: now } });
}
