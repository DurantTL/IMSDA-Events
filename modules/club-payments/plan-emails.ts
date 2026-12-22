import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calendarDateIn, formatLongDate } from "@/modules/calendar/domain";
import { conferenceHour } from "@/modules/club-calendar/domain";
import {
  CLUB_CHARGE_PLAN_DUE_TEMPLATE_KEY,
  CLUB_CHARGE_PLAN_REMINDER_TEMPLATE_KEY,
  clubChargePlanEmail,
} from "@/modules/club-payments/charge-email";
import { payUrlFor } from "@/modules/club-payments/charge-repository";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import { PLAN_EMAIL_RUN_CAP, PLAN_REMINDER_AFTER_DAYS } from "@/modules/club-payments/plan-domain";
import { clubProviderPayReady } from "@/modules/club-payments/provider-readiness";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * The payment plan emails (#2289), run by the scheduled outbox sweep. From 8 a.m. Central, a part whose due date has come
 * is emailed its pay link once, and if it is still unpaid 7 days after that first email, one reminder.
 *
 * Nothing is sent, and nothing is used up, while the part is paid or cancelled, a payment is being confirmed, or the club
 * cannot take card payments (inactive, feature off, connection not approved or not set up); a later sweep tries again.
 *
 * Why it cannot send twice: the claim is the `dueEmailSentAt` or `lateReminderSentAt` column, set only while still empty, in
 * the transaction that queues the email, under the same row lock the pay route takes. A link is kept only as a hash, so each
 * email makes a new one, which the outbox row alone holds.
 */

export const PLAN_EMAIL_START_HOUR = 8;

export type ClubPlanEmailResult = {
  status: "NOT_DUE" | "EMAIL_NOT_CONFIGURED" | "RAN";
  dueSent: number;
  reminded: number;
  failed: number;
  delivered: number;
};

/** The parts wanting an email now, whatever the club: the due one not yet sent, or the reminder a week after it. */
function wantedParts(now: Date): Prisma.ClubChargeWhereInput {
  return {
    planId: { not: null },
    status: "OPEN",
    plan: { cancelledAt: null, payerEmail: { not: null } },
    cardAttempts: { none: { activeChargeKey: { not: null } } },
    OR: [
      { dueEmailSentAt: null, dueDate: { lte: calendarDateIn(now) } },
      { dueEmailSentAt: { lte: new Date(now.getTime() - PLAN_REMINDER_AFTER_DAYS * 24 * 60 * 60 * 1000) }, lateReminderSentAt: null },
    ],
  };
}

/** The clubs among `organizationIds` that can take a card payment right now, with their names. */
async function clubsThatCanBePaid(organizationIds: string[]): Promise<Map<string, string>> {
  const prisma = getPrisma();
  const [clubs, connections] = await Promise.all([
    prisma.organization.findMany({
      where: { id: { in: organizationIds }, type: "CLUB", isActive: true, clubOptionalFeatures: { some: { featureKey: CARD_PAYMENTS_FEATURE_KEY } } },
      select: { id: true, name: true },
    }),
    prisma.clubPaymentConnection.findMany({
      where: { organizationId: { in: organizationIds }, status: "APPROVED" },
      select: { organizationId: true, provider: true, providerAccountId: true, providerLocationId: true },
    }),
  ]);
  const ready = new Set(connections.filter((c) => c.providerAccountId && c.providerLocationId && clubProviderPayReady(c.provider)).map((c) => c.organizationId));
  return new Map(clubs.filter((club) => ready.has(club.id)).map((club) => [club.id, club.name]));
}

export async function sendDueClubPaymentPlanEmails(options: { now?: Date } = {}): Promise<ClubPlanEmailResult> {
  const now = options.now ?? new Date();
  const result: ClubPlanEmailResult = { status: "RAN", dueSent: 0, reminded: 0, failed: 0, delivered: 0 };
  const prisma = getPrisma();
  // The payer's address is only for these emails, so it goes once no part is waiting to be paid.
  await prisma.clubPaymentPlan.updateMany({ where: { payerEmail: { not: null }, charges: { none: { status: "OPEN" } } }, data: { payerEmail: null } });
  if (conferenceHour(now) < PLAN_EMAIL_START_HOUR) return { ...result, status: "NOT_DUE" };
  if (!isAccountEmailConfigured()) return { ...result, status: "EMAIL_NOT_CONFIGURED" };

  const waiting = await prisma.clubCharge.findMany({ where: wantedParts(now), distinct: ["organizationId"], select: { organizationId: true } });
  if (waiting.length === 0) return result;
  const clubs = await clubsThatCanBePaid(waiting.map((row) => row.organizationId));
  if (clubs.size === 0) return result;
  // Only clubs that can be paid are looked at, so a paused club cannot use up the run.
  const parts = await prisma.clubCharge.findMany({
    where: { ...wantedParts(now), organizationId: { in: [...clubs.keys()] } },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    take: PLAN_EMAIL_RUN_CAP,
    select: { id: true, organizationId: true },
  });

  const branding = await loadBranding();
  const sender = getAccountEmailSender(branding);
  const messageIds: string[] = [];
  for (const part of parts) {
    const clubName = clubs.get(part.organizationId)!;
    try {
      const sent = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${part.id} FOR UPDATE`;
        const charge = await tx.clubCharge.findFirst({
          where: { AND: [wantedParts(now), { id: part.id }] },
          select: {
            organizationId: true,
            planId: true,
            planSequence: true,
            dueDate: true,
            dueEmailSentAt: true,
            description: true,
            amountCents: true,
            plan: { select: { payerEmail: true, partCount: true } },
          },
        });
        if (!charge?.plan?.payerEmail || !charge.planId || !charge.dueDate) return null;
        const kind = charge.dueEmailSentAt ? "REMINDER" as const : "DUE" as const;
        const column = kind === "DUE" ? "dueEmailSentAt" : "lateReminderSentAt";
        const token = createOpaqueToken();
        const claimed = await tx.clubCharge.updateMany({
          where: { id: part.id, status: "OPEN", [column]: null },
          data: { [column]: now, payTokenHash: hashOpaqueToken(token) },
        });
        if (claimed.count === 0) return null;
        const templateKey = kind === "DUE" ? CLUB_CHARGE_PLAN_DUE_TEMPLATE_KEY : CLUB_CHARGE_PLAN_REMINDER_TEMPLATE_KEY;
        const content = clubChargePlanEmail({
          kind,
          clubName,
          description: charge.description,
          amountCents: charge.amountCents,
          sequence: charge.planSequence ?? 0,
          partCount: charge.plan.partCount,
          dueOn: formatLongDate(charge.dueDate),
          payUrl: payUrlFor(token),
          productName: branding.productName,
        });
        const message = await tx.messageOutbox.create({
          data: {
            eventId: null,
            templateKey,
            recipientKind: "ACCOUNT",
            recipientEmail: charge.plan.payerEmail,
            recipientName: null,
            senderNameSnapshot: clubName.slice(0, 120),
            senderEmailSnapshot: sender.address,
            replyToEmailSnapshot: sender.replyTo,
            subjectSnapshot: content.subject,
            bodyTextSnapshot: content.bodyText,
            metadata: { trigger: templateKey, accountEmail: true, realDelivery: true, organizationId: charge.organizationId, clubChargeId: part.id, planId: charge.planId },
            idempotencyKey: `club-plan-${kind.toLowerCase()}:${part.id}`,
            correlationId: randomUUID(),
            status: "PENDING",
          },
          select: { id: true },
        });
        await writeAuditLog({
          action: kind === "DUE" ? "CLUB_PAYMENT_PLAN_DUE_EMAILED" : "CLUB_PAYMENT_PLAN_REMINDER_EMAILED",
          entityType: "ClubCharge",
          entityId: part.id,
          summary: kind === "DUE" ? "Queued the pay link for a payment that came due." : "Queued the reminder for an unpaid payment.",
          metadata: { organizationId: charge.organizationId, chargeId: part.id, planId: charge.planId, amountCents: charge.amountCents, messageId: message.id },
        }, tx);
        return { kind, messageId: message.id };
      });
      if (!sent) continue;
      if (sent.kind === "DUE") result.dueSent += 1;
      else result.reminded += 1;
      messageIds.push(sent.messageId);
    } catch (error) {
      result.failed += 1;
      logError("A payment plan email could not be queued", error, { organizationId: part.organizationId, chargeId: part.id });
    }
  }

  if (messageIds.length > 0) {
    try {
      const delivery = await processAccountEmailQueue({ messageIds, limit: Math.min(messageIds.length, EMAIL_DELIVERY_BATCH_SIZE) });
      result.delivered = delivery.sentIds.length;
    } catch (error) {
      // What does not go now stays queued for the scheduled sweep.
      logError("Payment plan emails were queued but could not be delivered immediately", error);
    }
  }
  return result;
}

/** Why a queued plan email must not go after all, or null when the part is still waiting to be paid. */
export async function clubPlanEmailObsoleteNote(metadata: unknown): Promise<string | null> {
  const chargeId = metadata && typeof metadata === "object" && !Array.isArray(metadata) ? (metadata as Record<string, unknown>).clubChargeId : null;
  const charge = typeof chargeId === "string"
    ? await getPrisma().clubCharge.findUnique({ where: { id: chargeId }, select: { status: true, plan: { select: { cancelledAt: true } } } })
    : null;
  return charge && charge.status === "OPEN" && !charge.plan?.cancelledAt
    ? null
    : "The payment was paid or cancelled before this email went out, so it was not sent.";
}
