import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { clubAutopayEnabled } from "@/modules/club-payments/autopay-domain";
import { autopayPayLinkEmail, CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY, type PayLinkReason } from "@/modules/club-payments/autopay-email";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calendarDateIn, formatLongDate } from "@/modules/calendar/domain";
import { conferenceHour } from "@/modules/club-calendar/domain";
import {
  CLUB_CHARGE_PLAN_DUE_TEMPLATE_KEY,
  CLUB_CHARGE_PLAN_REMINDER_TEMPLATE_KEY,
  clubChargePlanEmail,
} from "@/modules/club-payments/charge-email";
import { payUrlFor } from "@/modules/club-payments/charge-repository";
import { STALE_ATTEMPT_MS } from "@/modules/club-payments/charge-domain";
import { reconcileStaleClubAttempts } from "@/modules/club-payments/charge-reconcile";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import { PLAN_EMAIL_RUN_CAP, PLAN_RECONCILE_BUDGET_MS, PLAN_RECONCILE_CAP, PLAN_REMINDER_AFTER_DAYS } from "@/modules/club-payments/plan-domain";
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
 * A queued email is checked again as it goes out (`cancelClubPlanEmailIfObsolete`): one that would carry a replaced link,
 * or go while the part cannot be paid, is cancelled and its claim given back so a later sweep sends a fresh one.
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
    // A part that will be charged automatically gets no pay link (#2366). Stopped, failed or given up, it gets one again.
    ...(clubAutopayEnabled() ? { autopayItems: { none: { gaveUpAt: null, autopay: { status: "ACTIVE" as const } } } } : {}),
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
      where: { ...conferenceClubWhere(), id: { in: organizationIds }, clubOptionalFeatures: { some: { featureKey: CARD_PAYMENTS_FEATURE_KEY } } },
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

/** Waits for `work` no longer than `ms`. A lookup still running then finishes on its own; it is safe to repeat. */
async function withinTime(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

/**
 * Frees due parts held by an abandoned card payment, so they can be emailed again. A payment with a provider id is looked
 * up at the provider (`reconcileStaleClubAttempts`). One without an id is closed, by the pay route's own staleness rule,
 * only for Stripe and PayPal: their payer pays on a page whose address we never received, so nothing can have been
 * charged. A Square send without an id may have gone through, so it is left alone here. Lookups need the attempt's
 * connection to be live, and together get a short time budget, so a slow provider cannot hold up the sweep.
 */
async function settleStuckPayments(now: Date): Promise<void> {
  const prisma = getPrisma();
  const before = new Date(now.getTime() - STALE_ATTEMPT_MS);
  const stuck = await prisma.clubCardPaymentAttempt.findMany({
    where: {
      status: "PROCESSING",
      activeChargeKey: { not: null },
      createdAt: { lt: before },
      charge: { planId: { not: null }, status: "OPEN", dueDate: { lte: calendarDateIn(now) }, plan: { cancelledAt: null } },
      OR: [
        { providerPaymentId: { not: null }, connection: { status: { not: "DISCONNECTED" } } },

        // Never an automatic charge (#2366): with no id it may still have gone through.
        { providerPaymentId: null, provider: { in: ["STRIPE", "PAYPAL"] }, autopayId: null },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: PLAN_RECONCILE_CAP,
    select: { id: true, chargeId: true, providerPaymentId: true },
  });
  const deadline = Date.now() + PLAN_RECONCILE_BUDGET_MS;
  for (const attempt of stuck) {
    if (attempt.providerPaymentId) {
      const left = deadline - Date.now();
      // Out of time: the rest are looked up on a later sweep.
      if (left > 0) await withinTime(reconcileStaleClubAttempts({ chargeId: attempt.chargeId }, { now }), left);
      continue;
    }
    await prisma.clubCardPaymentAttempt.updateMany({
      where: { id: attempt.id, status: "PROCESSING", providerPaymentId: null, lastRequestedAt: { lt: before } },
      data: { status: "FAILED", activeChargeKey: null, failureCode: "NO_RESPONSE", failureMessage: "The provider never answered, so the attempt was closed.", completedAt: now, payerEmail: null },
    });
  }
}

export async function sendDueClubPaymentPlanEmails(options: { now?: Date } = {}): Promise<ClubPlanEmailResult> {
  const now = options.now ?? new Date();
  const result: ClubPlanEmailResult = { status: "RAN", dueSent: 0, reminded: 0, failed: 0, delivered: 0 };
  const prisma = getPrisma();
  // The payer's address is only for these emails, so it goes once no part is waiting to be paid.
  await prisma.clubPaymentPlan.updateMany({ where: { payerEmail: { not: null }, charges: { none: { status: "OPEN" } } }, data: { payerEmail: null } });
  if (conferenceHour(now) < PLAN_EMAIL_START_HOUR) return { ...result, status: "NOT_DUE" };
  if (!isAccountEmailConfigured()) return { ...result, status: "EMAIL_NOT_CONFIGURED" };

  try {
    await settleStuckPayments(now);
  } catch (error) {
    // The parts stay held; the emails for the others still go.
    logError("Stuck card payments on payment plans could not be looked up", error);
  }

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
            plan: { select: { payerEmail: true, partCount: true, autopayOffered: true } },
            autopayItems: { where: { gaveUpAt: { not: null }, autopay: { status: "ACTIVE" } }, select: { gaveUpReason: true, autopay: { select: { payerEmail: true } } }, take: 1 },
          },
        });
        if (!charge?.plan?.payerEmail || !charge.planId || !charge.dueDate) return null;
        const kind = charge.dueEmailSentAt ? "REMINDER" as const : "DUE" as const;
        const column = kind === "DUE" ? "dueEmailSentAt" : "lateReminderSentAt";
        const token = createOpaqueToken();
        const payTokenHash = hashOpaqueToken(token);
        const claimed = await tx.clubCharge.updateMany({
          where: { id: part.id, status: "OPEN", [column]: null },
          data: { [column]: now, payTokenHash },
        });
        if (claimed.count === 0) return null;
        // A part whose pay link goes out is never charged automatically afterwards, whatever happens to the switch or the
        // permission (#2366).
        if (charge.plan.autopayOffered) {
          await tx.clubAutopayItem.updateMany({ where: { chargeId: part.id, gaveUpAt: null, autopay: { status: { in: ["PENDING", "ACTIVE"] } } }, data: { gaveUpAt: now, gaveUpReason: "PAY_LINK_SENT" } });
        }
        // Emails for a part automatic charging gave up on go to whoever agreed to the charges; the first one says why.
        const consented = (charge as unknown as { autopayItems?: { gaveUpReason: PayLinkReason | "PAY_LINK_SENT" | null; autopay: { payerEmail: string | null } }[] }).autopayItems?.[0];
        const reason = kind === "DUE" && consented?.gaveUpReason && consented.gaveUpReason !== "PAY_LINK_SENT" ? consented.gaveUpReason : null;
        const templateKey = reason ? CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY : kind === "DUE" ? CLUB_CHARGE_PLAN_DUE_TEMPLATE_KEY : CLUB_CHARGE_PLAN_REMINDER_TEMPLATE_KEY;
        const content = reason ? autopayPayLinkEmail({
          clubName,
          description: charge.description,
          amountCents: charge.amountCents,
          sequence: charge.planSequence ?? 0,
          partCount: charge.plan.partCount,
          dueOn: formatLongDate(charge.dueDate),
          payUrl: payUrlFor(token),
          reason,
          productName: branding.productName,
        }) : clubChargePlanEmail({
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
            recipientEmail: consented?.autopay.payerEmail ?? charge.plan.payerEmail,
            recipientName: null,
            senderNameSnapshot: clubName.slice(0, 120),
            senderEmailSnapshot: sender.address,
            replyToEmailSnapshot: sender.replyTo,
            subjectSnapshot: content.subject,
            bodyTextSnapshot: content.bodyText,
            metadata: { trigger: templateKey, accountEmail: true, realDelivery: true, organizationId: charge.organizationId, clubChargeId: part.id, planId: charge.planId, payTokenHash },
            // A send given back after being cancelled is claimed again with a new link, so the link is part of the key.
            idempotencyKey: `club-plan-${kind.toLowerCase()}:${part.id}:${payTokenHash.slice(0, 24)}`,
            correlationId: randomUUID(),
            status: "PENDING",
          },
          select: { id: true },
        });
        await tx.clubCharge.update({ where: { id: part.id }, data: kind === "DUE" ? { dueEmailMessageId: message.id } : { lateReminderMessageId: message.id }, select: { id: true } });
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

