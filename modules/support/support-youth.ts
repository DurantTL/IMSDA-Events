import "server-only";

import { getPrisma } from "@/lib/prisma";
import { clubYearFor } from "@/modules/club-rosters/domain";
import type { CopiedAdult } from "@/modules/support/problem-report-copy-content";
import { canonicalEmail } from "@/modules/youth-accounts/domain";
import { isMinorYouth } from "@/modules/youth-accounts/gate";
import { matchableWhere, matchedMinorRows, memberIsMinor, rosterWhere } from "@/modules/youth-accounts/roster-match";

/**
 * Whether a support request came from someone under 18, and who else gets the reply. It reads the youth account and the
 * club rosters whether or not youth accounts are switched on, and only ever adds an adult to an email.
 */

/** `name` is null when only an address points to a young person. */
export type SupportYouth = { name: string | null; adults: { email: string; relation: CopiedAdult }[] };

/** At most two parents, or two directors, get the copy. */
const MAX_ADULTS = 2;

type Contact = { email: string };
type Row = { clubYear: string; personId: string | null; organizationId: string; parents: Contact[]; guardians: Contact[] };
type Found = { name: string | null; ownEmail: string | null; parentEmail: string | null; personIds: string[]; rows: Row[]; organizationId: string | null };

/** This club year's rows; last year's only for someone not yet on this year's. */
function current<T extends { clubYear: string }>(rows: T[], now: Date) {
  const thisYear = rows.filter((row) => row.clubYear === clubYearFor(now));
  return thisYear.length > 0 ? thisYear : rows;
}

const found = (name: string | null, rows: Row[], extra: Partial<Found> = {}): Found => ({
  name, rows, ownEmail: null, parentEmail: null, organizationId: null,
  personIds: [...new Set(rows.flatMap((row) => (row.personId ? [row.personId] : [])))],
  ...extra,
});

/** `settled` means the account is known to be an adult's, so its own address is not looked up on rosters. */
async function fromAccount(accountId: string, now: Date): Promise<{ youth: Found | null; settled: boolean; email: string } | null> {
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findUnique({
    where: { id: accountId },
    select: {
      id: true, email: true, displayName: true, firstName: true, lastName: true, youthMatchClearedAt: true,
      linkedUser: { select: { id: true } },
      youthAccount: { select: { sealedBirthDate: true, parentEmail: true, approvedAt: true, declinedAt: true, personId: true, organizationId: true } },
    },
  });
  if (!account) return null;
  const own = account.youthAccount;
  if (own) {
    if (!isMinorYouth(own, now)) return { youth: null, settled: true, email: account.email };
    // The youth typed this address at sign-up, so it counts only once that parent has approved.
    const parentEmail = own.approvedAt && !own.declinedAt ? own.parentEmail : null;
    return { youth: found(account.displayName, [], { ownEmail: account.email, parentEmail, personIds: own.personId ? [own.personId] : [], organizationId: own.organizationId }), settled: true, email: account.email };
  }
  // Staff, and accounts staff said are not the roster child, are adults.
  if (account.linkedUser || account.youthMatchClearedAt) return { youth: null, settled: true, email: account.email };
  // Before any role: a young person who holds a club role is still a young person.
  const rows = await matchedMinorRows(prisma, account, now);
  if (rows.length > 0) return { youth: found(account.displayName, rows, { ownEmail: account.email }), settled: false, email: account.email };
  // Otherwise a current club, coordinator or instructor role marks an adult, such as a parent listed as their child's contact.
  const matchable = await prisma.attendeeAccount.findFirst({ where: { id: account.id, ...matchableWhere(now) }, select: { id: true } });
  return { youth: null, settled: !matchable, email: account.email };
}

/** An address that is a youth account's, or a youth's own roster address and no parent's. */
async function fromAddress(email: string, now: Date): Promise<Found | null> {
  const prisma = getPrisma();
  // By domain, then compared here: a "+tag" or Gmail dots differ from the address as written.
  const address = canonicalEmail(email);
  const domain = address.slice(address.lastIndexOf("@"));
  const domains = domain === "@gmail.com" ? [domain, "@googlemail.com"] : [domain];
  const holders = await prisma.attendeeAccount.findMany({
    where: { OR: domains.map((end) => ({ email: { endsWith: end, mode: "insensitive" as const } })) },
    select: { id: true, email: true },
  });
  for (const holder of holders.filter((row) => canonicalEmail(row.email) === address)) {
    const account = await fromAccount(holder.id, now);
    if (account?.youth) return account.youth;
    if (account?.settled) return null;
  }
  // After the youth accounts: a staff sign-in's address is an adult's.
  if (await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } })) return null;
  const rows = await prisma.clubRosterMember.findMany({
    where: { ...rosterWhere(now), contact: { is: { OR: domains.map((end) => ({ email: { endsWith: end, mode: "insensitive" as const } })) } } },
    select: {
      clubYear: true, personId: true, organizationId: true, attendeeType: true, sealedBirthDate: true,
      contact: { select: { email: true } }, parents: { select: { email: true } }, guardians: { select: { email: true } },
    },
  });
  const theirs = current(rows.filter((row) => row.contact?.email && canonicalEmail(row.contact.email) === address), now)
    .filter((row) => memberIsMinor({ ...row, clubYear: row.clubYear, person: null, organization: { name: "" } }, now))
    .filter((row) => ![...row.parents, ...row.guardians].some((contact) => contact.email && canonicalEmail(contact.email) === address));
  return theirs.length === 0 ? null : found(null, theirs);
}

