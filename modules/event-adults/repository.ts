import "server-only";

import type { Prisma } from "@prisma/client";
import { classifyAttendeeType } from "@/modules/attendee-types/domain";
import { decideAdultAtEvent, type AttendeeAgeSignals } from "@/modules/event-adults/domain";
import { eventStartDate, minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import { resolveCanonicalPersonId } from "@/modules/people/person-merge-repository";

/**
 * "Is this signed-in person an adult at this event?" (#87). Shared by exhibitor lead capture and, later, attendee
 * networking, so the two can never disagree.
 *
 * WHO counts as them: only an attendee row on a submitted, confirmed or waitlisted registration of this event whose
 * person is either (a) the person the account is linked to (including people merged into that person), or (b) a person
 * whose own email is the account's verified email. Registering a family, or being its contact, is not enough: a family
 * member has a different person and is never matched by surname, household or the registration's contact address.
 * AGE: decided by `decideAdultAtEvent` from every matched row; any minor signal wins and unknown is refused.
 */
export async function findAdultSelfAtEvent(
  client: Prisma.TransactionClient,
  account: { id: string; verifiedEmail: string },
  eventId: string,
): Promise<{ personId: string } | null> {
  const event = await client.event.findUnique({ where: { id: eventId }, select: { startsAt: true, timezone: true, ageOfMajority: true } });
  if (!event) return null;

  const email = account.verifiedEmail.trim().toLowerCase();
  const personIds = new Set<string>();
  const link = await client.attendeeAccountPersonLink.findUnique({ where: { accountId: account.id }, select: { personId: true } });
  if (link) {
    let frontier = [await resolveCanonicalPersonId(link.personId, client)];
    for (let hop = 0; frontier.length > 0 && hop < 10; hop += 1) {
      for (const id of frontier) personIds.add(id);
      const children = await client.personMerge.findMany({ where: { primaryPersonId: { in: frontier }, state: "ACTIVE" }, select: { secondaryPersonId: true } });
      frontier = children.map((row) => row.secondaryPersonId).filter((id) => !personIds.has(id));
    }
    personIds.add(link.personId);
  }

  const rows = await client.registrationAttendee.findMany({
    where: {
      eventId,
      registration: { status: { in: ["SUBMITTED", "CONFIRMED", "WAITLISTED"] } },
      person: { anonymizedAt: null },
      OR: [{ personId: { in: [...personIds] } }, { person: { normalizedEmail: email } }],
    },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: {
      personId: true,
      formResponses: true,
      profileSnapshot: true,
      attendeeTypeDefinition: { select: { minimumAge: true, maximumAge: true } },
    },
  });

  const startDate = eventStartDate(event.startsAt, event.timezone);
  // Never below 18, whatever the event's own age of majority says.
  const majority = Math.max(18, event.ageOfMajority);
  const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
  const signals: AttendeeAgeSignals[] = rows.map((row) => {
    const age = personAgeFromAnswers(record(row.formResponses), record(row.profileSnapshot));
    return {
      birthDate: minorStatusAt({ birthDate: age.birthDate, statedAge: null }, startDate, majority).status,
      statedAge: minorStatusAt({ birthDate: null, statedAge: age.statedAge }, startDate, majority).status,
      type: row.attendeeTypeDefinition ? classifyAttendeeType(row.attendeeTypeDefinition) : "UNKNOWN",
    };
  });
  return decideAdultAtEvent(signals) ? { personId: rows[0]!.personId } : null;
}
