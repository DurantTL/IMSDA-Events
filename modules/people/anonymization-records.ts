import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { eraseHealthRecords, eraseRosterContacts, revokeOpenHealthLinks } from "@/modules/club-rosters/repository";
import {
  childNameMatches,
  heldPeopleFor,
  heldSignupSelect,
  loadHeldRecords,
  registeredForHeldEvent,
  type HeldRecords,
} from "@/modules/legal-holds/held-records";
import { DECISION_CLAIM_MILLISECONDS } from "@/modules/parent-signups/domain";

/**
 * The club records about a person that an anonymization removes: parent sign-ups and invitations, roster guardian,
 * parent and member contacts, the live health record, and open health links. Records under a legal hold are kept:
 *
 * - a hold on the person, or on a record merged with them, keeps everything;
 * - a sign-up that could also be about another held person stays, and records who it is kept for;
 * - a hold on an event keeps that event's sign-ups and invitations, and, when the person is registered for that event,
 *   their contacts and health record too.
 *
 * Open health links are turned off either way, because that deletes nothing. A sign-up not linked to the roster is
 * removed only when club, name and birth date all match; anything less certain stays. The screen's counts and the
 * removal are made from the same plan. While a parent sign-up is being decided nothing changes.
 * Counts only: no value is returned or logged.
 */

export type PersonRecordCounts = { parentSignups: number; parentInvitations: number; contacts: number; healthRecords: number };
export type PersonRecordSummary = { removed: PersonRecordCounts; kept: PersonRecordCounts; healthLinks: number };

type Client = PrismaClient | Prisma.TransactionClient;

type RosterRow = { id: string; organizationId: string; sealedBirthDate: string | null };

