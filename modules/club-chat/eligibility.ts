import "server-only";

import type { ClubKind } from "@prisma/client";
import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { isActiveClubsAdministrator, isActiveYouthAdministrator } from "@/modules/access/admin-roles";
import { namesAgree, registrationShowsMinor, screeningStandingForPerson } from "@/modules/background-checks/repository";
import type { ChatIneligibility } from "@/modules/club-chat/domain";
import { readTeen, teenRefusal, type TeenRead } from "@/modules/club-chat/teens";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { loadPersonTrees } from "@/modules/people/person-tree";
import { canonicalEmail, isYouthMinor } from "@/modules/youth-accounts/domain";
import { accountNames, isYouthLimitedAccountId } from "@/modules/youth-accounts/roster-match";

/**
 * Who may use club groups. Teens have their own rules (teens.ts). Adults need a current club role in the group's ministry and passing screening. Read fresh from the database on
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
  organization: { select: { id: true, name: true, type: true, clubKind: true, isActive: true, guestEventId: true } },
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
  const teen = await readTeen(accountId, now);
  if (teen) return teenRefusal(teen);
  return (await readAccount(accountId, now)).refusal ?? null;
}

type Account = NonNullable<Awaited<ReturnType<typeof readAccount>>["account"]>;

/**
 * The words of a name in any script, lower-cased, with apostrophes, periods and the accents on Latin letters dropped.
 * Marks in other scripts are part of the word and stay.
 */
