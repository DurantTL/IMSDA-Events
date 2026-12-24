import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";
import { lockRetentionHoldsForRemoval } from "@/modules/legal-holds/removal-guard";
import { unlinkedSignupsForPerson } from "@/modules/people/anonymization-records";

export const PARENT_SIGNUP_RETENTION_DAYS = 90;
const BATCH = 500;

/**
 * Deletes parent sign-ups that are declined, or were never approved, once the event ended more than 90 days ago (owner
 * decision, December 24). A change waiting on an approved sign-up is kept. A legal hold on the event, or on the person
 * the sign-up is about, keeps it.
 *
 * Idempotent: each run takes at most one batch and audits counts per event, never a name or a sign-up id. The scheduled
 * sweep calls it on every pass until nothing is left.
 */
export async function deleteExpiredParentSignups(now = new Date()): Promise<{ deleted: number; events: number }> {
  const cutoff = new Date(now.getTime() - PARENT_SIGNUP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired: Prisma.ClubParentSubmissionWhereInput = { OR: [{ status: "DECLINED" }, { status: "PENDING", firstApprovedAt: null }] };
  return getPrisma().$transaction(async (tx) => {
    await lockRetentionHoldsForRemoval(tx);
    const ended = await tx.event.findMany({ where: { endsAt: { lt: cutoff } }, select: { id: true } });
    if (ended.length === 0) return { deleted: 0, events: 0 };
    const holds = await loadActiveHoldTargets(tx);
    const eventIds = ended.map((event) => event.id).filter((id) => !holds.eventIds.has(id));
    if (eventIds.length === 0) return { deleted: 0, events: 0 };
    const heldSignupIds: string[] = [];
    const heldPeople = [...holds.personIds];
    for (const personId of heldPeople) {
      const rows = await tx.clubRosterMember.findMany({ where: { personId }, select: { id: true, organizationId: true, sealedBirthDate: true } });
      heldSignupIds.push(...(await unlinkedSignupsForPerson(tx, personId, rows)).map((signup) => signup.id));
    }
    const rows = await tx.clubParentSubmission.findMany({
      where: {
        AND: [
          expired,
          { eventId: { in: eventIds }, id: { notIn: heldSignupIds } },
          ...(heldPeople.length > 0 ? [{ OR: [{ rosterMemberId: null }, { rosterMember: { is: { OR: [{ personId: null }, { personId: { notIn: heldPeople } }] } } }] }] : []),
        ],
      },
      select: { id: true, eventId: true },
      orderBy: { id: "asc" },
      take: BATCH,
    });
    let deleted = 0;
    let events = 0;
    for (const eventId of new Set(rows.map((row) => row.eventId))) {
      const ids = rows.filter((row) => row.eventId === eventId).map((row) => row.id);
      // The status condition is repeated, so a sign-up approved since the read stays.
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
