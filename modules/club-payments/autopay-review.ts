import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { AUTOPAY_NOT_SENT_PREFIX, STRIPE_RESEND_MAX_MS } from "@/modules/club-payments/autopay-domain";
import { ClubPaymentError } from "@/modules/club-payments/repository";

/**
 * The way out for an automatic charge that got no answer (#2366). After the time it could be repeated, staff who review
 * payments look in the church's payment account and, when the charge is not there, say so. The attempt is closed, the part
 * is never charged automatically again, and its pay link is emailed. If a confirmation arrives later after all, it is still
 * recorded by the ordinary path. Audited with ids and amounts only.
 */

export type UnansweredCharge = { attemptId: string; clubName: string; provider: string; amountCents: number; sentAt: string };

const unanswered = (now: Date) => ({
  autopayId: { not: null },
  status: "PROCESSING" as const,
  activeChargeKey: { not: null },
  providerPaymentId: null,
  createdAt: { lte: new Date(now.getTime() - STRIPE_RESEND_MAX_MS) },
});

export async function listUnansweredAutoCharges(now = new Date()): Promise<UnansweredCharge[]> {
  const rows = await getPrisma().clubCardPaymentAttempt.findMany({
    where: unanswered(now),
    orderBy: { createdAt: "asc" },
    take: 100,
    select: { id: true, provider: true, amountCents: true, createdAt: true, charge: { select: { organization: { select: { name: true } } } } },
  });
  return rows.map((row) => ({ attemptId: row.id, clubName: row.charge.organization.name, provider: row.provider, amountCents: row.amountCents, sentAt: row.createdAt.toISOString() }));
}

export async function confirmAutoChargeNotMade(attemptId: string, actorUserId: string, now = new Date()): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClubCardPaymentAttempt" WHERE "id" = ${attemptId} FOR UPDATE`;
    const attempt = await tx.clubCardPaymentAttempt.findFirst({
      where: { ...unanswered(now), id: attemptId },
      select: { id: true, organizationId: true, chargeId: true, autopayId: true, amountCents: true },
    });
    if (!attempt?.autopayId) throw new ClubPaymentError("NOT_FOUND", "That charge is no longer waiting for an answer. Reload the page.");
    await tx.clubCardPaymentAttempt.updateMany({
      where: { id: attempt.id, status: "PROCESSING", providerPaymentId: null },
      data: { status: "FAILED", activeChargeKey: null, failureCode: `${AUTOPAY_NOT_SENT_PREFIX}STAFF_CONFIRMED`, failureMessage: "Staff confirmed that nothing was charged.", completedAt: now, payerEmail: null },
    });
    await tx.clubAutopayItem.updateMany({ where: { autopayId: attempt.autopayId, chargeId: attempt.chargeId, gaveUpAt: null }, data: { gaveUpAt: now, gaveUpReason: "UNCONFIRMED" } });
    await writeAuditLog({
      actorUserId,
      action: "CLUB_AUTOPAY_NOT_CHARGED_CONFIRMED",
      entityType: "ClubCharge",
      entityId: attempt.chargeId,
      summary: "Staff confirmed an unanswered automatic charge was not made.",
      metadata: { organizationId: attempt.organizationId, chargeId: attempt.chargeId, attemptId: attempt.id, amountCents: attempt.amountCents },
    }, tx);
  });
}
