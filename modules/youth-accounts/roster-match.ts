import "server-only";

import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { canonicalEmail, isYouthMinor } from "@/modules/youth-accounts/domain";
import { isMinorYouthAccountId, youthAccountsEnabled } from "@/modules/youth-accounts/gate";

/**
 * An ordinary account that belongs to someone under 18 on a club roster takes the youth limits. It matches only when a
 * name the account has had is the roster member's name and either the address is that member's own contact address or
 * staff linked the account to that person. A parent or guardian address, a current club, coordinator, instructor or staff
 * role, and a staff "not this child" all keep an account out. Only while youth accounts are switched on.
 */

export type MatchAccount = { id: string; email: string; displayName: string; firstName?: string | null; lastName?: string | null };

type NameChange = { field: string; oldValue: string | null };
type Client = Prisma.TransactionClient;

const letters = (value: string) => value.normalize("NFKD").toLowerCase().replace(/[^\p{Letter}]/gu, "");
const nameFields = ["firstName", "lastName", "displayName"];

/** Every name the account has gone by: editing the profile does not end a match. */
export function accountNames(account: MatchAccount, history: NameChange[]) {
  const values = (field: "firstName" | "lastName" | "displayName") =>
    [account[field], ...history.filter((change) => change.field === field).map((change) => change.oldValue)].filter((value): value is string => Boolean(value));
  const full = values("firstName").flatMap((firstName) => values("lastName").map((lastName) => formatPersonName({ firstName, lastName })));
  return [...values("displayName"), ...full];
}

const memberSelect = {
  clubYear: true,
  organizationId: true,
  personId: true,
  attendeeType: true,
  sealedBirthDate: true,
  person: { select: { firstName: true, lastName: true, attendeeAccountLinks: { select: { accountId: true } } } },
  contact: { select: { email: true } },
  parents: { select: { email: true } },
  guardians: { select: { email: true } },
  organization: { select: { name: true } },
} as const;

type Member = {
  clubYear: string;
  organizationId: string;
  personId: string | null;
  attendeeType: string;
  sealedBirthDate: string | null;
  person: { firstName: string; lastName: string; attendeeAccountLinks: { accountId: string }[] } | null;
  contact: { email: string } | null;
  parents: { email: string }[];
  guardians: { email: string }[];
  organization: { name: string };
};

/** Under 18 by the roster. A youth with no readable birth date counts; anyone else needs a date that shows it. */
export function memberIsMinor(member: Omit<Member, "organizationId">, now: Date) {
  let birthDate: string | null = null;
  try {
    birthDate = openBirthDateOrNull(member.sealedBirthDate);
  } catch (error) {
    logError("A roster birth date could not be read for account matching", error);
  }
  if (!birthDate) return member.attendeeType === "YOUTH";
  return isYouthMinor(birthDate, now);
}

export function rosterMemberMatches(member: Omit<Member, "organizationId">, account: MatchAccount, now: Date, history: NameChange[] = []) {
  const person = member.person;
  if (!person) return false;
  const address = canonicalEmail(account.email);
  const own = Boolean(member.contact?.email) && canonicalEmail(member.contact!.email) === address;
  if (!own && !person.attendeeAccountLinks.some((link) => link.accountId === account.id)) return false;
  if ([...member.parents, ...member.guardians].some((contact) => contact.email && canonicalEmail(contact.email) === address)) return false;
  const name = letters(formatPersonName(person));
  if (name === "" || !accountNames(account, history).some((value) => letters(value) === name)) return false;
  // Last, so a birth date is only opened for the person the account already points at.
  return memberIsMinor(member, now);
}

/** This club year and the one before, so nobody drops off while directors carry rosters forward. */
export function rosterWhere(now: Date) {
  const lastYear = new Date(now);
  lastYear.setUTCFullYear(lastYear.getUTCFullYear() - 1);
  return { clubYear: { in: [clubYearFor(now), clubYearFor(lastYear)] }, status: "ACTIVE" as const };
}

