import "server-only";

import type { Prisma } from "@prisma/client";
import { classifyAttendeeType } from "@/modules/attendee-types/domain";
import { decideAdultAtEvent, type AttendeeAgeSignals } from "@/modules/event-adults/domain";
import { eventStartDate, minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import { resolveCanonicalPersonId, resolveCanonicalPersonIds } from "@/modules/people/person-merge-repository";

/** Only an attendee row on a live registration of this event, for a person who hasn't been anonymized. */
const liveAttendeeAt = (eventId: string) => ({
  eventId,
  registration: { status: { in: ["SUBMITTED", "CONFIRMED", "WAITLISTED"] as ("SUBMITTED" | "CONFIRMED" | "WAITLISTED")[] } },
  person: { anonymizedAt: null },
});
const rowOrder = [{ position: "asc" as const }, { id: "asc" as const }];
const rowSelect = {
  personId: true,
  formResponses: true,
  profileSnapshot: true,
  attendeeTypeDefinition: { select: { minimumAge: true, maximumAge: true } },
};

type AgeRow = { formResponses: unknown; profileSnapshot: unknown; attendeeTypeDefinition: { minimumAge: number | null; maximumAge: number | null } | null };

function ageSignalsFor(event: { startsAt: Date; timezone: string; ageOfMajority: number }) {
  const startDate = eventStartDate(event.startsAt, event.timezone);
  // Never below 18, whatever the event's own age of majority says.
  const majority = Math.max(18, event.ageOfMajority);
  const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
  return (row: AgeRow): AttendeeAgeSignals => {
    const age = personAgeFromAnswers(record(row.formResponses), record(row.profileSnapshot));
    return {
      birthDate: minorStatusAt({ birthDate: age.birthDate, statedAge: null }, startDate, majority).status,
      statedAge: minorStatusAt({ birthDate: null, statedAge: age.statedAge }, startDate, majority).status,
      type: row.attendeeTypeDefinition ? classifyAttendeeType(row.attendeeTypeDefinition) : "UNKNOWN",
    };
  };
}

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
      ...liveAttendeeAt(eventId),
      OR: [{ personId: { in: [...personIds] } }, { person: { normalizedEmail: email } }],
    },
    orderBy: rowOrder,
    select: rowSelect,
  });

  return decideAdultAtEvent(rows.map(ageSignalsFor(event))) ? { personId: rows[0]!.personId } : null;
}

/**
 * The same rule for many accounts of one event at once (networking lists, #87), in a fixed number of queries. Returns
 * only the accounts that are adults registered for the event, with every person id that stands for them (for checks
 * that must survive a person merge).
 */
export async function findAdultSelvesAtEvent(
  client: Prisma.TransactionClient,
  accounts: ReadonlyArray<{ id: string; verifiedEmail: string }>,
  eventId: string,
): Promise<Map<string, { personId: string; personIds: string[] }>> {
  const result = new Map<string, { personId: string; personIds: string[] }>();
  if (accounts.length === 0) return result;
  const event = await client.event.findUnique({ where: { id: eventId }, select: { startsAt: true, timezone: true, ageOfMajority: true } });
  if (!event) return result;

  const links = await client.attendeeAccountPersonLink.findMany({ where: { accountId: { in: accounts.map((account) => account.id) } }, select: { accountId: true, personId: true } });
  const roots = links.length > 0 ? await resolveCanonicalPersonIds(links.map((link) => link.personId), client) : new Map<string, string>();
  // Every person merged under each root, the root included.
  const members = new Map<string, Set<string>>([...roots.values()].map((root) => [root, new Set([root])]));
  let frontier = new Map<string, string>([...members.keys()].map((root) => [root, root]));
  for (let hop = 0; frontier.size > 0 && hop < 10; hop += 1) {
    const children = await client.personMerge.findMany({ where: { primaryPersonId: { in: [...frontier.keys()] }, state: "ACTIVE" }, select: { primaryPersonId: true, secondaryPersonId: true } });
    const next = new Map<string, string>();
    for (const child of children) {
      const root = frontier.get(child.primaryPersonId)!;
      if (members.get(root)!.has(child.secondaryPersonId)) continue;
      members.get(root)!.add(child.secondaryPersonId);
      next.set(child.secondaryPersonId, root);
    }
    frontier = next;
  }

  const wanted = accounts.map((account) => {
    const link = links.find((item) => item.accountId === account.id);
    const personIds = link ? new Set([...members.get(roots.get(link.personId)!)!, link.personId]) : new Set<string>();
    return { account, personIds, email: account.verifiedEmail.trim().toLowerCase() };
  });
  const rows = await client.registrationAttendee.findMany({
    where: {
      ...liveAttendeeAt(eventId),
      OR: [{ personId: { in: wanted.flatMap((item) => [...item.personIds]) } }, { person: { normalizedEmail: { in: wanted.map((item) => item.email) } } }],
    },
    orderBy: rowOrder,
    select: { ...rowSelect, person: { select: { normalizedEmail: true } } },
  });

  const signalsFor = ageSignalsFor(event);
  for (const item of wanted) {
    const own = rows.filter((row) => item.personIds.has(row.personId) || row.person?.normalizedEmail === item.email);
    if (decideAdultAtEvent(own.map(signalsFor))) {
      result.set(item.account.id, { personId: own[0]!.personId, personIds: [...new Set([...item.personIds, ...own.map((row) => row.personId)])] });
    }
  }
  return result;
}
