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
 * Open health links are turned off either way, because that deletes nothing. The screen's counts and the removal are
 * made from the same plan. Counts only: no value is returned or logged.
 */

export type PersonRecordCounts = { parentSignups: number; parentInvitations: number; contacts: number; healthRecords: number };
export type PersonRecordSummary = { removed: PersonRecordCounts; kept: PersonRecordCounts; healthLinks: number };

type Client = PrismaClient | Prisma.TransactionClient;

type RosterRow = { id: string; organizationId: string; sealedBirthDate: string | null };

/**
 * Sign-ups never linked to a roster row that are about this person by the same rule approval uses: same club, same
 * first and last name, same birth date. Needs the person's name, so it finds nothing once they are anonymized.
 */
export async function unlinkedSignupsForPerson(client: Client, personId: string, rows: RosterRow[]) {
  if (rows.length === 0) return [];
  const person = await client.person.findUnique({ where: { id: personId }, select: { firstName: true, lastName: true, anonymizedAt: true } });
  if (!person || person.anonymizedAt) return [];
  const candidates = await client.clubParentSubmission.findMany({
    where: {
      rosterMemberId: null,
      organizationId: { in: [...new Set(rows.map((row) => row.organizationId))] },
      childFirstName: { equals: person.firstName, mode: "insensitive" },
      childLastName: { equals: person.lastName, mode: "insensitive" },
    },
    select: { id: true, eventId: true, organizationId: true, sealedBirthDate: true },
  });
  return candidates.filter((candidate) => {
    const birthDate = openBirthDateOrNull(candidate.sealedBirthDate);
    return Boolean(birthDate) && rows.some((row) => row.organizationId === candidate.organizationId && openBirthDateOrNull(row.sealedBirthDate) === birthDate);
  });
}

async function planPersonRecords(client: Client, personId: string, targets: ActiveHoldTargets) {
  const rows: RosterRow[] = await client.clubRosterMember.findMany({ where: { personId }, select: { id: true, organizationId: true, sealedBirthDate: true } });
  const memberIds = rows.map((row) => row.id);
  const personHeld = targets.personIds.has(personId);
  const eventHeld = !personHeld && targets.eventIds.size > 0 && memberIds.length > 0
    && (await client.registrationAttendee.count({ where: { personId, eventId: { in: [...targets.eventIds] } } })) > 0;
  const keepRecords = personHeld || eventHeld;
  if (memberIds.length === 0) {
    const none = { parentSignups: 0, parentInvitations: 0, contacts: 0, healthRecords: 0 };
    return { memberIds, keepRecords, signupIds: [] as string[], invitationIds: [] as string[], summary: { removed: none, kept: { ...none }, healthLinks: 0 } };
  }
  const inRows = { rosterMemberId: { in: memberIds } };
  const linked = await client.clubParentSubmission.findMany({ where: inRows, select: { id: true, eventId: true } });
  const signups = [...linked, ...(await unlinkedSignupsForPerson(client, personId, rows))];
  const invitations = await client.clubParentInvitation.findMany({ where: inRows, select: { id: true, eventId: true } });
  const removable = (row: { eventId: string }) => !personHeld && !targets.eventIds.has(row.eventId);
  const signupIds = signups.filter(removable).map((row) => row.id);
  const invitationIds = invitations.filter(removable).map((row) => row.id);
  const contacts = (await client.clubRosterGuardian.count({ where: inRows }))
    + (await client.clubRosterParent.count({ where: inRows }))
    + (await client.clubRosterMemberContact.count({ where: inRows }));
  const healthRecords = await client.healthRecord.count({ where: inRows });
  const healthLinks = await client.healthRecordLink.count({ where: { status: "OPEN", ...inRows } });
  const summary: PersonRecordSummary = {
    removed: {
      parentSignups: signupIds.length,
      parentInvitations: invitationIds.length,
      contacts: keepRecords ? 0 : contacts,
      healthRecords: keepRecords ? 0 : healthRecords,
    },
    kept: {
      parentSignups: signups.length - signupIds.length,
      parentInvitations: invitations.length - invitationIds.length,
      contacts: keepRecords ? contacts : 0,
      healthRecords: keepRecords ? healthRecords : 0,
    },
    healthLinks,
  };
  return { memberIds, keepRecords, signupIds, invitationIds, summary };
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
  if (plan.memberIds.length === 0) return plan.summary;
  const inRows = { rosterMemberId: { in: plan.memberIds } };
  if (!plan.keepRecords) {
    for (const memberId of plan.memberIds) await eraseRosterContacts(tx, memberId);
    await eraseHealthRecords(tx, inRows);
  }
  await revokeOpenHealthLinks(tx, inRows, now);
  if (plan.invitationIds.length > 0) await tx.clubParentInvitation.deleteMany({ where: { id: { in: plan.invitationIds } } });
  if (plan.signupIds.length > 0) await tx.clubParentSubmission.deleteMany({ where: { id: { in: plan.signupIds } } });
  return plan.summary;
}

/** True when the summary says anything was found. */
export function hasPersonRecords(summary: PersonRecordSummary) {
  return summary.healthLinks > 0 || [...Object.values(summary.removed), ...Object.values(summary.kept)].some((count) => count > 0);
}
