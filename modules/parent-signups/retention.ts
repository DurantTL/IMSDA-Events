import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";
import { lockRetentionHoldsForRemoval } from "@/modules/legal-holds/removal-guard";
import { DECISION_CLAIM_MILLISECONDS } from "@/modules/parent-signups/domain";
import { childNameMatches } from "@/modules/people/anonymization-records";

export const PARENT_SIGNUP_RETENTION_DAYS = 90;
const BATCH = 500;

/**
 * The sign-ups the retention period applies to: never approved and still waiting or declined, or declined by the
 * conference over an approval. An approved child keeps their sign-up, also when a later change to it was declined.
 */
function expiredSignups(now: Date): Prisma.ClubParentSubmissionWhereInput {
  return {
    AND: [
      {
        OR: [
          { status: "DECLINED", OR: [{ firstApprovedAt: null }, { staffOverrideReason: { not: "" } }] },
          { status: "PENDING", firstApprovedAt: null },
        ],
      },
      // Not while a decision on it is being applied.
      { OR: [{ decidingAt: null }, { decidingAt: { lt: new Date(now.getTime() - DECISION_CLAIM_MILLISECONDS) } }] },
    ],
  };
}

/** Not linked to anyone on a roster, so only what was typed says who it is about. */
const UNLINKED: Prisma.ClubParentSubmissionWhereInput = { OR: [{ rosterMemberId: null }, { rosterMember: { is: { personId: null } } }] };

/**
 * Unlinked sign-ups that could be about a held person, so they are kept when unsure: the same child name, whatever the
 * club or birth date; or, for a held person who is already anonymized, a birth date from one of their roster rows.
 */
async function possiblyHeldIds(tx: Prisma.TransactionClient, heldPeople: string[], where: Prisma.ClubParentSubmissionWhereInput) {
  if (heldPeople.length === 0) return [];
  const people = await tx.person.findMany({ where: { id: { in: heldPeople } }, select: { id: true, firstName: true, lastName: true, anonymizedAt: true } });
  const named = people.filter((person) => !person.anonymizedAt);
  const rows = await tx.clubRosterMember.findMany({
    where: { personId: { in: people.filter((person) => person.anonymizedAt).map((person) => person.id) } },
    select: { sealedBirthDate: true },
  });
  const birthDates = new Set(rows.map((row) => openBirthDateOrNull(row.sealedBirthDate)).filter(Boolean));
  const candidates = await tx.clubParentSubmission.findMany({
    where: { AND: [where, UNLINKED] },
    select: { id: true, childFirstName: true, childLastName: true, sealedBirthDate: true },
  });
  return candidates
    .filter((candidate) => named.some((person) => childNameMatches(candidate, person)) || birthDates.has(openBirthDateOrNull(candidate.sealedBirthDate)))
    .map((candidate) => candidate.id);
}

/**
 * Deletes parent sign-ups that are declined, or were never approved, once the event ended more than 90 days ago (owner
 * decision, December 24). A legal hold on the event, or on a person the sign-up is or could be about, keeps it.
 *
 * Idempotent: each run takes at most one batch and audits counts per event, never a name or a sign-up id. The scheduled
 * sweep calls it on every pass until nothing is left.
 */
export async function deleteExpiredParentSignups(now = new Date()): Promise<{ deleted: number; events: number }> {
  const cutoff = new Date(now.getTime() - PARENT_SIGNUP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired = expiredSignups(now);
  return getPrisma().$transaction(async (tx) => {
    await lockRetentionHoldsForRemoval(tx);
    const ended = await tx.event.findMany({ where: { endsAt: { lt: cutoff } }, select: { id: true } });
    if (ended.length === 0) return { deleted: 0, events: 0 };
    const holds = await loadActiveHoldTargets(tx);
    const eventIds = ended.map((event) => event.id).filter((id) => !holds.eventIds.has(id));
    if (eventIds.length === 0) return { deleted: 0, events: 0 };
    const heldPeople = [...holds.personIds];
    const due: Prisma.ClubParentSubmissionWhereInput = { AND: [expired, { eventId: { in: eventIds } }] };
    const keptIds = await possiblyHeldIds(tx, heldPeople, due);
    const notHeld: Prisma.ClubParentSubmissionWhereInput[] = heldPeople.length === 0 ? [] : [
      { OR: [{ keptForPersonId: null }, { keptForPersonId: { notIn: heldPeople } }] },
      { OR: [{ rosterMemberId: null }, { rosterMember: { is: { OR: [{ personId: null }, { personId: { notIn: heldPeople } }] } } }] },
      { id: { notIn: keptIds } },
    ];
    const rows = await tx.clubParentSubmission.findMany({
      where: { AND: [due, ...notHeld] },
      select: { id: true, eventId: true },
      orderBy: { id: "asc" },
      take: BATCH,
    });
    let deleted = 0;
    let events = 0;
    for (const eventId of new Set(rows.map((row) => row.eventId))) {
      const ids = rows.filter((row) => row.eventId === eventId).map((row) => row.id);
      // The conditions are repeated, so a sign-up approved or being decided since the read stays.
      const { count } = await tx.clubParentSubmission.deleteMany({ where: { AND: [expired, { id: { in: ids } }] } });
      if (count === 0) continue;
      deleted += count;
      events += 1;
      await writeAuditLog({
        eventId, action: "PARENT_SIGNUPS_EXPIRED", entityType: "ClubParentSubmission", entityId: eventId,
        summary: "Deleted declined and never-approved parent sign-ups after the retention period.", metadata: { count },
      }, tx);
    }
    return { deleted, events };
  });
}
