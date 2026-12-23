import "server-only";

import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { nameWords } from "@/modules/background-checks/director-match";
import { namesAgree, registrationShowsMinor, screeningStandingForPerson } from "@/modules/background-checks/repository";
import type { ChatIneligibility } from "@/modules/club-chat/domain";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { loadPersonTrees } from "@/modules/people/person-tree";
import { canonicalEmail, isYouthMinor } from "@/modules/youth-accounts/domain";
import { accountNames, isYouthLimitedAccountId } from "@/modules/youth-accounts/roster-match";

/**
 * Who may use club groups. Adults only, with a current club role and passing screening. Read fresh from the database on
 * every call and never cached, so losing any of these ends access on the next request. Anything that cannot be read or
 * established counts against the account.
 *
 * Conference staff choose the person record a membership stands for. A pass comes only from that record, and only while
 * something on file still ties it to the account and its name is the account's name. A matching name is never enough to
 * pass; otherwise names only widen the records searched for a birth date under 18 or a failed screening.
 */

export type ChatEligibility = { eligible: true } | { eligible: false; reason: ChatIneligibility };

const no = (reason: ChatIneligibility): ChatEligibility => ({ eligible: false, reason });

/** A birth date on file that is under 18, locked or unreadable. No date at all is not one. */
function showsMinor(sealed: string | null | undefined, now: Date) {
  if (!sealed) return false;
  try {
    const opened = openBirthDateOrLocked(sealed);
    return opened.locked || isYouthMinor(opened.birthDate, now);
  } catch (error) {
    logError("A birth date could not be read for a club groups check", error);
    return true;
  }
}

const memberSelect = {
  clubYear: true,
  status: true,
  personId: true,
  attendeeType: true,
  sealedBirthDate: true,
  reportedAge: true,
  createdAt: true,
  organization: { select: { id: true, name: true, type: true, isActive: true, guestEventId: true } },
  contact: { select: { email: true } },
  parents: { select: { email: true } },
  guardians: { select: { email: true } },
  parentSignups: { select: { sealedBirthDate: true } },
} as const;

/** The account itself: a verified, active, adult-account check that needs no person record. */
async function readAccount(accountId: string, now: Date) {
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findUnique({
    where: { id: accountId },
    select: {
      id: true,
      email: true,
      displayName: true,
      firstName: true,
      lastName: true,
      status: true,
      emailVerifiedAt: true,
      disabledAt: true,
      youthAccount: { select: { accountId: true } },
      personLink: { select: { personId: true } },
    },
  });
  if (!account || account.status !== "ACTIVE" || !account.emailVerifiedAt || account.disabledAt) return { refusal: "UNVERIFIED" as const };
  if (account.youthAccount) return { refusal: "YOUTH_ACCOUNT" as const };
  if (await isYouthLimitedAccountId(prisma, accountId, now)) return { refusal: "UNDER_18" as const };
  return { account };
}

export async function clubChatAccountRefusal(accountId: string, now = new Date()): Promise<ChatIneligibility | null> {
  return (await readAccount(accountId, now)).refusal ?? null;
}

type Account = NonNullable<Awaited<ReturnType<typeof readAccount>>["account"]>;

const nameForm = (value: string) => nameWords(value).join(" ");

/** The account's own name as it stands: first and last name when both are set, else the display name. */
const accountNameForm = (account: Account) => nameForm(account.firstName && account.lastName
  ? formatPersonName({ firstName: account.firstName, lastName: account.lastName })
  : account.displayName);

/** Matches exactly the spellings of one mailbox: any "+tag" and, for Gmail, dots and either Gmail name. */
function mailboxPattern(address: string) {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const at = address.lastIndexOf("@");
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  return domain === "gmail.com"
    ? `^\\.*${[...local].map(escape).join("\\.*")}\\.*(\\+[^@]*)?@(gmail|googlemail)\\.com$`
    : `^${escape(local)}(\\+[^@]*)?@${escape(domain)}$`;
}

/**
 * Every record on file that bears on this account. Two sets, on purpose: the records that can tie a chosen person to the
 * account are kept narrow, and the records read for a reason to refuse (under 18, failed screening, another account's
 * link) are kept wide, including everyone merged with any of them.
 */
