import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { autopayAvailability } from "@/modules/club-payments/autopay-repository";
import { stopClubAutopays } from "@/modules/club-payments/autopay-stop";
import { addDays, calendarDateIn } from "@/modules/calendar/domain";
import { assertCanMakeCharges, auditFields, ClubChargeError, whoColumns } from "@/modules/club-payments/charge-repository";
import { PLAN_DUE_DAYS_MAX, splitPlanTotal, type CreateClubPaymentPlanInput } from "@/modules/club-payments/plan-domain";
import type { ClubPaymentActor } from "@/modules/club-payments/repository";

/**
 * Club payment plans (#2289), the director side: make one (its parts are ordinary club charges with no pay link yet; the
 * link is made when the part is emailed, or by the director's "New pay link"), and cancel its unpaid parts. Permissions
 * and checks are the same as for a charge. Another club's plan is "not found". Audits carry ids and amounts only.
 */

export async function createClubPaymentPlan(
  organizationId: string,
  input: CreateClubPaymentPlanInput,
  actor: ClubPaymentActor,
  now = new Date(),
): Promise<{ id: string }> {
  // Dates are checked to be in ascending order by the schema, so the first is the earliest.
  if (input.dueDates[0]! < calendarDateIn(now)) throw new ClubChargeError("DATE_IN_PAST", "The first due date can't be in the past.");
  if (input.dueDates[input.dueDates.length - 1]! > addDays(calendarDateIn(now), PLAN_DUE_DAYS_MAX)) throw new ClubChargeError("DATE_TOO_FAR", "Due dates must be within one year from today.");
  const who = whoColumns(actor);
  const amounts = splitPlanTotal(input.totalCents, input.dueDates.length);
  const id = await getPrisma().$transaction(async (tx) => {
    await assertCanMakeCharges(tx, organizationId, input.rosterMemberId);
    if (input.autopayOffered && !(await autopayAvailability(organizationId, tx)).available) {
      throw new ClubChargeError("CARD_NOT_AVAILABLE", "Automatic charges can't be offered on this plan right now. Turn that box off and try again.");
    }
    const plan = await tx.clubPaymentPlan.create({
      data: {
        organizationId,
        rosterMemberId: input.rosterMemberId ?? null,
        description: input.description,
        totalCents: input.totalCents,
        payerPaysCardFee: input.payerPaysCardFee,
        payerEmail: input.payerEmail,
        partCount: amounts.length,
        ...(input.autopayOffered ? { autopayOffered: true } : {}),
        createdByAccountId: who.accountId,
        createdByUserId: who.userId,
      },
      select: { id: true },
    });
    await tx.clubCharge.createMany({
      data: amounts.map((amountCents, index) => ({
        organizationId,
        rosterMemberId: input.rosterMemberId ?? null,
        description: input.description,
        amountCents,
        payerPaysCardFee: input.payerPaysCardFee,
        sourceKind: "MANUAL" as const,
        planId: plan.id,
        planSequence: index + 1,
        dueDate: input.dueDates[index]!,
        createdByAccountId: who.accountId,
        createdByUserId: who.userId,
        updatedByAccountId: who.accountId,
        updatedByUserId: who.userId,
      })),
    });
    const audit = auditFields(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_PAYMENT_PLAN_CREATED",
      entityType: "ClubPaymentPlan",
      entityId: plan.id,
      summary: "Made a club payment plan.",
      metadata: { organizationId, planId: plan.id, totalCents: input.totalCents, partCount: amounts.length, payerPaysCardFee: input.payerPaysCardFee, ...audit.metadata },
    }, tx);
    return plan.id;
  });
  return { id };
}

/**
 * Cancels every unpaid part of a plan, ending its pay link. Paid parts stay paid. A part with a payment being confirmed is
 * left alone and counted; if that is true of all of them, nothing changes. The payer's address is dropped once nothing is
 * left to pay.
 */
export async function cancelUnpaidPlanParts(
  organizationId: string,
  planId: string,
  actor: ClubPaymentActor,
  now = new Date(),
): Promise<{ cancelled: number; leftAlone: number }> {
  const who = whoColumns(actor);
  return getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClubPaymentPlan" WHERE "id" = ${planId} AND "organizationId" = ${organizationId} FOR UPDATE`;
    const plan = await tx.clubPaymentPlan.findFirst({ where: { id: planId, organizationId }, select: { id: true, autopayOffered: true } });
    if (!plan) throw new ClubChargeError("NOT_FOUND", "That payment plan could not be found.");
    const open = await tx.clubCharge.findMany({ where: { planId, organizationId, status: "OPEN" }, orderBy: { planSequence: "asc" }, select: { id: true } });
    let cancelled = 0;
    let cancelledCents = 0;
    let leftAlone = 0;
    for (const { id } of open) {
      // The same row lock the pay route takes, so a payment cannot start between the check and the cancel.
      await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${id} FOR UPDATE`;
      const part = await tx.clubCharge.findFirst({ where: { id, organizationId, status: "OPEN" }, select: { amountCents: true } });
      if (!part) continue;
      const active = await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId: id, activeChargeKey: { not: null } }, select: { id: true } });
      if (active) {
        leftAlone += 1;
        continue;
      }
      await tx.clubCharge.update({
        where: { id },
        data: { status: "CANCELLED", cancelledAt: now, payTokenHash: null, updatedByAccountId: who.accountId, updatedByUserId: who.userId },
        select: { id: true },
      });
      cancelled += 1;
      cancelledCents += part.amountCents;
    }
    if (cancelled === 0) {
      if (leftAlone > 0) throw new ClubChargeError("PAYMENT_IN_PROGRESS", "A card payment for this plan is being confirmed. Try again in a few minutes.");
      throw new ClubChargeError("WRONG_STATE", "This plan has no unpaid payments to cancel.");
    }
    await tx.clubPaymentPlan.update({ where: { id: planId }, data: { cancelledAt: now, ...(leftAlone === 0 ? { payerEmail: null } : {}) }, select: { id: true } });
    const audit = auditFields(actor);
    // Cancelling a plan also ends any permission to charge for it (#2366).
    if (plan.autopayOffered) await stopClubAutopays(tx, { planId, organizationId }, "PLAN_CANCELLED", now, audit);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_PAYMENT_PLAN_CANCELLED",
      entityType: "ClubPaymentPlan",
      entityId: planId,
      summary: "Cancelled the unpaid payments of a club payment plan.",
      metadata: { organizationId, planId, cancelledParts: cancelled, cancelledCents, leftAlone, ...audit.metadata },
    }, tx);
    return { cancelled, leftAlone };
  });
}