/**
 * Cancels a plan email that must not go after all, and says whether it did. A paid or cancelled part needs no other email.
 * A replaced link, a payment being confirmed or a club that cannot take card payments only holds it back: the claim is
 * given back in the same transaction, so a later sweep sends a fresh link.
 */
export async function cancelClubPlanEmailIfObsolete(message: { id: string; lockToken: string | null; metadata?: unknown }): Promise<boolean> {
  const metadata = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata) ? message.metadata as Record<string, unknown> : {};
  const chargeId = typeof metadata.clubChargeId === "string" ? metadata.clubChargeId : null;
  const prisma = getPrisma();
  const charge = chargeId
    ? await prisma.clubCharge.findUnique({
      where: { id: chargeId },
      select: { organizationId: true, status: true, payTokenHash: true, plan: { select: { cancelledAt: true } }, cardAttempts: { where: { activeChargeKey: { not: null } }, select: { id: true }, take: 1 } },
    })
    : null;
  let note: string | null = null;
  let sendAgain = false;
  if (!charge || charge.status !== "OPEN" || charge.plan?.cancelledAt) {
    note = "The payment was paid or cancelled before this email went out, so it was not sent.";
  } else {
    if (charge.payTokenHash !== metadata.payTokenHash) note = "A newer pay link replaced the one in this email, so it was not sent.";
    else if (charge.cardAttempts.length > 0) note = "A card payment was being confirmed, so this email was not sent.";
    else if (!(await clubsThatCanBePaid([charge.organizationId])).has(charge.organizationId)) note = "The club could not take card payments, so this email was not sent.";
    sendAgain = note !== null;
  }
  if (!note) return false;
  await prisma.$transaction(async (tx) => {
    const cancelled = await tx.messageOutbox.updateMany({
      where: { id: message.id, status: "PROCESSING", lockToken: message.lockToken },
      data: { status: "CANCELLED", lockedAt: null, lockToken: null, lastError: note },
    });
    if (cancelled.count !== 1 || !sendAgain || !chargeId) return;
    // Only the claim this very message holds is given back, and never the due email's once the reminder has gone.
    await tx.clubCharge.updateMany({ where: { id: chargeId, dueEmailMessageId: message.id, lateReminderSentAt: null }, data: { dueEmailSentAt: null, dueEmailMessageId: null } });
    await tx.clubCharge.updateMany({ where: { id: chargeId, lateReminderMessageId: message.id }, data: { lateReminderSentAt: null, lateReminderMessageId: null } });
  });
  return true;
}
