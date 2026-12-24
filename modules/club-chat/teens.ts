import "server-only";

import type { ClubKind } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { registrationAgeAnswers } from "@/modules/background-checks/repository";
import { calendarDateIn } from "@/modules/calendar/domain";
import { PARENT_PERMISSION_VERSION, type ChatIneligibility } from "@/modules/club-chat/domain";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import { ageOn, clubYearFor } from "@/modules/club-rosters/domain";
import { loadPersonTrees } from "@/modules/people/person-tree";
import { YOUTH_ADULT_AGE, YOUTH_MIN_AGE, youthState } from "@/modules/youth-accounts/domain";
import { isMinorYouth } from "@/modules/youth-accounts/gate";

/**
 * Members under 18 (docs/CLUB-GROUP-CHAT.md). A youth account aged 13 to 17 by its own birth date, approved and not
 * switched off, on the current roster of an active club, with a parent's separate permission for chat. Read fresh every
 * time; anything unknown or conflicting refuses. It grants no role of any kind.
 */

/** Teens work only while club groups, youth accounts and the teen switch are all on. A failed read counts as off. */
export async function isClubChatTeensOn() {
  try {
    const row = await getPrisma().platformSettings.findUnique({
      where: { id: "platform" },
      select: { clubChatEnabled: true, clubChatTeensEnabled: true, youthAccountsEnabled: true },
    });
    return row?.clubChatEnabled === true && row.clubChatTeensEnabled === true && row.youthAccountsEnabled === true;
  } catch (error) {
    logError("The club groups teen switch could not be read", error);
    return false;
  }
}

export type Teen = {
  accountId: string;
  email: string;
  youthAccountId: string;
  personId: string;
  /** The person and everyone merged with them. */
  personIds: string[];
  clubs: { organizationId: string; clubKind: ClubKind }[];
  permitted: boolean;
};

export type TeenRead = { refusal: ChatIneligibility } | { teen: Teen };

const openDate = (sealed: string | null) => {
  if (!sealed) return null;
  const opened = openBirthDateOrLocked(sealed);
  return opened.locked ? null : opened.birthDate;
};

/** A parent's permission counts only for the current wording, given since the current account approval. */
export function hasParentPermission(row: { approvedAt: Date | null; chatPermissionAt: Date | null; chatPermissionVersion: number | null; chatPermissionWithdrawnAt: Date | null }) {
  return Boolean(row.approvedAt && row.chatPermissionAt && !row.chatPermissionWithdrawnAt
    && row.chatPermissionVersion === PARENT_PERMISSION_VERSION && row.chatPermissionAt >= row.approvedAt);
}

/**
 * Any birth date or age held for the person (roster, parent sign-up, screening list, registrations) that disagrees with
 * the account's own age. A reported age under 13 always refuses.
 */
async function agesConflict(personIds: string[], age: number, now: Date) {
  const prisma = getPrisma();
  const [rows, checks, registrations] = await Promise.all([
    prisma.clubRosterMember.findMany({
      where: { personId: { in: personIds } },
      select: { sealedBirthDate: true, reportedAge: true, createdAt: true, parentSignups: { select: { sealedBirthDate: true } } },
    }),
    prisma.backgroundCheckMatch.findMany({ where: { personId: { in: personIds } }, select: { entry: { select: { sealedBirthDate: true } } } }),
    registrationAgeAnswers(personIds, now),
  ]);
  const sealed = [
    ...rows.flatMap((row) => [row.sealedBirthDate, ...row.parentSignups.map((signup) => signup.sealedBirthDate)]),
    ...checks.map((match) => match.entry.sealedBirthDate),
  ].filter((value): value is string => Boolean(value));
  const today = calendarDateIn(now);
  const dates = [...sealed.map(openDate), ...registrations.birthDates];
  if (dates.some((birthDate) => !birthDate || ageOn(birthDate, today) !== age)) return true;
  const reported = rows.flatMap((row) => {
    if (row.reportedAge === null) return [];
    const elapsed = Math.max(0, Math.floor((now.getTime() - row.createdAt.getTime()) / (365.25 * 86_400_000)));
    // Beside a birth date on the same row, only an age under 13 still counts.
    return row.sealedBirthDate && row.reportedAge + elapsed >= YOUTH_MIN_AGE ? [] : [row.reportedAge + elapsed];
  });
  return [...reported, ...registrations.ages].some((value) => value < YOUTH_MIN_AGE || Math.abs(value - age) > 1);
}

