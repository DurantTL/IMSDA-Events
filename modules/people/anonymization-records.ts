import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { eraseHealthRecords, eraseRosterContacts, revokeOpenHealthLinks } from "@/modules/club-rosters/repository";
import { loadActiveHoldTargets, type ActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";

/**
 * The club records about a person that an anonymization removes: parent sign-ups and invitations, roster guardian,
 * parent and member contacts, the live health record, and open health links. Records under a legal hold are kept:
 *
 * - a hold on the person keeps everything;
 * - a hold on an event keeps that event's sign-ups and invitations, and, when the person is registered for that event,
 *   their contacts and health record too.
 *
 * Open health links are turned off either way, because that deletes nothing. A sign-up not linked to the roster is
 * removed only when club, name and birth date all match; anything less certain stays. The screen's counts and the
 * removal are made from the same plan. Counts only: no value is returned or logged.
 */

export type PersonRecordCounts = { parentSignups: number; parentInvitations: number; contacts: number; healthRecords: number };
export type PersonRecordSummary = { removed: PersonRecordCounts; kept: PersonRecordCounts; healthLinks: number };

type Client = PrismaClient | Prisma.TransactionClient;

type RosterRow = { id: string; organizationId: string; sealedBirthDate: string | null };

type PersonName = { firstName: string; lastName: string };

/** A name as two entries of the same name are compared. */
function comparableName(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

/**
 * Whether an unlinked sign-up's child could be this person, whatever the club or birth date. A sign-up with no last name
 * (a completion invitation) is compared by first name. Used only to keep records, never to remove them.
 */
export function childNameMatches(signup: { childFirstName: string; childLastName: string }, person: PersonName) {
  const lastName = comparableName(signup.childLastName);
  return comparableName(signup.childFirstName) === comparableName(person.firstName)
    && (lastName === "" || lastName === comparableName(person.lastName));
}

/**
 * Sign-ups never linked to a roster row that carry this person's name. `rosterMemberId` is set when the same rule
 * approval uses also matches (same club and birth date); only those are removed. Needs the person's name, so it finds
 * nothing once they are anonymized.
 */
async function unlinkedSignupsNamed(client: Client, personId: string, rows: RosterRow[]) {
  const person = await client.person.findUnique({ where: { id: personId }, select: { firstName: true, lastName: true, anonymizedAt: true } });
  if (!person || person.anonymizedAt) return [];
  const candidates = await client.clubParentSubmission.findMany({
    where: { rosterMemberId: null },
    select: { id: true, eventId: true, organizationId: true, childFirstName: true, childLastName: true, sealedBirthDate: true },
  });
  return candidates.filter((candidate) => childNameMatches(candidate, person)).map((candidate) => {
    const birthDate = openBirthDateOrNull(candidate.sealedBirthDate);
    const member = comparableName(candidate.childLastName) === comparableName(person.lastName) && birthDate
      ? rows.find((row) => row.organizationId === candidate.organizationId && openBirthDateOrNull(row.sealedBirthDate) === birthDate)
      : undefined;
    return { id: candidate.id, eventId: candidate.eventId, rosterMemberId: member?.id ?? null };
  });
}

async function planPersonRecords(client: Client, personId: string, targets: ActiveHoldTargets) {
  const rows: RosterRow[] = await client.clubRosterMember.findMany({ where: { personId }, select: { id: true, organizationId: true, sealedBirthDate: true } });
  const memberIds = rows.map((row) => row.id);
  const personHeld = targets.personIds.has(personId);
  const eventHeld = !personHeld && targets.eventIds.size > 0 && memberIds.length > 0
    && (await client.registrationAttendee.count({ where: { personId, eventId: { in: [...targets.eventIds] } } })) > 0;
  const keepRecords = personHeld || eventHeld;
  const inRows = { rosterMemberId: { in: memberIds } };

  const linked = memberIds.length > 0 ? await client.clubParentSubmission.findMany({ where: inRows, select: { id: true, eventId: true } }) : [];
  const named = await unlinkedSignupsNamed(client, personId, rows);
  const matched = named.filter((signup) => signup.rosterMemberId !== null);
  const removable = (row: { eventId: string }) => !personHeld && !targets.eventIds.has(row.eventId);
  const sure = [...linked, ...matched];
  const signupIds = sure.filter(removable).map((row) => row.id);
  const invitations = memberIds.length > 0 ? await client.clubParentInvitation.findMany({ where: inRows, select: { id: true, eventId: true } }) : [];
  const invitationIds = invitations.filter(removable).map((row) => row.id);

  // Kept under a hold: a matched sign-up is linked to its roster row, and under a hold on the person every sign-up that
  // could be theirs records that, because the name that finds it is about to be replaced.
  const links = matched.filter((signup) => !removable(signup)).map((signup) => ({ id: signup.id, rosterMemberId: signup.rosterMemberId! }));
  const heldIds = personHeld ? [...new Set([...linked, ...named].map((signup) => signup.id))] : [];
  const recorded = personHeld
    ? await client.clubParentSubmission.findMany({ where: { keptForPersonId: personId }, select: { id: true } })
    : [];
  const keptSignups = personHeld
    ? new Set([...heldIds, ...recorded.map((signup) => signup.id)]).size
    : sure.length - signupIds.length;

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
  return { memberIds, keepRecords, signupIds, invitationIds, links, heldIds, summary };
}

/** What an anonymization would remove and keep now. Read only. */
export async function previewPersonRecords(client: Client, personId: string) {
  return (await planPersonRecords(client, personId, await loadActiveHoldTargets(client))).summary;
}

/**
 * Removes what is not under a hold. Run inside the anonymizing transaction, after the hold table is locked and before
 * the person's name is replaced. Safe to repeat.
 */
export async function erasePersonRecords(tx: Prisma.TransactionClient, personId: string, now: Date): Promise<PersonRecordSummary> {
  const plan = await planPersonRecords(tx, personId, await loadActiveHoldTargets(tx));
  for (const link of plan.links) await tx.clubParentSubmission.updateMany({ where: { id: link.id }, data: { rosterMemberId: link.rosterMemberId } });
  if (plan.heldIds.length > 0) await tx.clubParentSubmission.updateMany({ where: { id: { in: plan.heldIds } }, data: { keptForPersonId: personId } });
  if (plan.memberIds.length > 0) {
    const inRows = { rosterMemberId: { in: plan.memberIds } };
    if (!plan.keepRecords) {
      for (const memberId of plan.memberIds) await eraseRosterContacts(tx, memberId);
      await eraseHealthRecords(tx, inRows);
    }
    await revokeOpenHealthLinks(tx, inRows, now);
  }
  if (plan.invitationIds.length > 0) await tx.clubParentInvitation.deleteMany({ where: { id: { in: plan.invitationIds } } });
  if (plan.signupIds.length > 0) await tx.clubParentSubmission.deleteMany({ where: { id: { in: plan.signupIds } } });
  return plan.summary;
}

/** True when anything was removed or turned off. */
export function removedPersonRecords(summary: PersonRecordSummary) {
  return summary.healthLinks > 0 || Object.values(summary.removed).some((count) => count > 0);
}
