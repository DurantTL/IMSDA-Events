import "server-only";

import { getPrisma } from "@/lib/prisma";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { canonicalEmail, isYouthMinor } from "@/modules/youth-accounts/domain";
import { youthAccountsEnabled } from "@/modules/youth-accounts/gate";

/**
 * An ordinary account that belongs to someone under 18 on a club roster takes the youth limits. It matches only when the
 * name is the roster member's own name and either the address is that member's own contact address or staff linked the
 * account to that person. A parent or guardian address, any club, coordinator, instructor or staff role, and a staff
 * "not this child" all keep an account out. Only while youth accounts are switched on.
 */

export type MatchAccount = { id: string; email: string; displayName: string; firstName?: string | null; lastName?: string | null };

const letters = (value: string) => value.normalize("NFKD").toLowerCase().replace(/[^\p{Letter}]/gu, "");

const memberSelect = {
  sealedBirthDate: true,
  person: { select: { firstName: true, lastName: true, attendeeAccountLinks: { select: { accountId: true } } } },
  contact: { select: { email: true } },
  parents: { select: { email: true } },
  guardians: { select: { email: true } },
  organization: { select: { name: true } },
} as const;

type Member = {
  sealedBirthDate: string | null;
  person: { firstName: string; lastName: string; attendeeAccountLinks: { accountId: string }[] } | null;
  contact: { email: string } | null;
  parents: { email: string }[];
  guardians: { email: string }[];
  organization: { name: string };
};

export function rosterMemberMatches(member: Member, account: MatchAccount, now: Date) {
  const person = member.person;
  if (!person || !isYouthMinor(openBirthDateOrNull(member.sealedBirthDate), now)) return false;
  const address = canonicalEmail(account.email);
  const own = Boolean(member.contact?.email) && canonicalEmail(member.contact!.email) === address;
  if (!own && !person.attendeeAccountLinks.some((link) => link.accountId === account.id)) return false;
  if ([...member.parents, ...member.guardians].some((contact) => contact.email && canonicalEmail(contact.email) === address)) return false;
  const name = letters(`${person.firstName} ${person.lastName}`);
  return name !== "" && [account.displayName, `${account.firstName ?? ""} ${account.lastName ?? ""}`].some((value) => letters(value) === name);
}

const youthRosterWhere = (now: Date) => ({ clubYear: clubYearFor(now), status: "ACTIVE", attendeeType: "YOUTH" }) as const;

/** Accounts a role, a youth record or a staff decision already settles; the rest can be matched. */
const matchableWhere = {
  youthAccount: { is: null },
  youthMatchClearedAt: null,
  linkedUser: { is: null },
  clubDirectorGrants: { none: { revokedAt: null } },
  areaCoordinatorGrant: { is: null },
  honorInstructorRoles: { none: {} },
} as const;

export async function isRosterMatchedMinor(account: MatchAccount, now = new Date()) {
  if (!(await youthAccountsEnabled())) return false;
  const prisma = getPrisma();
  const members = await prisma.clubRosterMember.findMany({
    where: {
      ...youthRosterWhere(now),
      OR: [
        { contact: { is: { email: { equals: account.email, mode: "insensitive" } } } },
        { person: { is: { attendeeAccountLinks: { some: { accountId: account.id } } } } },
      ],
    },
    select: memberSelect,
  });
  if (!members.some((member) => rosterMemberMatches(member, account, now))) return false;
  return Boolean(await prisma.attendeeAccount.findFirst({ where: { id: account.id, ...matchableWhere }, select: { id: true } }));
}

export type MatchedAccountRow = { accountId: string; name: string; email: string; clubName: string };

/** Every account the limits apply to by roster match, for the system administrator who can clear a wrong one. */
export async function listRosterMatchedAccounts(now = new Date()): Promise<MatchedAccountRow[]> {
  if (!(await youthAccountsEnabled())) return [];
  const prisma = getPrisma();
  const members = await prisma.clubRosterMember.findMany({
    where: {
      ...youthRosterWhere(now),
      OR: [{ contact: { is: { email: { not: "" } } } }, { person: { is: { attendeeAccountLinks: { some: {} } } } }],
    },
    select: memberSelect,
  });
  if (members.length === 0) return [];
  const emails = members.flatMap((member) => (member.contact?.email ? [member.contact.email.trim().toLowerCase()] : []));
  const linked = members.flatMap((member) => member.person?.attendeeAccountLinks.map((link) => link.accountId) ?? []);
  const accounts = await prisma.attendeeAccount.findMany({
    where: { ...matchableWhere, OR: [{ email: { in: emails } }, { id: { in: linked } }] },
    select: { id: true, email: true, displayName: true, firstName: true, lastName: true },
  });
  return accounts.flatMap((account) => {
    const member = members.find((row) => rosterMemberMatches(row, account, now));
    return member ? [{ accountId: account.id, name: account.displayName, email: account.email, clubName: member.organization.name }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}
