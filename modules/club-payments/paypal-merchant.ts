import "server-only";

import { getPrisma } from "@/lib/prisma";
import { getClubCardProcessor, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import type { ParsedPayPalWebhook } from "@/modules/club-payments/paypal-club-webhook";

/**
 * A PayPal event that does not name the merchant that was paid (#2102). The club is matched by that merchant, so an event
 * without it is not taken on its own word. When the signed event names none, PayPal itself is asked whether the capture
 * belongs to a merchant we know could be the one: the merchant of the attempt the capture names (`custom_id`) or of the
 * capture it already is, or, for a refund that arrives before its payment is applied, of an open order that the refund
 * could plausibly come out of (same currency, at least the refunded amount, started within a day before it, connection
 * not disconnected). PayPal answers for a merchant only when the capture is theirs, and that merchant is then the one
 * that counts. When nothing is found the event is left without a merchant and the shared code treats it as unmatched.
 */
const CANDIDATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_CANDIDATES = 4;

export async function resolveMissingMerchant(parsed: ParsedPayPalWebhook, deps: { processor?: ClubCardProcessor | null } = {}): Promise<void> {
  const { event, captureId } = parsed;
  if (event.merchantId || !captureId || (!event.payment && !event.refund) || event.payment?.status === "APPROVED") return;
  try {
    // An event already recorded is a repeat that will be answered without being applied again: PayPal is not asked about it.
    const recorded = await getPrisma().clubCardWebhookEvent.findUnique({ where: { providerEventId: event.eventId }, select: { id: true } });
    if (recorded) return;
    const processor = deps.processor === undefined ? getClubCardProcessor("PAYPAL") : deps.processor;
    if (!processor?.confirmCaptureOwner) return;
    const prisma = getPrisma();
    const accounts = new Set<string>();
    if (event.payment?.referenceId) {
      const attempt = await prisma.clubCardPaymentAttempt.findUnique({ where: { id: event.payment.referenceId }, select: { provider: true, providerAccountId: true } });
      if (attempt?.provider === "PAYPAL") accounts.add(attempt.providerAccountId);
    }
    if (event.refund) {
      const known = await prisma.clubCardPaymentAttempt.findUnique({ where: { providerPaymentId: event.refund.paymentId }, select: { provider: true, providerAccountId: true } });
      if (known?.provider === "PAYPAL") accounts.add(known.providerAccountId);
      else if (!known) {
        const waiting = await prisma.clubCardPaymentAttempt.findMany({
          where: {
            provider: "PAYPAL",
            status: "PROCESSING",
            providerPaymentId: { not: null },
            currency: event.refund.currency,
            amountCents: { gte: event.refund.amountCents },
            createdAt: { gte: new Date(event.occurredAt.getTime() - CANDIDATE_WINDOW_MS), lte: event.occurredAt },
            connection: { status: { not: "DISCONNECTED" } },
          },
          select: { providerAccountId: true },
          take: 20,
        });
        for (const row of waiting) accounts.add(row.providerAccountId);
      }
    }
    for (const accountId of [...accounts].slice(0, MAX_CANDIDATES)) {
      const owner = await processor.confirmCaptureOwner({ captureId, accountId });
      if (owner) {
        event.merchantId = owner;
        if (event.payment) event.payment.locationId = owner;
        if (event.refund) event.refund.locationId = owner;
        return;
      }
    }
  } catch {
    // Left without a merchant: the event is then not applied, and PayPal sends it again.
  }
}