/** A name as two entries of the same name are compared before anything is removed. Accents count. */
function comparableName(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

const signupSelect = { ...heldSignupSelect, decidingAt: true } as const;

/**
 * Sign-ups never linked to a roster row that are about this person, or could be. `matchedRow` is set when the same rule
 * approval uses matches (same name, club and birth date); only those are removed. Needs the person's name, so it finds
 * nothing once they are anonymized.
 */
async function unlinkedSignupsOf(client: Client, personId: string, rows: RosterRow[], held: HeldRecords) {
  const person = await client.person.findUnique({ where: { id: personId }, select: { firstName: true, lastName: true, anonymizedAt: true } });
  if (!person || person.anonymizedAt) return [];
  const candidates = await client.clubParentSubmission.findMany({ where: { rosterMemberId: null }, select: signupSelect });
  return candidates.flatMap((candidate) => {
    const birthDate = openBirthDateOrNull(candidate.sealedBirthDate);
    const sameName = childNameMatches(candidate, person);
    const matchedRow = sameName && comparableName(candidate.childLastName) === comparableName(person.lastName) && birthDate
      ? rows.find((row) => row.organizationId === candidate.organizationId && openBirthDateOrNull(row.sealedBirthDate) === birthDate)
      : undefined;
    // Under a hold on them, a sign-up the hold check says could be theirs (a nickname, say) is recorded too.
    const couldBeHeldTheirs = held.people.some((entry) => entry.recordIds.has(personId) && heldPeopleFor(held, candidate).includes(entry.personId));
    return sameName || couldBeHeldTheirs ? [{ ...candidate, matchedRowId: matchedRow?.id ?? null }] : [];
  });
}

async function planPersonRecords(client: Client, personId: string, held: HeldRecords, now: Date) {
  const rows: RosterRow[] = await client.clubRosterMember.findMany({ where: { personId }, select: { id: true, organizationId: true, sealedBirthDate: true } });
  const memberIds = rows.map((row) => row.id);
  const personHeld = held.personIds.has(personId);
  const eventHeld = !personHeld && memberIds.length > 0 && await registeredForHeldEvent(client, held, personId);
  const keepRecords = personHeld || eventHeld;
  const inRows = { rosterMemberId: { in: memberIds } };
  // The hold ids that cover this person, directly or through a merged record.
  const ownHoldIds = held.people.filter((entry) => entry.recordIds.has(personId)).map((entry) => entry.personId);

  const linked = memberIds.length > 0 ? await client.clubParentSubmission.findMany({ where: inRows, select: signupSelect }) : [];
  const named = await unlinkedSignupsOf(client, personId, rows, held);
  const claimedAfter = now.getTime() - DECISION_CLAIM_MILLISECONDS;
  const deciding = [...linked, ...named].some((signup) => signup.decidingAt && signup.decidingAt.getTime() >= claimedAfter);

  // Who each sign-up is kept for: this person when they are held, and anyone else it could be about.
  const keptFor = new Map([...linked, ...named].map((signup) => [signup.id, [...new Set([...ownHoldIds, ...heldPeopleFor(held, signup)])]]));
  const removable = (row: { id: string; eventId: string }) => !personHeld && !held.eventIds.has(row.eventId) && !keptFor.get(row.id)?.length;
  const sure = [...linked, ...named.filter((signup) => signup.matchedRowId !== null)];
  const signupIds = sure.filter(removable).map((row) => row.id);
  const invitations = memberIds.length > 0 ? await client.clubParentInvitation.findMany({ where: inRows, select: { id: true, eventId: true } }) : [];
  const invitationIds = invitations.filter((row) => !personHeld && !held.eventIds.has(row.eventId)).map((row) => row.id);

  // Kept under a hold: a matched sign-up is linked to its roster row, and each records who it is kept for, because the
  // name that finds it is about to be replaced.
  const links = named.filter((signup) => signup.matchedRowId !== null && !removable(signup))
    .map((signup) => ({ id: signup.id, rosterMemberId: signup.matchedRowId! }));
  const records = [...linked, ...named].flatMap((signup) => {
    const before = signup.keptForPersonIds ?? [];
    const next = [...new Set([...before, ...(keptFor.get(signup.id) ?? [])])];
    return next.length > before.length ? [{ id: signup.id, keptForPersonIds: next }] : [];
  });
  // Kept: every sign-up that could be theirs when they are held, else the ones that would have gone without a hold.
  const recorded = ownHoldIds.length > 0
    ? await client.clubParentSubmission.findMany({ where: { keptForPersonIds: { hasSome: ownHoldIds } }, select: { id: true } })
    : [];
  const keptSignups = personHeld
    ? new Set([...linked, ...named, ...recorded].map((signup) => signup.id)).size
    : new Set([...sure.filter((signup) => !removable(signup)), ...named.filter((signup) => keptFor.get(signup.id)?.length)].map((signup) => signup.id)).size;

  const count = async () => {
    if (memberIds.length === 0) return { contacts: 0, healthRecords: 0, healthLinks: 0 };
    return {
      contacts: (await client.clubRosterGuardian.count({ where: inRows }))
        + (await client.clubRosterParent.count({ where: inRows }))
        + (await client.clubRosterMemberContact.count({ where: inRows })),
      healthRecords: await client.healthRecord.count({ where: inRows }),
      healthLinks: await client.healthRecordLink.count({ where: { status: "OPEN", ...inRows } }),
    };
  };
  const { contacts, healthRecords, healthLinks } = await count();
  const summary: PersonRecordSummary = {
    removed: {
      parentSignups: signupIds.length,
      parentInvitations: invitationIds.length,
      contacts: keepRecords ? 0 : contacts,
      healthRecords: keepRecords ? 0 : healthRecords,
    },
    kept: {
      parentSignups: keptSignups,
      parentInvitations: invitations.length - invitationIds.length,
      contacts: keepRecords ? contacts : 0,
      healthRecords: keepRecords ? healthRecords : 0,
    },
    healthLinks,
  };
  return { memberIds, keepRecords, signupIds, invitationIds, links, records, deciding, summary };
}

/** What an anonymization would remove and keep now. Read only. */
export async function previewPersonRecords(client: Client, personId: string) {
  return (await planPersonRecords(client, personId, await loadHeldRecords(client), new Date())).summary;
}

/** A parent sign-up is being decided, so nothing was changed. */
export class PersonRecordsBusyError extends Error {
  constructor() {
    super("A parent sign-up for this person is being decided right now. Try again in a few minutes.");
    this.name = "PersonRecordsBusyError";
  }
}

/**
 * Removes what is not under a hold. Run inside the anonymizing transaction, after the hold table is locked and before
 * the person's name is replaced. Safe to repeat.
 */
export async function erasePersonRecords(tx: Prisma.TransactionClient, personId: string, now: Date): Promise<PersonRecordSummary> {
  const plan = await planPersonRecords(tx, personId, await loadHeldRecords(tx), now);
  if (plan.deciding) throw new PersonRecordsBusyError();
  for (const link of plan.links) await tx.clubParentSubmission.updateMany({ where: { id: link.id }, data: { rosterMemberId: link.rosterMemberId } });
  for (const record of plan.records) await tx.clubParentSubmission.updateMany({ where: { id: record.id }, data: { keptForPersonIds: record.keptForPersonIds } });
  if (plan.memberIds.length > 0) {
    const inRows = { rosterMemberId: { in: plan.memberIds } };
    if (!plan.keepRecords) {
      for (const memberId of plan.memberIds) await eraseRosterContacts(tx, memberId);
      await eraseHealthRecords(tx, inRows);
    }
    await revokeOpenHealthLinks(tx, inRows, now);
  }
  if (plan.invitationIds.length > 0) await tx.clubParentInvitation.deleteMany({ where: { id: { in: plan.invitationIds } } });
  if (plan.signupIds.length > 0) {
    // A decision claimed since the read keeps its sign-up, and the whole anonymization is tried again.
    const { count } = await tx.clubParentSubmission.deleteMany({
      where: { id: { in: plan.signupIds }, OR: [{ decidingAt: null }, { decidingAt: { lt: new Date(now.getTime() - DECISION_CLAIM_MILLISECONDS) } }] },
    });
    if (count !== plan.signupIds.length) throw new PersonRecordsBusyError();
  }
  return plan.summary;
}

/** True when anything was removed or turned off. */
export function removedPersonRecords(summary: PersonRecordSummary) {
  return summary.healthLinks > 0 || Object.values(summary.removed).some((count) => count > 0);
}
