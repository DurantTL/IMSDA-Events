import "server-only";

import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { namesAgree, registrationShowsMinor, screeningStandingForPerson } from "@/modules/background-checks/repository";
import type { ChatIneligibility } from "@/modules/club-chat/domain";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { canonicalEmail, isYouthMinor } from "@/modules/youth-accounts/domain";
import { isYouthLimitedAccountId } from "@/modules/youth-accounts/roster-match";

/**
 * Who may use club groups. Adults only, with a current club role and passing screening. Read fresh from the database on
 * every call and never cached, so losing any of these ends access on the next request. Anything that cannot be read or
 * established counts against the account.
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
  organization: { select: { type: true, isActive: true, guestEventId: true } },
  person: { select: { firstName: true, lastName: true } },
  contact: { select: { email: true } },
  parents: { select: { email: true } },
  guardians: { select: { email: true } },
  parentSignups: { select: { sealedBirthDate: true } },
} as const;

export async function clubChatEligibility(accountId: string, now = new Date()): Promise<ChatEligibility> {
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findUnique({
    where: { id: accountId },
    select: {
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
  if (!account || account.status !== "ACTIVE" || !account.emailVerifiedAt || account.disabledAt) return no("UNVERIFIED");
  if (account.youthAccount) return no("YOUTH_ACCOUNT");
  if (await isYouthLimitedAccountId(prisma, accountId, now)) return no("UNDER_18");

  const email = account.email.trim().toLowerCase();
  const names = [account.displayName, formatPersonName({ firstName: account.firstName ?? "", lastName: account.lastName ?? "" })].filter(Boolean);
  const agrees = (person: { firstName: string; lastName: string } | null) => Boolean(person) && names.some((name) => namesAgree(name, person!));

  const grants = await prisma.clubDirectorGrant.findMany({
    where: {
      attendeeAccountId: accountId,
      revokedAt: null,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      organization: { type: "CLUB", isActive: true, guestEventId: null },
    },
    select: { organizationId: true },
  });

  // Who this account is: the person it is linked to, plus people carrying its name under its address or on the roster of
  // a club it holds a role in. A shared address never makes a differently named person "this account".
  const linkedId = account.personLink?.personId ?? null;
  const [byEmail, byClub, contactRows] = await Promise.all([
    prisma.person.findMany({ where: { normalizedEmail: email }, select: { id: true, firstName: true, lastName: true } }),
    grants.length === 0
      ? Promise.resolve([])
      : prisma.clubRosterMember.findMany({
        where: { organizationId: { in: grants.map((grant) => grant.organizationId) }, status: "ACTIVE", attendeeType: { in: ["STAFF", "ADULT"] } },
        select: { person: { select: { id: true, firstName: true, lastName: true } } },
      }),
    prisma.clubRosterMember.findMany({ where: { contact: { is: { email: { equals: email, mode: "insensitive" } } } }, select: memberSelect }),
  ]);
  const personIds = new Set<string>(linkedId ? [linkedId] : []);
  for (const person of [...byEmail, ...byClub.map((row) => row.person)]) if (person && agrees(person)) personIds.add(person.id);
  for (const row of contactRows) if (row.personId && agrees(row.person)) personIds.add(row.personId);

  const ids = [...personIds];
  const personRows = ids.length === 0
    ? []
    : await prisma.clubRosterMember.findMany({ where: { personId: { in: ids } }, select: memberSelect });
  // A roster row giving this address as the member's own counts for age too, unless it is also a parent's address.
  const ownAddressRows = contactRows.filter((row) => ![...row.parents, ...row.guardians]
    .some((contact) => contact.email && canonicalEmail(contact.email) === canonicalEmail(email)));

  const recentYears = [clubYearFor(now), clubYearFor(new Date(Date.UTC(now.getUTCFullYear() - 1, now.getUTCMonth(), 15)))];
  const rosterMinor = [...personRows, ...ownAddressRows].some((row) => {
    if (showsMinor(row.sealedBirthDate, now) || row.parentSignups.some((signup) => showsMinor(signup.sealedBirthDate, now))) return true;
    if (row.sealedBirthDate) return false;
    const elapsed = Math.max(0, Math.floor((now.getTime() - row.createdAt.getTime()) / (365.25 * 86_400_000)));
    if (row.reportedAge !== null && row.reportedAge + elapsed < 18) return true;
    // No date: a recent youth row still says "child".
    return (row.attendeeType === "YOUTH" || row.attendeeType === "UNDERAGE") && recentYears.includes(row.clubYear);
  });
  if (rosterMinor) return no("UNDER_18");
  if (ids.length > 0) {
    const checkEntries = await prisma.backgroundCheckMatch.findMany({ where: { personId: { in: ids } }, select: { entry: { select: { sealedBirthDate: true } } } });
    if (checkEntries.some((match) => showsMinor(match.entry.sealedBirthDate, now))) return no("UNDER_18");
    if (await registrationShowsMinor(ids, now)) return no("UNDER_18");
  }

  const staffOnRoster = personRows.some((row) => row.clubYear === clubYearFor(now) && row.status === "ACTIVE" && row.attendeeType === "STAFF"
    && row.organization.type === "CLUB" && row.organization.isActive && !row.organization.guestEventId);
  if (grants.length === 0 && !staffOnRoster) return no("NO_CLUB_ROLE");

  // Every record found for this person must not fail, and at least one must pass.
  const standings = await Promise.all(ids.map((personId) => screeningStandingForPerson(personId, now)));
  if (standings.includes("FAIL") || !standings.includes("PASS")) return no("SCREENING");
  return { eligible: true };
}
