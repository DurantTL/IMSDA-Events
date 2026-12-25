import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { heldPeopleFor, heldSignupSelect, lockHeldRecords } from "@/modules/legal-holds/held-records";
import { DECISION_CLAIM_MILLISECONDS } from "@/modules/parent-signups/domain";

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

/**
 * Deletes parent sign-ups that are declined, or were never approved, once the event ended more than 90 days ago (owner
 * decision, December 24). A legal hold on the event, or on a person the sign-up is or could be about
 * (`heldPeopleFor`), keeps it.
 *
 * Idempotent: each run takes at most one batch and audits counts per event, never a name or a sign-up id. The scheduled
 * sweep calls it on every pass until nothing is left.
 */
export async function deleteExpiredParentSignups(now = new Date()): Promise<{ deleted: number; events: number }> {
  const cutoff = new Date(now.getTime() - PARENT_SIGNUP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired = expiredSignups(now);
  return getPrisma().$transaction(async (tx) => {
    const held = await lockHeldRecords(tx);
    const ended = await tx.event.findMany({ where: { endsAt: { lt: cutoff } }, select: { id: true } });
    if (ended.length === 0) return { deleted: 0, events: 0 };
    const eventIds = ended.map((event) => event.id).filter((id) => !held.eventIds.has(id));
    if (eventIds.length === 0) return { deleted: 0, events: 0 };
    const due: Prisma.ClubParentSubmissionWhereInput = { AND: [expired, { eventId: { in: eventIds } }] };
    // With a hold on a person, every due sign-up is checked before the batch is taken, so the kept ones never fill it.
    const candidates = await tx.clubParentSubmission.findMany({
      where: due,
      select: heldSignupSelect,
      orderBy: { id: "asc" },
      ...(held.people.length === 0 ? { take: BATCH } : {}),
    });
    const rows = candidates.filter((signup) => heldPeopleFor(held, signup).length === 0).slice(0, BATCH);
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