/** Last year's row stands in only until the person has one for this year, so this year's correction wins. */
function latestRows(members: Member[], now: Date) {
  const current = new Set(members.filter((member) => member.clubYear === clubYearFor(now)).map((member) => member.personId));
  return members.filter((member) => member.clubYear === clubYearFor(now) || !current.has(member.personId));
}

/** Accounts a current role, a youth record or a staff decision already settles; the rest can be matched. */
export function matchableWhere(now: Date) {
  return {
    youthAccount: { is: null },
    youthMatchClearedAt: null,
    linkedUser: { is: null },
    clubDirectorGrants: { none: { revokedAt: null, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] } },
    NOT: { areaCoordinatorGrant: { is: { revokedAt: null } } },
    honorInstructorRoles: { none: { revokedAt: null } },
  } satisfies Prisma.AttendeeAccountWhereInput;
}

const accountSelect = { id: true, email: true, displayName: true, firstName: true, lastName: true } as const;

async function nameHistory(client: Client, accountIds: string[]) {
  return client.attendeeProfileChange.findMany({
    where: { accountId: { in: accountIds }, field: { in: nameFields } },
    select: { accountId: true, field: true, oldValue: true },
  });
}

/** Every name each account has gone by, in one query. */
export async function allAccountNames(client: Client, accounts: MatchAccount[]) {
  if (accounts.length === 0) return new Map<string, string[]>();
  const history = await nameHistory(client, accounts.map((account) => account.id));
  return new Map(accounts.map((account) => [account.id, accountNames(account, history.filter((change) => change.accountId === account.id))]));
}

/** The last one, two or three words of each name: what a roster last name could be. */
function lastNameGuesses(names: string[]) {
  return [...new Set(names.flatMap((name) => {
    const words = name.trim().split(/\s+/);
    return words.map((_, index) => words.slice(index).join(" ")).slice(-3);
  }).filter(Boolean))];
}

/** The under-18 roster places this account matches, whether or not youth accounts are switched on. */
export async function matchedMinorRows(client: Client, account: MatchAccount, now: Date) {
  const history = await nameHistory(client, [account.id]);
  // By last name as well as address: a "+tag" or Gmail dots must not hide the roster address from the query.
  const members = await client.clubRosterMember.findMany({
    where: {
      ...rosterWhere(now),
      OR: [
        { contact: { is: { email: { equals: account.email, mode: "insensitive" } } } },
        { person: { is: { attendeeAccountLinks: { some: { accountId: account.id } } } } },
        { person: { is: { lastName: { in: lastNameGuesses(accountNames(account, history)), mode: "insensitive" } } } },
      ],
    },
    select: memberSelect,
  });
  return latestRows(members, now).filter((member) => rosterMemberMatches(member, account, now, history));
}

/**
 * Of these accounts, those that match an under-18 roster place, whether or not youth accounts are switched on. The same
 * rule as `matchedMinorRows`, for many accounts in a fixed number of queries; a current role, youth record or staff
 * decision keeps an account out.
 */
export async function rosterMatchedMinorAccountIds(client: Client, accounts: MatchAccount[], now: Date) {
  const result = new Set<string>();
  if (accounts.length === 0) return result;
  const matchable = new Set((await client.attendeeAccount.findMany({
    where: { ...matchableWhere(now), id: { in: accounts.map((account) => account.id) } },
    select: { id: true },
  })).map((row) => row.id));
  const candidates = accounts.filter((account) => matchable.has(account.id));
  if (candidates.length === 0) return result;
  const history = await nameHistory(client, candidates.map((account) => account.id));
  const wanted = candidates.map((account) => {
    const own = history.filter((change) => change.accountId === account.id);
    return { account, own, lastNames: lastNameGuesses(accountNames(account, own)) };
  });
  const members = await client.clubRosterMember.findMany({
    where: {
      ...rosterWhere(now),
      OR: [
        { contact: { is: { email: { in: wanted.map((item) => item.account.email), mode: "insensitive" } } } },
        { person: { is: { attendeeAccountLinks: { some: { accountId: { in: wanted.map((item) => item.account.id) } } } } } },
        { person: { is: { lastName: { in: [...new Set(wanted.flatMap((item) => item.lastNames))], mode: "insensitive" } } } },
      ],
    },
    select: memberSelect,
  });
  for (const { account, own, lastNames } of wanted) {
    const address = account.email.toLowerCase();
    const names = new Set(lastNames.map((name) => name.toLowerCase()));
    // The rows this account's own query would find, so this year's row wins over last year's in the same way.
    const found = members.filter((member) => member.contact?.email.toLowerCase() === address
      || member.person?.attendeeAccountLinks.some((link) => link.accountId === account.id)
      || (member.person && names.has(member.person.lastName.toLowerCase())));
    if (latestRows(found, now).some((member) => rosterMemberMatches(member, account, now, own))) result.add(account.id);
  }
  return result;
}