/** Null when this is not a teen's account (or teens are off), so the adult rules apply unchanged. */
export async function readTeen(accountId: string, now = new Date()): Promise<TeenRead | null> {
  if (!(await isClubChatTeensOn())) return null;
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findUnique({
    where: { id: accountId },
    select: {
      email: true,
      status: true,
      emailVerifiedAt: true,
      disabledAt: true,
      youthAccount: {
        select: {
          id: true, personId: true, sealedBirthDate: true, approvedAt: true, declinedAt: true, switchedOffAt: true,
          chatPermissionAt: true, chatPermissionVersion: true, chatPermissionWithdrawnAt: true,
        },
      },
    },
  });
  const youth = account?.youthAccount;
  // An adult's youth account keeps the adult rules, which refuse it.
  if (!account || !youth || !isMinorYouth(youth, now)) return null;
  if (account.status !== "ACTIVE" || !account.emailVerifiedAt || account.disabledAt) return { refusal: "UNVERIFIED" };
  if (youthState(youth) !== "ACTIVE") return { refusal: "YOUTH_ACCOUNT" };
  try {
    const birthDate = openDate(youth.sealedBirthDate);
    const age = birthDate ? ageOn(birthDate, calendarDateIn(now)) : null;
    if (age === null || age < YOUTH_MIN_AGE || age >= YOUTH_ADULT_AGE) return { refusal: "TEEN_AGE" };
    if (!youth.personId) return { refusal: "RECORD" };
    const personIds = [...(await loadPersonTrees(prisma, [youth.personId])).get(youth.personId)!];
    if (await agesConflict(personIds, age, now)) return { refusal: "TEEN_AGE" };
    // Another account tied to the same record means it cannot be told whose it is.
    const linked = await prisma.person.findMany({ where: { id: { in: personIds } }, select: { attendeeAccountLinks: { select: { accountId: true } } } });
    if (linked.some((person) => person.attendeeAccountLinks.some((link) => link.accountId !== accountId))) return { refusal: "RECORD" };
    const places = await prisma.clubRosterMember.findMany({
      where: {
        personId: { in: personIds },
        clubYear: clubYearFor(now),
        status: "ACTIVE",
        organization: { type: "CLUB", isActive: true, guestEventId: null },
      },
      select: { organizationId: true, organization: { select: { clubKind: true } } },
    });
    return {
      teen: {
        accountId,
        email: account.email,
        youthAccountId: youth.id,
        personId: youth.personId,
        personIds,
        clubs: places.map((place) => ({ organizationId: place.organizationId, clubKind: place.organization.clubKind })),
        permitted: hasParentPermission(youth),
      },
    };
  } catch (error) {
    logError("A teen's records could not be read for a club groups check", error);
    return { refusal: "TEEN_AGE" };
  }
}

/** Why a teen cannot use club groups at all, or null. */
export function teenRefusal(read: TeenRead): ChatIneligibility | null {
  if ("refusal" in read) return read.refusal;
  if (read.teen.clubs.length === 0) return "NO_CLUB_ROLE";
  return read.teen.permitted ? null : "PARENT_PERMISSION";
}

/** Whether the account is a youth account under 18 while teens are on. */
export async function isTeenAccountId(accountId: string, now = new Date()) {
  if (!(await isClubChatTeensOn())) return false;
  const row = await getPrisma().youthAccount.findUnique({ where: { accountId }, select: { sealedBirthDate: true } });
  return isMinorYouth(row, now);
}

/** Lets a youth account past the general youth limit on these pages only. A roster-matched ordinary account never. */
export async function mayEnterClubChatAsTeen(account: { minorYouth?: true; youthMatched?: true }) {
  return Boolean(account.minorYouth) && !account.youthMatched && await isClubChatTeensOn();
}
