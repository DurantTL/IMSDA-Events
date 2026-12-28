import "server-only";

import type { Prisma } from "@prisma/client";
import { classifyAttendeeType } from "@/modules/attendee-types/domain";
import { decideAdultAtEvent, type AttendeeAgeSignals } from "@/modules/event-adults/domain";
import { eventStartDate, minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import { loadPersonTrees, nameKey } from "@/modules/people/person-tree";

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

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** The row now names someone other than the person its age answers and attendee type were given for. */
const substituted = (row: AgeRow) => record(row.profileSnapshot).identityUpdatedBy === "STAFF_ATTENDEE_SUBSTITUTION";

function ageSignalsFor(event: { startsAt: Date; timezone: string; ageOfMajority: number }) {
  const startDate = eventStartDate(event.startsAt, event.timezone);
  const today = eventStartDate(new Date(), event.timezone);
  // Never below 18, whatever the event's own age of majority says.
  const majority = Math.max(18, event.ageOfMajority);
  return (row: AgeRow): AttendeeAgeSignals => {
    const age = personAgeFromAnswers(record(row.formResponses), record(row.profileSnapshot));
    // A known birth date must be an adult's both when the event starts and today.
    const byBirthDate = [startDate, today].map((date) => minorStatusAt({ birthDate: age.birthDate, statedAge: null }, date, majority).status);
    const signals: AttendeeAgeSignals = {
      birthDate: byBirthDate.includes("MINOR") ? "MINOR" : byBirthDate[0]!,
      statedAge: minorStatusAt({ birthDate: null, statedAge: age.statedAge }, startDate, majority).status,
      type: row.attendeeTypeDefinition ? classifyAttendeeType(row.attendeeTypeDefinition) : "UNKNOWN",
    };
    if (!substituted(row)) return signals;
    // The answers were given for whoever the row named before: they can't prove this person an adult, but a minor
    // signal still refuses.
    const minorOnly = <T extends string>(value: T) => (value === "ADULT" ? "UNKNOWN" as const : value);
    return { birthDate: minorOnly(signals.birthDate), statedAge: minorOnly(signals.statedAge), type: minorOnly(signals.type) };
  };
}

/**
 * For accounts with no person link: the records that are both at the account's email and under its first and last name
 * (or display name), or a name given in `pastNames`. A shared email alone never matches, so a relative's record stays
 * theirs.
 */
export async function matchPeopleByEmailAndName(
  client: Prisma.TransactionClient,
  accounts: ReadonlyArray<{ id: string; email: string; firstName: string | null; lastName: string | null; displayName: string; pastNames?: string[] }>,
) {
  const result = new Map<string, string[]>();
  if (accounts.length === 0) return result;
  const emailOf = (account: { email: string }) => account.email.trim().toLowerCase();
  const people = await client.person.findMany({
    where: { normalizedEmail: { in: accounts.map(emailOf) }, anonymizedAt: null },
    select: { id: true, firstName: true, lastName: true, normalizedEmail: true },
  });
  for (const account of accounts) {
    const names = new Set([
      nameKey(account.firstName, account.lastName) || nameKey(account.displayName),
      ...(account.pastNames ?? []).map((name) => nameKey(name)),
    ].filter(Boolean));
    if (names.size === 0) continue;
    const email = emailOf(account);
    result.set(account.id, people.filter((person) => person.normalizedEmail === email && names.has(nameKey(person.firstName, person.lastName))).map((person) => person.id));
  }
  return result;
}

/**
 * "Is this signed-in person an adult at this event?" (#87). Shared by exhibitor lead capture and attendee networking,
 * so the two can never disagree.
 *
 * WHO counts as them: only an attendee row on a submitted, confirmed or waitlisted registration of this event.
 * - An account linked to a person: that person and the records merged with it, nothing else.
 * - An account with no link: a person whose email is the account's verified email AND whose first and last name are
 *   the account's name, with the records merged with that person.
 * Registering a family, or being its contact, is not enough.
 * AGE: decided by `decideAdultAtEvent` from every matched row; any minor signal wins and unknown is refused. A row
 * staff substituted to another person can never show an adult.
 */
export async function findAdultSelfAtEvent(
  client: Prisma.TransactionClient,
  account: { id: string; verifiedEmail: string },
  eventId: string,
): Promise<{ personId: string } | null> {
  const self = (await findAdultSelvesAtEvent(client, [account], eventId)).get(account.id);
  return self ? { personId: self.personId } : null;
}

/**
 * The same rule for many accounts of one event at once (networking lists, #87), in a fixed number of queries. Returns
 * only the accounts that are adults registered for the event, with every person id that stands for them.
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
  const linked = new Map(links.map((link) => [link.accountId, link.personId]));

  // Accounts with no link: matched on the verified email and the name together.
  const unlinked = accounts.filter((account) => !linked.has(account.id));
  const seeds = new Map<string, string[]>(links.map((link) => [link.accountId, [link.personId]]));
  if (unlinked.length > 0) {
    const names = await client.attendeeAccount.findMany({
      where: { id: { in: unlinked.map((account) => account.id) } },
      select: { id: true, firstName: true, lastName: true, displayName: true },
    });
    const matched = await matchPeopleByEmailAndName(client, unlinked.flatMap((account) => {
      const own = names.find((item) => item.id === account.id);
      return own ? [{ ...own, email: account.verifiedEmail }] : [];
    }));
    for (const [accountId, personIds] of matched) seeds.set(accountId, personIds);
  }

  const trees = await loadPersonTrees(client, [...new Set([...seeds.values()].flat())]);
  const wanted = accounts.map((account) => ({
    account,
    personIds: new Set((seeds.get(account.id) ?? []).flatMap((id) => [...trees.get(id)!])),
  }));
  const rows = await client.registrationAttendee.findMany({
    where: { ...liveAttendeeAt(eventId), personId: { in: wanted.flatMap((item) => [...item.personIds]) } },
    orderBy: rowOrder,
    select: rowSelect,
  });

  const signalsFor = ageSignalsFor(event);
  for (const item of wanted) {
    const own = rows.filter((row) => item.personIds.has(row.personId));
    if (decideAdultAtEvent(own.map(signalsFor))) {
      result.set(item.account.id, { personId: own[0]!.personId, personIds: [...item.personIds] });
    }
  }
  return result;
}