const words = (value: string) => value
  .normalize("NFKD")
  .replace(/(\p{Script=Latin})\p{Mark}+/gu, "$1")
  .toLowerCase()
  .replace(/['\u2019.]/g, "")
  .split(/[^\p{Letter}\p{Mark}\p{Number}]+/u)
  .filter(Boolean);

/** Empty when the name holds nothing to compare; an empty form never equals anything. */
const nameForm = (value: string) => words(value).join(" ");
const sameName = (a: string, b: string) => nameForm(a) !== "" && nameForm(a) === nameForm(b);

/** A name the account has had carries the person's whole first and last name. */
function carriesName(typed: string, person: { firstName: string; lastName: string }) {
  const have = new Set(words(typed));
  const wanted = [...words(person.firstName), ...words(person.lastName)];
  return wanted.length > 0 && wanted.every((word) => have.has(word));
}

/** The account's own name as it stands: first and last name when both are set, else the display name. */
const accountName = (account: Account) => account.firstName && account.lastName
  ? formatPersonName({ firstName: account.firstName, lastName: account.lastName })
  : account.displayName;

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
async function gatherRecords(account: Account, chosenPersonIds: string[], now: Date) {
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
      select: { organizationId: true, organization: { select: { clubKind: true } } },
    }),
    prisma.attendeeProfileChange.findMany({
      where: { accountId: account.id, field: { in: ["firstName", "lastName", "displayName"] } },
      select: { field: true, oldValue: true },
    }),
  ]);
  const address = canonicalEmail(account.email);
  const names = accountNames(account, history);
  // Either comparison is enough to read a row as evidence, so a record that adds another script's spelling still counts.
  const agrees = (person: { firstName: string; lastName: string }) => names.some((name) => namesAgree(name, person) || carriesName(name, person));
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

  const found = new Set<string>(linkedId ? [...chosenPersonIds, linkedId] : chosenPersonIds);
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
  const teen = await readTeen(accountId, now);
  if (teen) {
    // A teen has one record: the one the youth account was made for.
    if (!("teen" in teen)) return [];
    const person = await getPrisma().person.findUnique({ where: { id: teen.teen.personId }, select: { firstName: true, lastName: true } });
    return person ? [{ personId: teen.teen.personId, name: formatPersonName(person), ties: ["Youth account"], nameDiffers: false }] : [];
  }
  const { account } = await readAccount(accountId, now);
  if (!account) return [];
  const records = await gatherRecords(account, [], now);
  const people = await ownPeople(accountId, [...records.ties.keys()]);
  return people
    .map((person) => {
      const name = formatPersonName(person);
      return { personId: person.id, name, ties: [...records.ties.get(person.id)!], nameDiffers: !sameName(name, accountName(account)) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What a membership records at approval, plus the ministry of its group. */
export type ChatApproval = { personId: string; accountEmail: string; ministry: ClubKind; teensAllowed?: boolean };

type Gathered = Awaited<ReturnType<typeof gatherRecords>>;

/** Whether anything held for these records says under 18, or cannot be read. */
async function evidenceShowsMinor({ evidence, refusingRows, recentYears }: Gathered, now: Date) {
  const prisma = getPrisma();
  const personRows = await prisma.clubRosterMember.findMany({ where: { personId: { in: evidence } }, select: memberSelect });
  const rosterMinor = [...personRows, ...refusingRows].some((row) => {
    if (showsMinor(row.sealedBirthDate, now) || row.parentSignups.some((signup) => showsMinor(signup.sealedBirthDate, now))) return true;
    if (row.sealedBirthDate) return false;
    const elapsed = Math.max(0, Math.floor((now.getTime() - row.createdAt.getTime()) / (365.25 * 86_400_000)));
    if (row.reportedAge !== null && row.reportedAge + elapsed < 18) return true;
    // No date: a recent youth row still says "child".
    return (row.attendeeType === "YOUTH" || row.attendeeType === "UNDERAGE") && recentYears.includes(row.clubYear);
  });
  if (rosterMinor) return { minor: true, personRows };
  const checkEntries = await prisma.backgroundCheckMatch.findMany({ where: { personId: { in: evidence } }, select: { entry: { select: { sealedBirthDate: true } } } });
  if (checkEntries.some((match) => showsMinor(match.entry.sealedBirthDate, now))) return { minor: true, personRows };
  return { minor: await registrationShowsMinor(evidence, now), personRows };
}

const bothMinistries: ClubKind[] = ["PATHFINDER", "ADVENTURER"];

/** Ministries held through the account itself: conference club staff (every ministry) or an Area Coordinator grant. */
async function accountMinistries(accountId: string, now: Date): Promise<ClubKind[]> {
  const prisma = getPrisma();
  const [staff, coordinator] = await Promise.all([
    prisma.user.findUnique({ where: { attendeeAccountId: accountId }, select: { id: true, globalRole: true, accountStatus: true } }),
    prisma.areaCoordinatorGrant.findUnique({ where: { attendeeAccountId: accountId }, select: { ministries: true, revokedAt: true, expiresAt: true } }),
  ]);
  if (staff && staff.accountStatus === "ACTIVE") {
    if (staff.globalRole === "SYSTEM_ADMIN" || await isActiveClubsAdministrator(staff.id) || await isActiveYouthAdministrator(staff.id)) return bothMinistries;
  }
  return coordinator && !coordinator.revokedAt && (!coordinator.expiresAt || coordinator.expiresAt > now) ? coordinator.ministries : [];
}

/** Ministries of the current adult roster places (staff or adult) these records hold. */
function rosterMinistries(rows: Awaited<ReturnType<typeof evidenceShowsMinor>>["personRows"], personIds: string[], now: Date) {
  return rows.filter((row) => row.personId !== null && personIds.includes(row.personId) && row.clubYear === clubYearFor(now) && row.status === "ACTIVE"
    && (row.attendeeType === "STAFF" || row.attendeeType === "ADULT") && row.organization.type === "CLUB" && row.organization.isActive && !row.organization.guestEventId)
    .map((row) => row.organization.clubKind);
}

/**
 * A cheap test run before any record is gathered: false only when the account cannot hold a club role at all. It finds
 * at least every place the role checks look, and never grants anything.
 */
export async function mayHoldClubRole(accountId: string, now = new Date()) {
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findUnique({ where: { id: accountId }, select: { email: true, personLink: { select: { personId: true } } } });
  if (!account) return false;
  const grants = await prisma.clubDirectorGrant.count({
    where: { attendeeAccountId: accountId, revokedAt: null, effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
  });
  if (grants > 0 || (await accountMinistries(accountId, now)).length > 0) return true;
  const pattern = mailboxPattern(canonicalEmail(account.email));
  const linkedId = account.personLink?.personId;
  const [personHits, contactHits, trees] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Person" WHERE lower(btrim("normalizedEmail")) ~ ${pattern}`,
    prisma.$queryRaw<Array<{ id: string }>>`SELECT "rosterMemberId" AS "id" FROM "ClubRosterMemberContact" WHERE lower(btrim("email")) ~ ${pattern}`,
    linkedId ? loadPersonTrees(prisma, [linkedId]) : null,
  ]);
  const personIds = [...personHits.map((hit) => hit.id), ...(linkedId ? trees!.get(linkedId)! : [])];
  return await prisma.clubRosterMember.count({
    where: {
      clubYear: clubYearFor(now),
      status: "ACTIVE",
      attendeeType: { in: ["STAFF", "ADULT"] },
      OR: [{ personId: { in: personIds } }, { id: { in: contactHits.map((hit) => hit.id) } }],
    },
  }) > 0;
}

/**
 * Where an account stands for asking to join and for being told of a decision. Null when the account is refused or
 * anything on file shows under 18; otherwise the ministries it has a club role in, which may be none. It grants nothing
 * by itself: staff approve with every check above, screening and record included. `recordIds` are records already chosen
 * for this account, read as further reasons to refuse.
 */
export async function clubChatStanding(accountId: string, recordIds: string[] = [], now = new Date()): Promise<ClubKind[] | null> {
  const { account } = await readAccount(accountId, now);
  if (!account) return null;
  const records = await gatherRecords(account, recordIds, now);
  const { minor, personRows } = await evidenceShowsMinor(records, now);
  if (minor) return null;
  const own = (await ownPeople(accountId, [...records.ties.keys()])).filter((person) => sameName(formatPersonName(person), accountName(account)));
  return [...new Set([
    ...records.grants.map((grant) => grant.organization.clubKind),
    ...await accountMinistries(accountId, now),
    ...rosterMinistries(personRows, own.map((person) => person.id), now),
  ])];
}

/** A teen's membership: the group takes teens, the parent agreed, and the teen is on a roster of the ministry. */
function teenEligibility(read: TeenRead, approval: ChatApproval): ChatEligibility {
  if (!("teen" in read)) return no(read.refusal);
  const { teen } = read;
  if (!approval.teensAllowed) return no("TEENS_NOT_ALLOWED");
  if (!teen.permitted) return no("PARENT_PERMISSION");
  if (teen.email.trim().toLowerCase() !== approval.accountEmail.trim().toLowerCase()) return no("EMAIL");
  if (!teen.personIds.includes(approval.personId)) return no("RECORD");
  if (!teen.clubs.some((club) => club.clubKind === approval.ministry)) return no("NO_CLUB_ROLE");
  return { eligible: true };
}

export async function clubChatEligibility(accountId: string, approval: ChatApproval, now = new Date()): Promise<ChatEligibility> {
  const teen = await readTeen(accountId, now);
  if (teen) return teenEligibility(teen, approval);
  const { account, refusal } = await readAccount(accountId, now);
  if (!account) return no(refusal);
  if (account.email.trim().toLowerCase() !== approval.accountEmail.trim().toLowerCase()) return no("EMAIL");
  const { personId, ministry } = approval;
  const records = await gatherRecords(account, [personId], now);
  const { grants, ties, evidence } = records;

  const { minor, personRows } = await evidenceShowsMinor(records, now);
  if (minor) return no("UNDER_18");

  const chosen = ties.has(personId) ? (await ownPeople(accountId, [personId]))[0] : undefined;
  if (!chosen) return no("RECORD");

  const hasRole = grants.some((grant) => grant.organization.clubKind === ministry)
    || rosterMinistries(personRows, [personId], now).includes(ministry)
    || (await accountMinistries(accountId, now)).includes(ministry);
  if (!hasRole) return no("NO_CLUB_ROLE");

  // The chosen record must pass, and no record found for this account may fail.
  const standings = await Promise.all(evidence.map(async (id) => ({ id, standing: await screeningStandingForPerson(id, now) })));
  if (standings.some((row) => row.standing === "FAIL") || standings.find((row) => row.id === personId)?.standing !== "PASS") return no("SCREENING");
  if (!sameName(formatPersonName(chosen), accountName(account))) return no("NAME");
  return { eligible: true };
}
