import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";
import { lockRetentionHoldsForRemoval } from "@/modules/legal-holds/removal-guard";
import { listMergedRecordIds } from "@/modules/people/person-merge-repository";

/**
 * The one check for club records a legal hold keeps: is this person, any record merged with them, or anyone a parent
 * sign-up could belong to under an active hold? Used by the sign-up clean-up, anonymizing and roster removal and
 * transfer. When it cannot tell, the answer is that the record is kept. No value is returned or logged.
 */

type Client = PrismaClient | Prisma.TransactionClient;

type PersonName = { firstName: string; lastName: string };

type HeldPerson = {
  /** The id the hold names. */
  personId: string;
  /** That record and every record merged with it. */
  recordIds: Set<string>;
  names: PersonName[];
  /** Club and birth date of their roster rows. */
  clubBirthDates: Set<string>;
  /** Birth dates for a person whose name has been replaced, matched whatever the club. */
  anonymizedBirthDates: Set<string>;
};

export type HeldRecords = { eventIds: Set<string>; personIds: Set<string>; people: HeldPerson[] };

export type HeldSignupCandidate = {
  keptForPersonIds?: string[] | null;
  childFirstName: string;
  childLastName: string;
  organizationId: string;
  sealedBirthDate: string | null;
  rosterMemberId?: string | null;
  rosterMember?: { personId: string | null } | null;
};

/** The sign-up fields `heldPeopleFor` reads. */
export const heldSignupSelect = {
  id: true,
  eventId: true,
  organizationId: true,
  keptForPersonIds: true,
  childFirstName: true,
  childLastName: true,
  sealedBirthDate: true,
  rosterMemberId: true,
  rosterMember: { select: { personId: true } },
} as const;

