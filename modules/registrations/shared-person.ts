import "server-only";

import { Prisma } from "@prisma/client";

/**
 * Who else uses a Person (#650): whether a registration attendee or contact is the only thing holding one, so it can be
 * renamed or corrected in place. A contact or billing person, another registration, an account, household, roster,
 * Sterling Volunteers, transfer, honor record, or anything else that holds a Person id means it is shared. Read for many
 * people at once, so a large import asks the database once and not once per row.
 */
const personUseSelect = {
  id: true,
  _count: {
    select: {
      householdMembers: true,
      heldRegistrations: true,
      groupBillingRegistrations: true,
      groupContactOperations: true,
      registrationEvents: true,
      externalIdentities: true,
      notes: true,
      attendeeAccountLinks: true, exhibitorLeads: true, networkingProfiles: true,
      userLinks: true,
      matchCandidatesAsA: true,
      matchCandidatesAsB: true,
      clubRosterMemberships: true,
      memberHonorEntries: true,
      memberTransfers: true,
      clubOrderNeeds: true,
      memberClassCompletions: true,
      clubCertificates: true,
    },
  },
  backgroundCheckMatch: { select: { id: true } },
  driverVerification: { select: { id: true } },
  pendingMemberTransfer: { select: { id: true } },
} satisfies Prisma.PersonSelect;

type PersonRow = Prisma.PersonGetPayload<{ select: typeof personUseSelect }>;

export type PersonUse = {
  /** Something other than a registration it holds, is on, or was imported for uses this Person. */
  usedByRecords: boolean;
  heldCount: number;
  heldRegistrationIds: string[];
  attendeeCount: number;
  attendees: Array<{ id: string; registrationId: string }>;
  imports: Array<{ matchedRegistrationId: string | null; committedEntityId: string | null }>;
};

/** The registration (and attendee) asking: its own holding, place and import records do not count as other use. */
export type PersonUseOwner = { attendeeId: string | null; ownRegistrationId?: string };

export function isOnlyOwnUse(use: PersonUse | undefined, { attendeeId, ownRegistrationId }: PersonUseOwner) {
  if (!use || use.usedByRecords) return false;
  if (use.heldCount > 0 && (!ownRegistrationId || use.heldCount > 1 || !use.heldRegistrationIds.includes(ownRegistrationId))) return false;
  if (use.imports.some((row) => !ownRegistrationId || (row.matchedRegistrationId !== ownRegistrationId && row.committedEntityId !== ownRegistrationId))) return false;
  if (use.attendeeCount > 1 || (use.attendeeCount !== 1 && !ownRegistrationId)) return false;
  if (use.attendeeCount === 0) return true;
  const holder = use.attendees[0];
  return attendeeId ? holder?.id === attendeeId : holder?.registrationId === ownRegistrationId;
}

export async function loadPersonUse(tx: Prisma.TransactionClient, personIds: readonly string[]): Promise<Map<string, PersonUse>> {
  const ids = [...new Set(personIds)];
  if (ids.length === 0) return new Map();
  const people: PersonRow[] = ids.length === 1
    ? [await tx.person.findUnique({ where: { id: ids[0] }, select: personUseSelect })].filter((person): person is PersonRow => Boolean(person))
    : await tx.person.findMany({ where: { id: { in: ids } }, select: personUseSelect });
  if (people.length === 0) return new Map();
  const found = ids.length === 1 ? ids : people.map((person) => person.id);

  const referenced = new Set<string>();
  const add = (rows: ReadonlyArray<{ personId?: string | null }> | undefined) => {
    for (const row of rows ?? []) if (row.personId) referenced.add(row.personId);
  };
  // The retired pre-#527 Sterling Volunteers table is hidden from the client.
  add(await tx.$queryRaw<Array<{ personId: string }>>`
    SELECT "personId" FROM "BackgroundCheck_pre527" WHERE "personId" IN (${Prisma.join(found)})
  `);
  // Tables that hold a Person id with no foreign key: a rename must never orphan or redirect them.
  add(await tx.$queryRaw<Array<{ personId: string }>>`
    SELECT DISTINCT candidate AS "personId"
    FROM "BackgroundCheckReview", jsonb_array_elements_text("candidatePersonIds"::jsonb) AS candidate
    WHERE candidate IN (${Prisma.join(found)})
  `);
  const where = { personId: { in: found } };
  add(await tx.backgroundCheckRejectedPairing.findMany({ where, select: { personId: true } }));
  add(await tx.backgroundCheckRememberedMatch.findMany({ where, select: { personId: true } }));
  const reports = await tx.networkingReport.findMany({ where: { reportedPersonId: { in: found } }, select: { reportedPersonId: true } });
  add(reports.map((report) => ({ personId: report.reportedPersonId })));
  const imports = await tx.importRecord.findMany({
    where: { matchedPersonId: { in: found } },
    select: { matchedPersonId: true, matchedRegistrationId: true, committedEntityId: true },
  });
  const held = people.some((person) => person._count.heldRegistrations === 1)
    ? await tx.registration.findMany({ where: { accountHolderPersonId: { in: found } }, select: { id: true, accountHolderPersonId: true } })
    : [];
  const attendees = people.some((person) => person._count.registrationEvents === 1)
    ? await tx.registrationAttendee.findMany({ where, select: { id: true, registrationId: true, personId: true } })
    : [];

  return new Map(people.map((person, index) => {
    const id = ids.length === 1 ? ids[index]! : person.id;
    const { registrationEvents, heldRegistrations, ...others } = person._count;
    return [id, {
      usedByRecords: Object.values(others).some((count) => count > 0)
        || Boolean(person.backgroundCheckMatch || person.driverVerification || person.pendingMemberTransfer)
        || referenced.has(id),
      heldCount: heldRegistrations,
      heldRegistrationIds: held.filter((row) => row.accountHolderPersonId === id).map((row) => row.id),
      attendeeCount: registrationEvents,
      attendees: attendees.filter((row) => row.personId === id),
      imports: imports.filter((row) => row.matchedPersonId === id),
    }];
  }));
}

/**
 * Person use for a batch of rows in one transaction: loaded together up front, and read again for any Person the
 * batch has since attached somewhere.
 */
export async function personUseBatch(tx: Prisma.TransactionClient, personIds: readonly string[]) {
  const cache = await loadPersonUse(tx, personIds);
  return {
    async isOnlyOwn(personId: string, owner: PersonUseOwner) {
      let use = cache.get(personId);
      if (!use) {
        use = (await loadPersonUse(tx, [personId])).get(personId);
        if (use) cache.set(personId, use);
      }
      return isOnlyOwnUse(use, owner);
    },
    changed(personId: string) {
      cache.delete(personId);
    },
  };
}
