import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError, logWarn } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { AUTOPAY_SETUP_GIVE_UP_MS, clubAutopayEnabled, consentSchedule } from "@/modules/club-payments/autopay-domain";
import { autopayConfirmationEmail, autopaySetupFailedEmail, CLUB_AUTOPAY_CONFIRMATION_TEMPLATE_KEY, CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY } from "@/modules/club-payments/autopay-email";
import { autopayStopUrl } from "@/modules/club-payments/autopay-link";
import { deliverAutopayEmails, queueAutopayEmail } from "@/modules/club-payments/autopay-outbox";
import { stopClubAutopays } from "@/modules/club-payments/autopay-stop";
import { getClubCardProcessor, type ClubCardProcessor, type SavedCard } from "@/modules/club-payments/card-adapter";
import { openAccessToken } from "@/modules/club-payments/token-store";
import { isAccountEmailConfigured } from "@/modules/communications/account-email";
import { SquareAdapterError } from "@/modules/payments/square-http";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Turning a recorded permission into a saved card (#2366). Only after the payment it was given on is confirmed. The payment
 * stands whatever happens here: if the card cannot be saved, the payer is told and pay links continue. Safe to run again
 * and from two places at once: the company gets the same idempotency keys, and only one caller can make it active.
 */

const SETUP_BATCH = 10;

export type ProcessorFor = (provider: string) => ClubCardProcessor | null;

export async function finishAutopaySetups(options: { attemptId?: string; now?: Date; processorFor?: ProcessorFor; haveTime?: () => boolean } = {}): Promise<number> {
  if (!clubAutopayEnabled()) return 0;
  const now = options.now ?? new Date();
  const processorFor = options.processorFor ?? getClubCardProcessor;
  const prisma = getPrisma();
  const pending = await prisma.clubAutopay.findMany({
    where: { status: "PENDING", ...(options.attemptId ? { setupAttemptId: options.attemptId } : {}) },
    // Least recently tried first, so rows that keep failing never fill every batch.
    orderBy: [{ companyTriedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    take: SETUP_BATCH,
    select: {
      id: true,
      organizationId: true,
      planId: true,
      connectionId: true,
      setupAttemptId: true,
      payerEmail: true,
      consentedAt: true,
      linkVersion: true,
      organization: { select: { name: true } },
      plan: { select: { description: true, cancelledAt: true } },
      connection: { select: { status: true, provider: true, providerAccountId: true, sealedAccessToken: true } },
      items: { select: { dueDate: true, totalCents: true, charge: { select: { dueEmailSentAt: true } } } },
    },
  });
  let activated = 0;
  const messageIds: string[] = [];
  const release = (id: string, reason: string) => prisma.clubAutopay.updateMany({ where: { id, status: "PENDING" }, data: { status: "FAILED", livePlanKey: null, payerEmail: null, stopReason: reason } });

  for (const autopay of pending) {
    if (options.haveTime && !options.haveTime()) break;
    try {
      await prisma.clubAutopay.updateMany({ where: { id: autopay.id }, data: { companyTriedAt: new Date() } });
      const attempt = await prisma.clubCardPaymentAttempt.findUnique({ where: { id: autopay.setupAttemptId }, select: { status: true, failureCode: true, providerPaymentId: true } });
      if (attempt?.status === "PROCESSING") continue;
      // Not paid, or paid into something staff must look at: nothing is saved.
      if (!attempt || attempt.status !== "SUCCEEDED" || attempt.failureCode || !attempt.providerPaymentId) {
        await release(autopay.id, "PAYMENT_FAILED");
        continue;
      }
      const connection = autopay.connection;
      if (autopay.plan.cancelledAt || connection.status === "DISCONNECTED") {
        await prisma.$transaction((tx) => stopClubAutopays(tx, { id: autopay.id }, autopay.plan.cancelledAt ? "PLAN_CANCELLED" : "DISCONNECTED", now));
        continue;
      }
      let card: SavedCard | null = null;
      try {
        const processor = processorFor(connection.provider);
        if (!processor?.saveCard || !connection.providerAccountId) throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "Saving cards is not available.", false);
        card = await processor.saveCard({
          accessToken: connection.provider === "SQUARE" ? openAccessToken(autopay.connectionId, connection.sealedAccessToken ?? "") : "",
          accountId: connection.providerAccountId,
          paymentId: attempt.providerPaymentId,
          autopayId: autopay.id,
          email: autopay.payerEmail,
        });
      } catch (error) {
        const retryable = !(error instanceof SquareAdapterError) || error.retryable;
        logWarn("A card could not be saved for automatic charges", { autopayId: autopay.id, retryable });
        if (retryable && now.getTime() - autopay.consentedAt.getTime() < AUTOPAY_SETUP_GIVE_UP_MS) continue;
      }
      const branding = await loadBranding();
      const clubName = autopay.organization.name;
      const queued = await prisma.$transaction(async (tx) => {
        const changed = await tx.clubAutopay.updateMany({
          where: { id: autopay.id, status: "PENDING" },
          data: card
            ? { status: "ACTIVE", providerCustomerId: card.customerId, providerCardId: card.cardId, cardLabel: card.label }
            : { status: "FAILED", livePlanKey: null, payerEmail: null, stopReason: "CARD_NOT_SAVED" },
        });
        if (changed.count !== 1) return null;
        // A part whose pay link already went out stays on its link.
        const emailed = autopay.items.filter((item) => item.charge.dueEmailSentAt);
        if (card && emailed.length > 0) {
          await tx.clubAutopayItem.updateMany({ where: { autopayId: autopay.id, gaveUpAt: null, charge: { dueEmailSentAt: { not: null } } }, data: { gaveUpAt: now, gaveUpReason: "PAY_LINK_SENT" } });
        }
        await writeAuditLog({
          action: card ? "CLUB_AUTOPAY_ACTIVATED" : "CLUB_AUTOPAY_SETUP_FAILED",
          entityType: "ClubAutopay",
          entityId: autopay.id,
          summary: card ? "Automatic charges were set up for a club payment plan." : "A card could not be saved for automatic charges.",
          metadata: { organizationId: autopay.organizationId, planId: autopay.planId },
        }, tx);
        if (!autopay.payerEmail || !isAccountEmailConfigured()) return { active: card !== null, messageId: null };
        const content = card
          ? autopayConfirmationEmail({ clubName, description: autopay.plan.description, cardLabel: card.label, schedule: consentSchedule(autopay.items.filter((item) => !item.charge.dueEmailSentAt)), alreadyEmailed: consentSchedule(emailed), stopUrl: autopayStopUrl(autopay), productName: branding.productName })
          : autopaySetupFailedEmail({ clubName, description: autopay.plan.description, productName: branding.productName });
        const messageId = await queueAutopayEmail(tx, {
          branding,
          templateKey: card ? CLUB_AUTOPAY_CONFIRMATION_TEMPLATE_KEY : CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY,
          to: autopay.payerEmail,
          clubName,
          content,
          organizationId: autopay.organizationId,
          idempotencyKey: `club-autopay-setup:${autopay.id}`,
        });
        return { active: card !== null, messageId };
      });
      if (queued?.active) activated += 1;
      if (queued?.messageId) messageIds.push(queued.messageId);
    } catch (error) {
      logError("Setting up automatic charges failed", error, { autopayId: autopay.id });
    }
  }
  await deliverAutopayEmails(messageIds);
  return activated;
}