async function matches(client: Client, account: MatchAccount, now: Date) {
  return (await matchedMinorRows(client, account, now)).length > 0;
}

export async function isRosterMatchedMinor(account: MatchAccount, now = new Date()) {
  if (!(await youthAccountsEnabled())) return false;
  const client = getPrisma();
  if (!(await matches(client, account, now))) return false;
  return Boolean(await client.attendeeAccount.findFirst({ where: { id: account.id, ...matchableWhere(now) }, select: { id: true } }));
}

/** For the places that give a role: an under-18 youth account, or an account matched to an under-18. */
export async function isYouthLimitedAccountId(client: Client, accountId: string, now = new Date()) {
  if (await isMinorYouthAccountId(client, accountId, now)) return true;
  if (!(await youthAccountsEnabled())) return false;
  const account = await client.attendeeAccount.findFirst({ where: { id: accountId, ...matchableWhere(now) }, select: accountSelect });
  return account ? matches(client, account, now) : false;
}

export type MatchedAccountRow = { accountId: string; name: string; email: string; clubName: string };

/** Every account the limits apply to by roster match, for the system administrator who can clear a wrong one. */
export async function listRosterMatchedAccounts(now = new Date()): Promise<MatchedAccountRow[]> {
  if (!(await youthAccountsEnabled())) return [];
  const prisma = getPrisma();
  const rows = await prisma.clubRosterMember.findMany({
    where: {
      ...rosterWhere(now),
      OR: [{ contact: { is: { email: { not: "" } } } }, { person: { is: { attendeeAccountLinks: { some: {} } } } }],
    },
    select: memberSelect,
  });
  const members = latestRows(rows, now);
  if (members.length === 0) return [];
  // Indexed by address and linked account, so each account is compared only with the members that could be it.
  const byKey = new Map<string, Member[]>();
  const index = (key: string, member: Member) => byKey.set(key, [...(byKey.get(key) ?? []), member]);
  for (const member of members) {
    if (member.contact?.email) index(canonicalEmail(member.contact.email), member);
    for (const link of member.person?.attendeeAccountLinks ?? []) index(link.accountId, member);
  }
  // Compared here, not in the query: a "+tag" or Gmail dots differ from the roster address as written.
  const addresses = await prisma.attendeeAccount.findMany({ where: matchableWhere(now), select: { id: true, email: true } });
  const ids = addresses.filter((account) => byKey.has(canonicalEmail(account.email)) || byKey.has(account.id)).map((account) => account.id);
  if (ids.length === 0) return [];
  const accounts = await prisma.attendeeAccount.findMany({ where: { id: { in: ids } }, select: accountSelect });
  if (accounts.length === 0) return [];
  const history = await nameHistory(prisma, accounts.map((account) => account.id));
  return accounts.flatMap((account) => {
    const candidates = [...(byKey.get(canonicalEmail(account.email)) ?? []), ...(byKey.get(account.id) ?? [])];
    const own = history.filter((change) => change.accountId === account.id);
    const member = candidates.find((row) => rosterMemberMatches(row, account, now, own));
    return member ? [{ accountId: account.id, name: account.displayName, email: account.email, clubName: member.organization.name }] : [];
  }).sort((a, b) => a.name.localeCompare(b.name));
}
