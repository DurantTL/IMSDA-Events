import "server-only";

import { getPrisma } from "@/lib/prisma";
import { classifyAttendeeType } from "@/modules/attendee-types/domain";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import { matchingRegistrationIdsForVerifiedEmail } from "@/modules/attendee-accounts/registrations-repository";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { ageOn } from "@/modules/club-rosters/domain";
import { isHolderByOwnAddress } from "@/modules/event-photos/own-address";
import { publicContactFromSnapshot } from "@/modules/public-access/domain";

/** The age below which someone is a child for event photos (#314). Fixed by the owner's rules, not an event setting. */
export const PHOTO_ADULT_AGE = 18;

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

type AttendeeAgeFacts = {
  profileSnapshot: unknown;
  formResponses: unknown;
  attendeeTypeDefinition: { minimumAge: number | null; maximumAge: number | null } | null;
};

/**
 * Whether an attendee is a child at the event: a birth date or age on the registration decides first, then the attendee
 * type's age range. UNKNOWN is offered the parent question and, unanswered, never counts as a yes.
 */
export function attendeeChildStatus(attendee: AttendeeAgeFacts, eventStartDate: string): "CHILD" | "ADULT" | "UNKNOWN" {
  const age = personAgeFromAnswers(record(attendee.formResponses), record(attendee.profileSnapshot));
  const status = minorStatusAt(age, eventStartDate, PHOTO_ADULT_AGE).status;
  if (status !== "UNKNOWN") return status === "MINOR" ? "CHILD" : "ADULT";
  const byType = attendee.attendeeTypeDefinition ? classifyAttendeeType(attendee.attendeeTypeDefinition) : "UNKNOWN";
  return byType === "MINOR" ? "CHILD" : byType === "ADULT" ? "ADULT" : "UNKNOWN";
}

/** The person records that stand for an account: the linked person, and the person with the same verified email. */
export async function accountPersonIds(account: { id: string; verifiedEmail: string }) {
  const [link, byEmail] = await Promise.all([
    getPrisma().attendeeAccountPersonLink.findUnique({ where: { accountId: account.id }, select: { personId: true } }),
    getPrisma().person.findUnique({ where: { normalizedEmail: account.verifiedEmail }, select: { id: true } }),
  ]);
  return [...new Set([link?.personId, byEmail?.id].filter((id): id is string => Boolean(id)))];
}

const ageFactsSelect = {
  profileSnapshot: true,
  formResponses: true,
  attendeeTypeDefinition: { select: { minimumAge: true, maximumAge: true } },
  event: { select: { startsAt: true, endsAt: true, timezone: true } },
} as const;

type DatedAgeFacts = AttendeeAgeFacts & { event: { startsAt: Date; endsAt: Date } };

/** True or false when the records say whether this is someone under 18 today; null when they say nothing. */
function minorFromFacts(rosterBirthDates: Array<string | null>, attendees: DatedAgeFacts[], now: Date): boolean | null {
  const today = calendarDateInEventTimeZone(now, "America/Chicago");
  const birthDates = [
    ...rosterBirthDates,
    ...attendees.map((attendee) => personAgeFromAnswers(record(attendee.formResponses), record(attendee.profileSnapshot)).birthDate),
  ].filter((value): value is string => Boolean(value));
  if (birthDates.length > 0) {
    return birthDates.some((birthDate) => {
      const age = ageOn(birthDate, today);
      return age !== null && age >= 0 && age < PHOTO_ADULT_AGE;
    });
  }

  const yearMs = 365.25 * 24 * 60 * 60 * 1000;
  let known = false;
  for (const attendee of attendees) {
    const stated = personAgeFromAnswers(record(attendee.formResponses), record(attendee.profileSnapshot)).statedAge;
    if (stated !== null) {
      known = true;
      const yearsSince = Math.max(0, Math.floor((now.getTime() - attendee.event.startsAt.getTime()) / yearMs));
      if (stated + yearsSince < PHOTO_ADULT_AGE) return true;
    } else if (attendee.attendeeTypeDefinition !== null) {
      const byType = classifyAttendeeType(attendee.attendeeTypeDefinition);
      if (byType === "MINOR" && now.getTime() - attendee.event.endsAt.getTime() < yearMs) return true;
      if (byType === "ADULT") known = true;
    }
  }
  return known ? false : null;
}

async function minorFromPersons(personIds: string[], now: Date) {
  if (personIds.length === 0) return null;
  const [roster, attendees] = await Promise.all([
    getPrisma().clubRosterMember.findMany({ where: { personId: { in: personIds } }, select: { sealedBirthDate: true } }),
    getPrisma().registrationAttendee.findMany({ where: { personId: { in: personIds } }, select: ageFactsSelect }),
  ]);
  return minorFromFacts(roster.map((member) => openBirthDateOrNull(member.sealedBirthDate)), attendees, now);
}

/**
 * Attendees on the account's own registrations for whom the account's address is their own (see own-address.ts). An
 * adult among them settles it.
 */
async function minorFromRecordedEmail(email: string, now: Date) {
  const registrationIds = await matchingRegistrationIdsForVerifiedEmail(email);
  if (registrationIds.length === 0) return null;
  const name = { firstName: true, lastName: true, normalizedEmail: true } as const;
  const attendees = (await getPrisma().registrationAttendee.findMany({
    where: { registrationId: { in: registrationIds } },
    select: {
      ...ageFactsSelect,
      person: { select: name },
      registration: { select: { contactSnapshot: true, accountHolderPerson: { select: name } } },
    },
  })).filter((attendee) => {
    const holder = attendee.registration.accountHolderPerson;
    const contact = publicContactFromSnapshot(attendee.registration.contactSnapshot, {
      firstName: holder.firstName,
      lastName: holder.lastName,
      email: holder.normalizedEmail ?? "",
      phone: "",
    });
    return isHolderByOwnAddress(attendee, email, [contact, holder]);
  });
  const hasAdult = attendees.some((attendee) =>
    attendeeChildStatus(attendee, calendarDateInEventTimeZone(attendee.event.startsAt, attendee.event.timezone)) === "ADULT");
  return hasAdult ? false : minorFromFacts([], attendees, now);
}

/**
 * Whether the account's person is known to be under 18 today. A birth date on any roster or registration decides;
 * without one, a recorded age at an event (moved forward by the whole years since) or a youth attendee type on an event
 * that ended within the last year does. When the person records say nothing, attendees on the account's own
 * registrations for whom its address is their own are read the same way. Nothing known means not known to be under 18: the
 * uploader still has to confirm they are 18 or older.
 */
export async function accountIsKnownMinor(account: { id: string; verifiedEmail: string }, now = new Date()) {
  const own = await minorFromPersons(await accountPersonIds(account), now);
  return (own ?? (await minorFromRecordedEmail(account.verifiedEmail, now))) === true;
}

/** Whether a registration's contact, by their person records or their address's account, is known to be under 18. */
export async function contactIsKnownMinor(email: string, holderPersonId: string, now = new Date()) {
  const account = email ? await getPrisma().attendeeAccount.findUnique({ where: { email }, select: { id: true } }) : null;
  const personIds = email ? await accountPersonIds({ id: account?.id ?? "", verifiedEmail: email }) : [];
  return (await minorFromPersons([...new Set([holderPersonId, ...personIds])], now)) === true;
}
