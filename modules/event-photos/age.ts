import "server-only";

import { getPrisma } from "@/lib/prisma";
import { classifyAttendeeType } from "@/modules/attendee-types/domain";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { ageOn } from "@/modules/club-rosters/domain";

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

/**
 * Whether the account's person is known to be under 18 today. A birth date on any roster or registration decides;
 * without one, a recorded age at an event (moved forward by the whole years since) or a youth attendee type on an event
 * that ended within the last year does. Nothing known means not known to be under 18: the uploader still has to
 * confirm they are 18 or older.
 */
export async function accountIsKnownMinor(account: { id: string; verifiedEmail: string }, now = new Date()) {
  const personIds = await accountPersonIds(account);
  if (personIds.length === 0) return false;
  const [roster, attendees] = await Promise.all([
    getPrisma().clubRosterMember.findMany({ where: { personId: { in: personIds } }, select: { sealedBirthDate: true } }),
    getPrisma().registrationAttendee.findMany({
      where: { personId: { in: personIds } },
      select: {
        profileSnapshot: true,
        formResponses: true,
        attendeeTypeDefinition: { select: { minimumAge: true, maximumAge: true } },
        event: { select: { startsAt: true, endsAt: true } },
      },
    }),
  ]);
  const today = calendarDateInEventTimeZone(now, "America/Chicago");

  const birthDates = [
    ...roster.map((member) => openBirthDateOrNull(member.sealedBirthDate)),
    ...attendees.map((attendee) => personAgeFromAnswers(record(attendee.formResponses), record(attendee.profileSnapshot)).birthDate),
  ].filter((value): value is string => Boolean(value));
  if (birthDates.length > 0) {
    return birthDates.some((birthDate) => {
      const age = ageOn(birthDate, today);
      return age !== null && age >= 0 && age < PHOTO_ADULT_AGE;
    });
  }

  const yearMs = 365.25 * 24 * 60 * 60 * 1000;
  return attendees.some((attendee) => {
    const stated = personAgeFromAnswers(record(attendee.formResponses), record(attendee.profileSnapshot)).statedAge;
    if (stated !== null) {
      const yearsSince = Math.max(0, Math.floor((now.getTime() - attendee.event.startsAt.getTime()) / yearMs));
      return stated + yearsSince < PHOTO_ADULT_AGE;
    }
    return attendee.attendeeTypeDefinition !== null
      && classifyAttendeeType(attendee.attendeeTypeDefinition) === "MINOR"
      && now.getTime() - attendee.event.endsAt.getTime() < yearMs;
  });
}