/** An approved parent from the youth account, else one on the roster, else the club's director. `every` lists them all. */
async function adultsFor(youth: Found, childEmails: string[], replyTo: string | null, now: Date, every = false): Promise<SupportYouth["adults"]> {
  const prisma = getPrisma();
  const taken = new Set(childEmails.map(canonicalEmail));
  const pick = (emails: (string | null | undefined)[], relation: CopiedAdult) => {
    const usable = emails.flatMap((email) => (email?.includes("@") && !taken.has(canonicalEmail(email)) ? [email.trim().toLowerCase()] : []));
    return [...new Set(usable)].slice(0, MAX_ADULTS).map((email) => ({ email, relation }));
  };
  const approved = pick([youth.parentEmail], "parent");
  if (approved.length > 0 && !every) return approved;
  const linked = youth.personIds.length > 0
    ? current(await prisma.clubRosterMember.findMany({
      where: { ...rosterWhere(now), personId: { in: youth.personIds } },
      orderBy: { createdAt: "desc" },
      select: { clubYear: true, personId: true, organizationId: true, parents: { select: { email: true } }, guardians: { select: { email: true } } },
    }), now)
    : [];
  const rows = linked.length > 0 ? linked : current(youth.rows, now);
  // A reply already addressed to a parent on the roster needs no one else.
  if (replyTo && rows.some((row) => [...row.parents, ...row.guardians].some((contact) => contact.email && canonicalEmail(contact.email) === canonicalEmail(replyTo)))) {
    return [{ email: replyTo.trim().toLowerCase(), relation: "parent" }];
  }
  const listed = [...approved];
  for (const contacts of [rows.flatMap((row) => row.parents), rows.flatMap((row) => row.guardians)]) {
    const parents = pick(contacts.map((contact) => contact.email), "parent");
    if (parents.length > 0 && !every) return parents;
    listed.push(...parents);
  }
  const clubs = rows.length > 0 ? rows.map((row) => row.organizationId) : youth.organizationId ? [youth.organizationId] : [];
  const grants = await prisma.clubDirectorGrant.findMany({
    where: {
      organizationId: { in: [...new Set(clubs)] },
      role: "DIRECTOR",
      revokedAt: null,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      attendeeAccount: { status: "ACTIVE", disabledAt: null },
    },
    orderBy: { effectiveFrom: "desc" },
    select: { attendeeAccount: { select: { email: true } } },
  });
  const directors = pick(grants.map((grant) => grant.attendeeAccount.email), "director");
  if (!every) return directors;
  return [...listed, ...directors].filter((adult, index, all) => all.findIndex((other) => other.email === adult.email) === index);
}

/**
 * Null for an adult or someone nothing on file says is under 18. `email` is where the reply will go: it is looked up
 * too, so a different account name or a shared browser does not hide a youth. Throws when the records cannot be read.
 */
export async function findSupportYouth(sender: { accountId: string | null; email: string | null }, now = new Date(), { everyAdult = false } = {}): Promise<SupportYouth | null> {
  const account = sender.accountId ? await fromAccount(sender.accountId, now) : null;
  let youth = account?.youth ?? null;
  const childEmails = [sender.email, account?.email].filter((value): value is string => Boolean(value));
  if (!youth) {
    for (const email of childEmails) {
      if (account?.settled && canonicalEmail(email) === canonicalEmail(account.email)) continue;
      youth = await fromAddress(email, now);
      if (youth) break;
    }
  }
  if (!youth) return null;
  // An address counts as the child's unless it is the parent who approved the account.
  const parent = youth.parentEmail ? canonicalEmail(youth.parentEmail) : null;
  // The youth's own account address is never taken for a parent's, signed in or out.
  const own = [account?.email, youth.ownEmail].flatMap((email) => (email ? [canonicalEmail(email)] : []));
  const replyTo = sender.email && !own.includes(canonicalEmail(sender.email)) ? sender.email : null;
  return { name: youth.name, adults: await adultsFor(youth, [...childEmails, ...(youth.ownEmail ? [youth.ownEmail] : [])].filter((email) => canonicalEmail(email) !== parent), everyAdult ? null : replyTo, now, everyAdult) };
}

/**
 * Why a chosen address cannot be the copy: it is the address the reply goes to, or a young person's. An adult already
 * on file for the sender is accepted, even when that address is also a child's roster contact.
 */
export async function supportCopyRefusal(sender: { accountId: string | null; email: string | null }, chosen: string, now = new Date()) {
  const address = chosen.trim().toLowerCase();
  if (sender.email && canonicalEmail(sender.email) === canonicalEmail(address)) return "That is the address the reply goes to. Enter a different adult's.";
  const youth = await findSupportYouth(sender, now, { everyAdult: true });
  if (youth?.adults.some((adult) => adult.email === address)) return null;
  return await findSupportYouth({ accountId: null, email: address }, now) ? "That address is listed for a young person. Enter an adult's." : null;
}