/** A name without case, accent or spacing differences. Only ever used to keep records. */
function looseName(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

/**
 * Whether a sign-up's child could be this person by name, whatever the club or birth date. A sign-up with no last name
 * (a completion invitation) is compared by first name.
 */
export function childNameMatches(signup: { childFirstName: string; childLastName: string }, person: PersonName) {
  const lastName = looseName(signup.childLastName);
  return looseName(signup.childFirstName) === looseName(person.firstName) && (lastName === "" || lastName === looseName(person.lastName));
}

/** Everyone and every event under an active hold. Reads only, for screens; a change uses `lockHeldRecords`. */
export async function loadHeldRecords(client: Client): Promise<HeldRecords> {
  const targets = await loadActiveHoldTargets(client);
  const people: HeldPerson[] = [];
  for (const personId of targets.personIds) {
    const recordIds = new Set([personId, ...(await listMergedRecordIds(personId, client))]);
    const where = { id: { in: [...recordIds] } };
    const records = await client.person.findMany({ where, select: { firstName: true, lastName: true, anonymizedAt: true } });
    const rows = await client.clubRosterMember.findMany({
      where: { personId: { in: [...recordIds] } },
      select: { organizationId: true, sealedBirthDate: true },
    });
    const dated = rows.flatMap((row) => {
      const birthDate = openBirthDateOrNull(row.sealedBirthDate);
      return birthDate ? [{ organizationId: row.organizationId, birthDate }] : [];
    });
    people.push({
      personId,
      recordIds,
      names: records.filter((record) => !record.anonymizedAt),
      clubBirthDates: new Set(dated.map((row) => `${row.organizationId}|${row.birthDate}`)),
      anonymizedBirthDates: new Set(records.some((record) => record.anonymizedAt) ? dated.map((row) => row.birthDate) : []),
    });
  }
  return { eventIds: targets.eventIds, personIds: new Set(people.flatMap((person) => [...person.recordIds])), people };
}

/**
 * Locks the hold table, then loads. A changing transaction calls this (or `lockRetentionHoldsForRemoval`) before it
 * locks any row, so a hold placed at the same moment either lands first or waits for the change to finish.
 */
export async function lockHeldRecords(tx: Prisma.TransactionClient): Promise<HeldRecords> {
  await lockRetentionHoldsForRemoval(tx);
  return loadHeldRecords(tx);
}

/** The held people a sign-up is, or could be, about. Empty when none. Event holds are checked by the caller. */
export function heldPeopleFor(held: HeldRecords, signup: HeldSignupCandidate): string[] {
  if (held.people.length === 0) return [];
  const birthDate = openBirthDateOrNull(signup.sealedBirthDate);
  // Not linked to anyone on a roster, so only what was typed says who it is about.
  const unlinked = !signup.rosterMember?.personId;
  return held.people.filter((person) => (
    Boolean(signup.keptForPersonIds?.includes(person.personId))
    || Boolean(signup.rosterMember?.personId && person.recordIds.has(signup.rosterMember.personId))
    || person.names.some((name) => childNameMatches(signup, name))
    || Boolean(unlinked && birthDate && (
      person.clubBirthDates.has(`${signup.organizationId}|${birthDate}`) || person.anonymizedBirthDates.has(birthDate)
    ))
  )).map((person) => person.personId);
}

/** Whether this person, or a record merged with them, is registered for an event under a hold. */
export async function registeredForHeldEvent(client: Client, held: HeldRecords, personId: string) {
  if (held.eventIds.size === 0) return false;
  const recordIds = await listMergedRecordIds(personId, client);
  return (await client.registrationAttendee.count({
    where: { personId: { in: [...new Set([personId, ...recordIds])] }, eventId: { in: [...held.eventIds] } },
  })) > 0;
}

/** What erasing a roster row reaches: that row, and the same person's other rows in the same club. */
export async function rosterRowScope(tx: Prisma.TransactionClient, memberId: string) {
  const row = await tx.clubRosterMember.findUnique({ where: { id: memberId }, select: { organizationId: true, personId: true } });
  const sameRow = { rosterMemberId: memberId };
  const samePerson = row?.personId ? { organizationId: row.organizationId, rosterMember: { personId: row.personId } } : null;
  return { personId: row?.personId ?? null, organizationId: row?.organizationId ?? null, whose: samePerson ? { OR: [sameRow, samePerson] } : sameRow };
}

/**
 * How a hold bears on erasing a roster row. `personHeld`: the row's person, or a record merged with them, is under a
 * hold or registered for a held event. `erasesHeldData`: erasing the row would delete something a hold keeps.
 */
export async function rosterRowHolds(tx: Prisma.TransactionClient, memberId: string) {
  const held = await lockHeldRecords(tx);
  if (held.people.length === 0 && held.eventIds.size === 0) return { personHeld: false, erasesHeldData: false };
  const { personId, whose } = await rosterRowScope(tx, memberId);
  const personHeld = personId !== null && (held.personIds.has(personId) || await registeredForHeldEvent(tx, held, personId));
  const signups = await tx.clubParentSubmission.findMany({ where: whose, select: heldSignupSelect });
  const invitations = await tx.clubParentInvitation.findMany({ where: whose, select: { eventId: true } });
  let erasesHeldData = signups.some((signup) => held.eventIds.has(signup.eventId) || heldPeopleFor(held, signup).length > 0)
    || invitations.some((invitation) => held.eventIds.has(invitation.eventId));
  if (personHeld && !erasesHeldData) {
    const row = { rosterMemberId: memberId };
    erasesHeldData = invitations.length > 0
      || (await tx.clubRosterGuardian.count({ where: row }))
        + (await tx.clubRosterParent.count({ where: row }))
        + (await tx.clubRosterMemberContact.count({ where: row }))
        + (await tx.clubMeetingAttendance.count({ where: row }))
        + (await tx.healthRecord.count({ where: whose })) > 0;
  }
  return { personHeld, erasesHeldData };
}

/**
 * Whether deleting a club would delete a record a hold keeps: a person on its roster is held or registered for a held
 * event, a sign-up is for a held event or could be about a held person, or an invitation is for a held event.
 */
export async function clubRecordsUnderHold(client: Client, organizationId: string) {
  const held = await loadHeldRecords(client);
  if (held.people.length === 0 && held.eventIds.size === 0) return false;
  const rows = await client.clubRosterMember.findMany({ where: { organizationId }, select: { personId: true } });
  const personIds = [...new Set(rows.flatMap((row) => (row.personId ? [row.personId] : [])))];
  for (const personId of personIds) {
    if (held.personIds.has(personId) || await registeredForHeldEvent(client, held, personId)) return true;
  }
  const signups = await client.clubParentSubmission.findMany({ where: { organizationId }, select: heldSignupSelect });
  if (signups.some((signup) => held.eventIds.has(signup.eventId) || heldPeopleFor(held, signup).length > 0)) return true;
  return (await client.clubParentInvitation.count({ where: { organizationId, eventId: { in: [...held.eventIds] } } })) > 0;
}