async function gatherRecords(account: Account, chosenPersonId: string | null, now: Date) {
  const prisma = getPrisma();
  const [grants, history] = await Promise.all([
    prisma.clubDirectorGrant.findMany({
      where: {
        attendeeAccountId: account.id,
        revokedAt: null,
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        organization: { type: "CLUB", isActive: true, guestEventId: null },
      },
      select: { organizationId: true },
    }),
    prisma.attendeeProfileChange.findMany({
      where: { accountId: account.id, field: { in: ["firstName", "lastName", "displayName"] } },
      select: { field: true, oldValue: true },
    }),
  ]);
  const address = canonicalEmail(account.email);
  const names = accountNames(account, history);
  const agrees = (person: { firstName: string; lastName: string }) => names.some((name) => namesAgree(name, person));
  const same = (value: string | null | undefined) => (value ? canonicalEmail(value) : "");
  const pattern = mailboxPattern(address);

  const [personHits, contactHits, clubRows] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Person" WHERE lower(btrim("normalizedEmail")) ~ ${pattern}`,
    prisma.$queryRaw<Array<{ id: string }>>`SELECT "rosterMemberId" AS "id" FROM "ClubRosterMemberContact" WHERE lower(btrim("email")) ~ ${pattern}`,
    grants.length === 0
      ? Promise.resolve([])
      : prisma.clubRosterMember.findMany({
        where: { organizationId: { in: grants.map((grant) => grant.organizationId) }, status: "ACTIVE", attendeeType: { in: ["STAFF", "ADULT"] } },
        select: { ...memberSelect, person: { select: { firstName: true, lastName: true } } },
      }),
  ]);
  const atParentAddress = { some: { email: { equals: account.email.trim(), mode: "insensitive" as const } } };
  const [atAddress, contactRows, parentRows] = await Promise.all([
    prisma.person.findMany({ where: { id: { in: personHits.map((hit) => hit.id) } }, select: { id: true, firstName: true, lastName: true, normalizedEmail: true } }),
    prisma.clubRosterMember.findMany({
      where: { id: { in: contactHits.map((hit) => hit.id) } },
      select: { ...memberSelect, person: { select: { firstName: true, lastName: true } } },
    }),
    prisma.clubRosterMember.findMany({
      where: { OR: [{ parents: atParentAddress }, { guardians: atParentAddress }] },
      select: { ...memberSelect, person: { select: { firstName: true, lastName: true } } },
    }),
  ]);
  // A roster row giving this address as the member's own, unless it is also a parent's address.
  const ownRows = contactRows.filter((row) => same(row.contact?.email) === address
    && ![...row.parents, ...row.guardians].some((contact) => same(contact.email) === address));
  // For refusing, a shared family address still counts when the name is one the account has had.
  const refusingRows = [...new Set([...ownRows, ...[...contactRows, ...parentRows].filter((row) => row.person && agrees(row.person))])];

  const recentYears = [clubYearFor(now), clubYearFor(new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 15)))];
  const linkedId = account.personLink?.personId ?? null;

  const found = new Set<string>([chosenPersonId, linkedId].filter((id): id is string => Boolean(id)));
  for (const person of atAddress) if (agrees(person)) found.add(person.id);
  for (const row of refusingRows) if (row.personId) found.add(row.personId);
  for (const row of clubRows) if (row.personId && row.person && agrees(row.person)) found.add(row.personId);

  // What ties a person to the account today. A name is not one of them.
  const ties = new Map<string, Set<string>>();
  const tie = (personId: string | null, how: string) => {
    if (!personId) return;
    ties.set(personId, (ties.get(personId) ?? new Set()).add(how));
  };
  if (!linkedId) {
    for (const person of atAddress) if (same(person.normalizedEmail) === address) tie(person.id, "Same email address");
    for (const row of ownRows) tie(row.personId, "Own email on a club roster");
    for (const row of clubRows) if (recentYears.includes(row.clubYear)) tie(row.personId, `On the roster of ${row.organization.name}`);
  }

  const trees = await loadPersonTrees(prisma, [...new Set([...found, ...ties.keys()])]);
  // With a person link, only that person (and the records merged with them) can be chosen.
  if (linkedId) for (const id of trees.get(linkedId)!) tie(id, "Linked to this account");
  const evidence = [...new Set([...found].flatMap((id) => [...trees.get(id)!]))];

  return { grants, ties, trees, evidence, refusingRows, recentYears };
}

