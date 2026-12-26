import "server-only";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { clubYearFor } from "@/modules/club-rosters/domain";
import type { CopiedAdult } from "@/modules/support/problem-report-copy-content";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { isMinorYouth } from "@/modules/youth-accounts/gate";
import { matchedMinorRows } from "@/modules/youth-accounts/roster-match";

/**
 * Whether a support request came from someone under 18, and who else gets the reply. It reads the youth account and the
 * club rosters whether or not youth accounts are switched on, and only ever adds an adult to an email.
 */

export type SupportYouth = { name: string; adults: { email: string; relation: CopiedAdult }[] };

/** At most two parents, or two directors, get the copy. */
const MAX_ADULTS = 2;

type Found = { name: string; parentEmail: string | null; personId: string | null; organizationIds: string[] };

async function fromAccount(accountId: string, now: Date): Promise<{ youth: Found | null; email: string } | null> {
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findUnique({
    where: { id: accountId },
    select: {
      id: true, email: true, displayName: true, firstName: true, lastName: true, youthMatchClearedAt: true,
      linkedUser: { select: { id: true } },
      youthAccount: { select: { sealedBirthDate: true, parentEmail: true, personId: true, organizationId: true } },
    },
  });
  if (!account) return null;
  const own = account.youthAccount;
  if (own) {
    const youth = isMinorYouth(own, now)
      ? { name: account.displayName, parentEmail: own.parentEmail, personId: own.personId, organizationIds: own.organizationId ? [own.organizationId] : [] }
      : null;
    return { youth, email: account.email };
  }
  // Staff, and accounts staff said are not the roster child, are adults.
  if (account.linkedUser || account.youthMatchClearedAt) return { youth: null, email: account.email };
  const rows = await matchedMinorRows(prisma, account, now);
  return {
    youth: rows.length === 0 ? null : { name: account.displayName, parentEmail: null, personId: rows[0]!.personId, organizationIds: rows.map((row) => row.organizationId) },
    email: account.email,
  };
}

/** Signed out: the typed address is a youth account's, or a youth's own roster address and no parent's. */
async function fromEmail(email: string, now: Date): Promise<Found | null> {
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } });
  if (account) {
    const found = await fromAccount(account.id, now);
    if (found?.youth) return found.youth;
  }
  const rows = await prisma.clubRosterMember.findMany({
    where: { status: "ACTIVE", clubYear: clubYearFor(now), attendeeType: "YOUTH", contact: { is: { email: { equals: email, mode: "insensitive" } } } },
    select: { personId: true, organizationId: true, person: { select: { firstName: true, lastName: true } }, parents: { select: { email: true } }, guardians: { select: { email: true } } },
  });
  const address = canonicalEmail(email);
  const children = rows.filter((row) => ![...row.parents, ...row.guardians].some((contact) => contact.email && canonicalEmail(contact.email) === address));
  if (children.length === 0) return null;
  const person = children[0]!.person;
  return { name: person ? formatPersonName(person) : "A young person", parentEmail: null, personId: children[0]!.personId, organizationIds: children.map((row) => row.organizationId) };
}

/** A parent's address from the youth account, else from the roster, else the club's director. */
async function adultsFor(youth: Found, childEmails: string[], now: Date): Promise<SupportYouth["adults"]> {
  const prisma = getPrisma();
  const taken = new Set(childEmails.map(canonicalEmail));
  const pick = (emails: (string | null | undefined)[], relation: CopiedAdult) => {
    const usable = emails.flatMap((email) => (email?.includes("@") && !taken.has(canonicalEmail(email)) ? [email.trim().toLowerCase()] : []));
    return [...new Set(usable)].slice(0, MAX_ADULTS).map((email) => ({ email, relation }));
  };
  const account = pick([youth.parentEmail], "parent");
  if (account.length > 0) return account;
  const rows = youth.personId
    ? await prisma.clubRosterMember.findMany({
      where: { personId: youth.personId, status: "ACTIVE" },
      orderBy: { createdAt: "desc" },
      select: { organizationId: true, parents: { select: { email: true } }, guardians: { select: { email: true } } },
    })
    : [];
  for (const contacts of [rows.flatMap((row) => row.parents), rows.flatMap((row) => row.guardians)]) {
    const found = pick(contacts.map((contact) => contact.email), "parent");
    if (found.length > 0) return found;
  }
  const organizationIds = [...new Set([...youth.organizationIds, ...rows.map((row) => row.organizationId)])];
  const grants = await prisma.clubDirectorGrant.findMany({
    where: {
      organizationId: { in: organizationIds },
      role: "DIRECTOR",
      revokedAt: null,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      attendeeAccount: { status: "ACTIVE", disabledAt: null },
    },
    select: { attendeeAccount: { select: { email: true } } },
  });
  return pick(grants.map((grant) => grant.attendeeAccount.email), "director");
}

/** Null for an adult or someone nothing on file says is under 18. Throws when the records cannot be read. */
export async function findSupportYouth(sender: { accountId: string | null; email: string | null }, now = new Date()): Promise<SupportYouth | null> {
  let youth: Found | null = null;
  const childEmails = sender.email ? [sender.email] : [];
  if (sender.accountId) {
    const found = await fromAccount(sender.accountId, now);
    if (!found) return null;
    youth = found.youth;
    childEmails.push(found.email);
  } else if (sender.email) {
    youth = await fromEmail(sender.email, now);
  }
  if (!youth) return null;
  // A typed address counts as the child's unless it is the parent the account already names.
  const parent = youth.parentEmail ? canonicalEmail(youth.parentEmail) : null;
  const own = childEmails.filter((email) => canonicalEmail(email) !== parent);
  return { name: youth.name, adults: await adultsFor(youth, own, now) };
}