/** Of these people, the ones with no record anywhere in their merge tree linked to another account. */
async function ownPeople(accountId: string, ids: string[]) {
  if (ids.length === 0) return [];
  const prisma = getPrisma();
  const trees = await loadPersonTrees(prisma, ids);
  const people = await prisma.person.findMany({
    where: { id: { in: [...new Set([...trees.values()].flatMap((tree) => [...tree]))] } },
    select: { id: true, firstName: true, lastName: true, attendeeAccountLinks: { select: { accountId: true } } },
  });
  const elsewhere = new Set(people.filter((person) => person.attendeeAccountLinks.some((link) => link.accountId !== accountId)).map((person) => person.id));
  return people.filter((person) => ids.includes(person.id) && ![...trees.get(person.id)!].some((id) => elsewhere.has(id)));
}


/** The records staff may choose from when adding this account. Names and how each is tied, nothing else. */
export async function listChatMemberRecords(accountId: string, now = new Date()) {
  const { account } = await readAccount(accountId, now);
  if (!account) return [];
  const records = await gatherRecords(account, null, now);
  const people = await ownPeople(accountId, [...records.ties.keys()]);
  const accountForm = accountNameForm(account);
  return people
    .map((person) => {
      const name = formatPersonName(person);
      return { personId: person.id, name, ties: [...records.ties.get(person.id)!], nameDiffers: nameForm(name) !== accountForm };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What a membership records at approval. */
export type ChatApproval = { personId: string; accountEmail: string };

export async function clubChatEligibility(accountId: string, approval: ChatApproval, now = new Date()): Promise<ChatEligibility> {
  const prisma = getPrisma();
  const { account, refusal } = await readAccount(accountId, now);
  if (!account) return no(refusal);
  if (account.email.trim().toLowerCase() !== approval.accountEmail.trim().toLowerCase()) return no("EMAIL");
  const { personId } = approval;
  const { grants, ties, evidence, refusingRows, recentYears } = await gatherRecords(account, personId, now);

  const personRows = await prisma.clubRosterMember.findMany({ where: { personId: { in: evidence } }, select: memberSelect });
  const rosterMinor = [...personRows, ...refusingRows].some((row) => {
    if (showsMinor(row.sealedBirthDate, now) || row.parentSignups.some((signup) => showsMinor(signup.sealedBirthDate, now))) return true;
    if (row.sealedBirthDate) return false;
    const elapsed = Math.max(0, Math.floor((now.getTime() - row.createdAt.getTime()) / (365.25 * 86_400_000)));
    if (row.reportedAge !== null && row.reportedAge + elapsed < 18) return true;
    // No date: a recent youth row still says "child".
    return (row.attendeeType === "YOUTH" || row.attendeeType === "UNDERAGE") && recentYears.includes(row.clubYear);
  });
  if (rosterMinor) return no("UNDER_18");
  const checkEntries = await prisma.backgroundCheckMatch.findMany({ where: { personId: { in: evidence } }, select: { entry: { select: { sealedBirthDate: true } } } });
  if (checkEntries.some((match) => showsMinor(match.entry.sealedBirthDate, now))) return no("UNDER_18");
  if (await registrationShowsMinor(evidence, now)) return no("UNDER_18");

  const chosen = ties.has(personId) ? (await ownPeople(accountId, [personId]))[0] : undefined;
  if (!chosen) return no("RECORD");

  const staffOnRoster = personRows.some((row) => row.personId === personId && row.clubYear === clubYearFor(now) && row.status === "ACTIVE"
    && row.attendeeType === "STAFF" && row.organization.type === "CLUB" && row.organization.isActive && !row.organization.guestEventId);
  if (grants.length === 0 && !staffOnRoster) return no("NO_CLUB_ROLE");

  // The chosen record must pass, and no record found for this account may fail.
  const standings = await Promise.all(evidence.map(async (id) => ({ id, standing: await screeningStandingForPerson(id, now) })));
  if (standings.some((row) => row.standing === "FAIL") || standings.find((row) => row.id === personId)?.standing !== "PASS") return no("SCREENING");
  if (nameForm(formatPersonName(chosen)) !== accountNameForm(account)) return no("NAME");
  return { eligible: true };
}
