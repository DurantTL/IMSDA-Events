import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { AUTOPAY_CONSENT_VERSION, clubAutopayEnabled } from "@/modules/club-payments/autopay-domain";
import { autopayCoveredDate, autopayOffer, recordAutopayConsent } from "@/modules/club-payments/autopay-repository";
import { logWarn } from "@/lib/logger";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { getClubCardProcessor, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import {
  clubChargePayPath,
  clubPaymentNote,
  isPayToken,
  payAvailability,
  payBlockCopy,
  quoteClubCharge,
  STALE_ATTEMPT_MS,
  type ClubChargeQuote,
  chargeRefundState,
  type ClubChargeRefundState,
  type ClubChargeStatusKey,
  type PayBlockReason,
  type PayClubChargeInput,
} from "@/modules/club-payments/charge-domain";
import { planPartPaidCents } from "@/modules/club-payments/plan-domain";
import { applyLookedUpPayment, reconcileStaleClubAttempts } from "@/modules/club-payments/charge-reconcile";
import { clubProviderIdempotencyKey } from "@/modules/club-payments/charge-keys";
import { ClubChargeError } from "@/modules/club-payments/charge-repository";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import type { ClubPaymentProviderKey, ClubPaymentStatus } from "@/modules/club-payments/domain";
import { openAccessToken } from "@/modules/club-payments/token-store";
import { clubProviderPayReady } from "@/modules/club-payments/provider-readiness";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";
import { getPayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";
import { capturePayPalOrder } from "@/modules/club-payments/paypal-capture";
import { getStripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { internalPaymentState } from "@/modules/payments/square-domain";
import { SquareAdapterError } from "@/modules/payments/square-http";
import { getSquareConfiguration } from "@/modules/payments/square-config-domain";

/**
 * Paying a club charge by card, the public side (#2094). The payer has only the private link: no account. What this file
 * guarantees, for the page and for the pay route alike:
 *
 * - The server owns the amount. The browser sends Square's one-time token, a request key and a receipt address; the
 *   quote is worked out here from the stored charge every time (`quoteClubCharge`).
 * - A durable `ClubCardPaymentAttempt` is written, with stable idempotency keys and at most one active attempt per charge,
 *   BEFORE Square is contacted. A retry with the same request key reaches Square with the same idempotency key.
 * - Square is called with the CLUB's own access token and location, never the conference's, and only while the club's
 *   connection is approved and the feature on, checked again right before the call.
 * - Nothing here marks a charge paid. Only the signed webhook does (`charge-webhook`).
 */

export type PublicChargeState =
  | { available: true; provider: "SQUARE"; square: { applicationId: string; locationId: string; scriptUrl: string; environment: "sandbox" | "production" } }
  /** Stripe: the payer is sent to Stripe's own hosted page, so there is nothing to load here. */
  | { available: true; provider: "STRIPE"; stripe: { mode: "test" | "live" } }
  /** PayPal: the payer is sent to PayPal's own approval page, so there is nothing to load here either. */
  | { available: true; provider: "PAYPAL"; paypal: { mode: "sandbox" | "live" } }
  | { available: false; reason: PayBlockReason; message: string };

export type PublicChargeView = {
  /** Set only for a part of a payment plan (#2289): which payment this is, and the plan's paid and unpaid prices. */
  plan?: { sequence: number; partCount: number; dueDate: string | null; paidCents: number; leftCents: number } | null;
  clubName: string;
  description: string;
  status: ClubChargeStatusKey;
  /** Whether the club has refunded this payment (#2095), with the amount and date; nothing else about it. */
  refund: { state: ClubChargeRefundState; refundedCents: number; refundedAt: string | null };
  quote: ClubChargeQuote;
  payerPaysCardFee: boolean;
  state: PublicChargeState;
  /** Whether a card payment for this charge is being confirmed right now. */
  confirming: boolean;
  /** Stripe: the active attempt is a hosted checkout that is still open, so the payer can be sent back to it (not "confirming"). */
  stripeCheckoutOpen: boolean;
  /** PayPal: the active attempt is an order the payer has not finished (or has approved and we are about to take), so the payer can be sent back to it. */
  paypalCheckoutOpen: boolean;
  /** Automatic charges the payer may agree to while paying this part (#2366): the exact wording. Null when not offered. */
  autopay?: { version: number; text: string } | null;
  /** The open checkout already carries this permission: it must be ticked again, with the same address, to keep it. */
  autopayResume?: boolean;
  /** The date this part will be charged automatically (#2366), or null. */
  autopayDate?: string | null;
};

/** Providers whose payment is made on the provider's own hosted page, so the pay route sends the payer there. */
const isHostedProvider = (provider: string) => provider === "STRIPE" || provider === "PAYPAL";
/** A PayPal order is approved within three hours or not at all; past this, a payer is asked to start again rather than sent back to it. */
const PAYPAL_RESUME_MAX_MS = 150 * 60 * 1000;

function tokenHash(token: string): string | null {
  return isPayToken(token) ? hashOpaqueToken(token) : null;
}

/** The live connection's facts the pay path needs. No token. */
async function liveConnection(organizationId: string) {
  return getPrisma().clubPaymentConnection.findFirst({
    where: { organizationId, status: { not: "DISCONNECTED" } },
    select: { id: true, status: true, provider: true, providerAccountId: true, providerLocationId: true },
  });
}

/**
 * What the pay page shows for a private link, or null for a link that is unknown, replaced or malformed (a plain "not
 * found"). A paid or cancelled charge is shown as such, with no card option.
 */
export async function loadPublicClubCharge(token: string): Promise<PublicChargeView | null> {
  const hash = tokenHash(token);
  if (!hash) return null;
  const known = await getPrisma().clubCharge.findUnique({ where: { payTokenHash: hash }, select: { id: true } });
  if (known) await reconcileStaleClubAttempts({ chargeId: known.id });
  const charge = await getPrisma().clubCharge.findUnique({
    where: { payTokenHash: hash },
    select: {
      id: true,
      organizationId: true,
      description: true,
      amountCents: true,
      payerPaysCardFee: true,
      status: true,
      paidCents: true,
      refundedCents: true,
      lastRefundedAt: true,
      planId: true,
      planSequence: true,
      dueDate: true,
      organization: { select: { name: true, type: true, isActive: true } },
      cardAttempts: { where: { activeChargeKey: { not: null } }, select: { id: true, provider: true, status: true, providerStatus: true }, take: 1 },
    },
  });
  if (!charge || charge.organization.type !== "CLUB" || !charge.organization.isActive) return null;
  const connection = await liveConnection(charge.organizationId);
  const featureOn = await isClubFeatureEnabled(charge.organizationId, CARD_PAYMENTS_FEATURE_KEY);
  const usable = connection?.providerAccountId && connection.providerLocationId ? connection : null;
  const availability = payAvailability({
    chargeStatus: charge.status,
    connectionStatus: (usable?.status ?? null) as ClubPaymentStatus | null,
    featureOn,
    providerConfigured: usable ? clubProviderPayReady(usable.provider) : false,
  });
  const square = getSquareConfiguration();
  const oauth = getSquareOAuthConfiguration();
  const available: PublicChargeState = !availability.available || !usable?.providerLocationId
    ? { available: false, reason: availability.available ? "NO_CONNECTION" : availability.reason, message: payBlockCopy[availability.available ? "NO_CONNECTION" : availability.reason] }
    : usable.provider === "STRIPE"
      ? { available: true, provider: "STRIPE", stripe: { mode: getStripeConnectConfiguration().mode } }
      : usable.provider === "PAYPAL"
        ? { available: true, provider: "PAYPAL", paypal: { mode: getPayPalPartnerConfiguration().mode } }
        : { available: true, provider: "SQUARE", square: { applicationId: oauth.applicationId, locationId: usable.providerLocationId, scriptUrl: square.scriptUrl, environment: oauth.environment } };
  const plan = charge.planId ? await loadPlanProgress(charge.planId, charge.organizationId, charge.planSequence ?? 0, charge.dueDate) : null;
  // The box is only for a payment that can start now; a checkout already open keeps the choice it was opened with.
  const open = charge.cardAttempts.find((attempt) => attempt.provider === "STRIPE" && attempt.status === "PROCESSING" && attempt.providerStatus === "OPEN");
  const offer = available.available && (charge.cardAttempts.length === 0 || (open !== undefined && charge.planId !== null)) && connection
    ? await autopayOffer(getPrisma(), { id: charge.id, organizationId: charge.organizationId, planId: charge.planId }, connection, charge.organization.name, new Date(), open?.id)
    : null;
  // An open checkout without a permission gets no box: it could not be added to it.
  const resume = offer && open ? (await getPrisma().clubAutopay.findFirst({ where: { setupAttemptId: open.id, status: "PENDING" }, select: { id: true } })) !== null : false;
  const autopayDate = charge.planId && charge.status === "OPEN" ? await autopayCoveredDate(charge.id) : null;
  return {
    plan,
    ...(offer && (!open || resume) ? { autopay: { version: AUTOPAY_CONSENT_VERSION, text: offer.text }, ...(resume ? { autopayResume: true } : {}) } : {}),
    ...(autopayDate ? { autopayDate } : {}),
    clubName: charge.organization.name,
    description: charge.description,
    status: charge.status,
    refund: { state: chargeRefundState(charge), refundedCents: charge.refundedCents, refundedAt: charge.lastRefundedAt ? charge.lastRefundedAt.toISOString() : null },
    quote: quoteClubCharge(charge),
    payerPaysCardFee: charge.payerPaysCardFee,
    confirming: charge.cardAttempts.length > 0,
    stripeCheckoutOpen: charge.cardAttempts.some((attempt) => attempt.provider === "STRIPE" && attempt.status === "PROCESSING" && attempt.providerStatus === "OPEN"),
    paypalCheckoutOpen: charge.cardAttempts.some((attempt) => attempt.provider === "PAYPAL" && attempt.status === "PROCESSING" && (attempt.providerStatus === "OPEN" || attempt.providerStatus === "APPROVED")),
    state: available,
  };
}

async function loadPlanProgress(planId: string, organizationId: string, sequence: number, dueDate: string | null): Promise<PublicChargeView["plan"]> {
  const plan = await getPrisma().clubPaymentPlan.findFirst({ where: { id: planId, organizationId }, select: { partCount: true } });
  if (!plan) return null;
  const parts = await getPrisma().clubCharge.findMany({ where: { planId, organizationId }, select: { status: true, amountCents: true, refundedCents: true } });
  const paidCents = parts.reduce((sum, part) => sum + planPartPaidCents(part), 0);
  const leftCents = parts.reduce((sum, part) => sum + (part.status === "OPEN" ? part.amountCents : 0), 0);
  return { sequence, partCount: plan.partCount, dueDate, paidCents, leftCents };
}

/** The provider of the club's live connection for a pay link, or null for an unknown link or no connection. */
export async function loadClubChargeProvider(token: string): Promise<ClubPaymentProviderKey | null> {
  const hash = tokenHash(token);
  if (!hash) return null;
  const charge = await getPrisma().clubCharge.findUnique({ where: { payTokenHash: hash }, select: { organizationId: true } });
  if (!charge) return null;
  const connection = await liveConnection(charge.organizationId);
  return (connection?.provider ?? null) as ClubPaymentProviderKey | null;
}

/** The small status the page polls after paying. Nothing about the card or the payer. */
export async function readPublicClubChargeStatus(token: string): Promise<{ status: ClubChargeStatusKey; confirming: boolean; failed: boolean } | null> {
  const hash = tokenHash(token);
  if (!hash) return null;
  const charge = await getPrisma().clubCharge.findUnique({
    where: { payTokenHash: hash },
    select: {
      status: true,
      cardAttempts: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, activeChargeKey: true } },
    },
  });
  if (!charge) return null;
  const latest = charge.cardAttempts[0];
  return {
    status: charge.status,
    confirming: latest?.activeChargeKey != null,
    failed: charge.status === "OPEN" && latest !== undefined && (latest.status === "FAILED" || latest.status === "CANCELED"),
  };
}

const DECLINE_CODES = new Set([
  "CARD_DECLINED", "GENERIC_DECLINE", "CARD_EXPIRED", "INVALID_EXPIRATION", "INVALID_CARD", "CVV_FAILURE", "VERIFY_CVV_FAILURE",
  "ADDRESS_VERIFICATION_FAILURE", "VERIFY_AVS_FAILURE", "INSUFFICIENT_FUNDS", "CARD_NOT_SUPPORTED", "TRANSACTION_LIMIT",
  "PAN_FAILURE", "INVALID_POSTAL_CODE",
]);

const GENERIC_FAILURE = "The payment could not be completed. Please check your card details and try again.";
const DECLINED_FAILURE = "Your card was not accepted. Please check the details or try a different card.";

/** `redirectUrl` is set when the payer must be sent to the payment company's own page to pay (Stripe, PayPal). */
export type StartPaymentResult = { outcome: "CONFIRMING" | "PAID"; attemptId: string; redirectUrl?: string };

type StartDeps = { processor?: ClubCardProcessor | null; now?: Date };

/**
 * Starts (or safely repeats) a card payment for the charge the private link names. Returns `CONFIRMING` once Square has the
 * payment: the page then waits for the signed webhook, which is the only proof. See the file comment for the rules.
 */
export async function startClubCardPayment(token: string, input: PayClubChargeInput, deps: StartDeps = {}): Promise<StartPaymentResult> {
  const hash = tokenHash(token);
  if (!hash) throw new ClubChargeError("NOT_FOUND", "This payment link is not valid.");
  const now = deps.now ?? new Date();
  const prisma = getPrisma();
  const owner = await prisma.clubCharge.findUnique({ where: { payTokenHash: hash }, select: { id: true } });
  if (owner) await reconcileStaleClubAttempts({ chargeId: owner.id }, { processor: deps.processor, now });

  // Step 1: the attempt, written durably before Square is contacted.
  let resumedAttemptId: string | null = null;
  const { attempt, replay, replaceConsented } = await prisma.$transaction(async (tx) => {
    const found = await tx.clubCharge.findUnique({ where: { payTokenHash: hash }, select: { id: true } });
    if (!found) throw new ClubChargeError("NOT_FOUND", "This payment link is not valid.");
    await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${found.id} FOR UPDATE`;
    const charge = await tx.clubCharge.findUnique({
      where: { id: found.id },
      select: { id: true, organizationId: true, planId: true, description: true, amountCents: true, payerPaysCardFee: true, status: true, payTokenHash: true, organization: { select: { type: true, isActive: true, name: true } }, plan: { select: { autopayOffered: true } } },
    });
    // The link may have been replaced or the charge cancelled while we waited for the lock.
    if (!charge || charge.payTokenHash !== hash || charge.organization.type !== "CLUB" || !charge.organization.isActive) {
      throw new ClubChargeError("NOT_FOUND", "This payment link is not valid.");
    }
    const existing = await tx.clubCardPaymentAttempt.findUnique({ where: { clientIdempotencyKey: input.requestKey } });
    if (existing) {
      if (existing.chargeId !== charge.id) throw new ClubChargeError("NOT_FOUND", "This payment link is not valid.");
      // A repeat that would reach the company again must carry the same choice and address as the first (#2366).
      const reaches = existing.status === "PROCESSING" && (!existing.providerPaymentId || isHostedProvider(existing.provider));
      if (reaches && charge.plan?.autopayOffered && await consentDiffers(tx, existing.id, input)) return { attempt: existing, replay: true, replaceConsented: true };
      if (input.autopay) await requireRecordedConsent(tx, existing.id);
      return { attempt: existing, replay: true };
    }
    if (charge.status !== "OPEN") {
      throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy[charge.status === "PAID" ? "CHARGE_PAID" : "CHARGE_CANCELLED"]);
    }
    const connection = await tx.clubPaymentConnection.findFirst({
      where: { organizationId: charge.organizationId, status: { not: "DISCONNECTED" } },
      select: { id: true, status: true, provider: true, providerAccountId: true, providerLocationId: true },
    });
    const featureOn = (await tx.clubOptionalFeature.findUnique({
      where: { organizationId_featureKey: { organizationId: charge.organizationId, featureKey: CARD_PAYMENTS_FEATURE_KEY } },
      select: { id: true },
    })) !== null;
    const availability = payAvailability({
      chargeStatus: charge.status,
      connectionStatus: connection?.providerAccountId && connection.providerLocationId ? (connection.status as ClubPaymentStatus) : null,
      featureOn,
      providerConfigured: connection ? clubProviderPayReady(connection.provider) : false,
    });
    if (!availability.available || !connection?.providerAccountId || !connection.providerLocationId) {
      throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy[availability.available ? "NO_CONNECTION" : availability.reason]);
    }
    if (connection.provider !== "SQUARE" && !isHostedProvider(connection.provider)) throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy.NO_CONNECTION);
    // Square's card fields hand over a one-time token; Stripe's hosted page takes the card, so there is none to send.
    if (connection.provider === "SQUARE" && !input.sourceId) throw new ClubChargeError("PAYMENT_FAILED", "Enter your card details.");
    const active = await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId: charge.id, activeChargeKey: { not: null } } });
    if (active) {
      // An automatic charge with no answer may have gone through, however old it is: it is never closed here (#2366).
      const stale = active.providerPaymentId === null && !active.autopayId && now.getTime() - active.createdAt.getTime() > STALE_ATTEMPT_MS;
      // A payer who left Stripe's or PayPal's page without paying (or opened the link again) picks the same checkout back up,
      // rather than being told to wait for it to expire.
      if (!stale && !active.autopayId && isHostedProvider(connection.provider) && active.provider === connection.provider && active.status === "PROCESSING" && active.providerPaymentId) {
        // A checkout that saves a card is resumed only by the person who agreed to it, agreeing again (#2366).
        if (charge.plan?.autopayOffered && await consentDiffers(tx, active.id, input)) return { attempt: active, replay: true, replaceConsented: true };
        if (input.autopay) await requireRecordedConsent(tx, active.id);
        // The receipt address is saved after this transaction (the paid webhook locks the attempt before the charge).
        resumedAttemptId = active.id;
        return { attempt: active, replay: true };
      }
      if (!stale) throw new ClubChargeError("PAYMENT_IN_PROGRESS", "A payment for this is already being confirmed. Please wait a minute before trying again.");
      await tx.clubCardPaymentAttempt.update({
        where: { id: active.id },
        data: { status: "FAILED", activeChargeKey: null, failureCode: "NO_RESPONSE", failureMessage: "Square never answered, so the attempt was closed.", completedAt: now, payerEmail: null },
        select: { id: true },
      });
    }
    const quote = quoteClubCharge(charge);
    try {
      const created = await tx.clubCardPaymentAttempt.create({
        data: {
          organizationId: charge.organizationId,
          chargeId: charge.id,
          connectionId: connection.id,
          provider: connection.provider,
          environment: connection.provider === "STRIPE" ? getStripeConnectConfiguration().mode : connection.provider === "PAYPAL" ? getPayPalPartnerConfiguration().mode : getSquareOAuthConfiguration().environment,
          providerAccountId: connection.providerAccountId,
          providerLocationId: connection.providerLocationId,
          clientIdempotencyKey: input.requestKey,
          providerIdempotencyKey: clubProviderIdempotencyKey(charge.id, input.requestKey),
          activeChargeKey: charge.id,
          amountCents: quote.totalCents,
          surchargeCents: quote.surchargeCents,
          payerEmail: input.payerEmail,
          lastRequestedAt: now,
        },
      });
      if (input.autopay) {
        await recordAutopayConsent(tx, {
          charge: { id: charge.id, organizationId: charge.organizationId, planId: charge.planId },
          connection,
          clubName: charge.organization.name,
          attemptId: created.id,
          consent: input.autopay,
          payerEmail: input.payerEmail,
          now,
        });
      }
      return { attempt: created, replay: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ClubChargeError("PAYMENT_IN_PROGRESS", "A payment for this is already being confirmed. Please wait a minute before trying again.");
      }
      throw error;
    }
  });

  if (replaceConsented) {
    await closeConsentedCheckout(attempt, deps, now);
    // The same request key is used up, so the payer presses Pay again.
    if (attempt.clientIdempotencyKey === input.requestKey) throw new ClubChargeError("PAYMENT_FAILED", "Your choice about automatic charges changed, so that payment page was closed. Please pay again.");
    return startClubCardPayment(token, input, deps);
  }

  // A payer who picked a waiting Stripe checkout back up: the receipt goes to whoever is paying now, kept on our side only
  // (Stripe is never told the address). Written here, not under the charge lock, so it never waits on the attempt row while a
  // paid webhook holds it; an attempt that has just been paid or closed keeps no address.
  if (resumedAttemptId) {
    await prisma.clubCardPaymentAttempt.updateMany({ where: { id: resumedAttemptId, status: "PROCESSING", activeChargeKey: { not: null } }, data: { payerEmail: input.payerEmail } });
  }

  // A request key that already has an attempt: answer from what is stored, and only reach Square again for an attempt
  // that never got a payment id (the uncertain case), with the same idempotency key.
  if (replay) {
    if (attempt.status === "SUCCEEDED") return { outcome: "PAID", attemptId: attempt.id };
    if (attempt.status === "FAILED" || attempt.status === "CANCELED") {
      throw new ClubChargeError("PAYMENT_FAILED", attempt.failureCode && DECLINE_CODES.has(attempt.failureCode) ? DECLINED_FAILURE : GENERIC_FAILURE);
    }
    if (attempt.providerPaymentId && !isHostedProvider(attempt.provider)) return { outcome: "CONFIRMING", attemptId: attempt.id };
    if (!attempt.providerPaymentId) await prisma.clubCardPaymentAttempt.update({ where: { id: attempt.id }, data: { requestCount: { increment: 1 }, lastRequestedAt: now }, select: { id: true } });
  }

  // Step 2: right before contacting Square, the club's own connection is checked again.
  const connection = await prisma.clubPaymentConnection.findUnique({
    where: { id: attempt.connectionId },
    select: { status: true, provider: true, providerAccountId: true, providerLocationId: true, sealedAccessToken: true, organizationId: true },
  });
  const featureOn = await isClubFeatureEnabled(attempt.organizationId, CARD_PAYMENTS_FEATURE_KEY);
  const club = await prisma.organization.count({ where: { id: attempt.organizationId, ...conferenceClubWhere() } });
  const stillOk = connection !== null
    && club === 1
    && connection.status === "APPROVED"
    && featureOn
    && connection.providerAccountId === attempt.providerAccountId
    && connection.providerLocationId === attempt.providerLocationId
    && connection.sealedAccessToken !== null;
  if (!stillOk) {
    // Paused or disconnected between the page and now: no payment is sent. This attempt never reached Square (it has no
    // payment id), so it ends here.
    await closeUnsent(attempt.id, "CONNECTION_UNAVAILABLE", now);
    throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy.PAUSED);
  }
  const processor = deps.processor === undefined ? getClubCardProcessor(connection.provider) : deps.processor;
  if (!processor) {
    await closeUnsent(attempt.id, "PROCESSOR_UNAVAILABLE", now);
    throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy.NOT_CONFIGURED);
  }
  // Stripe, PayPal: an attempt that already has its checkout is picked back up, not charged again.
  if (replay && attempt.provider === "STRIPE" && attempt.providerPaymentId) {
    return resumeStripeCheckout({ id: attempt.id, providerAccountId: attempt.providerAccountId, providerPaymentId: attempt.providerPaymentId }, processor, now);
  }
  if (replay && attempt.provider === "PAYPAL" && attempt.providerPaymentId) {
    return resumePayPalOrder({ id: attempt.id, providerAccountId: attempt.providerAccountId, providerPaymentId: attempt.providerPaymentId, createdAt: attempt.createdAt }, processor, now);
  }
  let accessToken: string;
  try {
    accessToken = openAccessToken(attempt.connectionId, connection.sealedAccessToken!);
  } catch {
    await closeUnsent(attempt.id, "TOKEN_UNAVAILABLE", now);
    throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy.NOT_CONFIGURED);
  }
  const charge = await prisma.clubCharge.findUnique({ where: { id: attempt.chargeId }, select: { description: true, organization: { select: { name: true } } } });

  let result;
  try {
    result = await processor.createPayment({
      accessToken,
      sourceId: input.sourceId ?? "",
      idempotencyKey: attempt.providerIdempotencyKey,
      amountCents: attempt.amountCents,
      locationId: attempt.providerLocationId,
      accountId: attempt.providerAccountId,
      returnPath: clubChargePayPath(token),
      referenceId: attempt.id,
      note: clubPaymentNote(charge?.organization.name ?? "Club", charge?.description ?? "Payment"),
      buyerEmail: input.payerEmail,
      ...(attempt.provider === "STRIPE" && clubAutopayEnabled() && (await prisma.clubAutopay.findFirst({ where: { setupAttemptId: attempt.id, status: "PENDING" }, select: { id: true } })) ? { saveCard: true } : {}),
    });
  } catch (error) {
    if (error instanceof SquareAdapterError && !error.retryable && !replay) {
      // A definite "no" on the first send: nothing was charged. (A repeat that is refused is treated as uncertain below: the
      // first send may have gone through.) Only Square's error code is kept, never its text.
      logWarn("A club card payment was rejected by the provider", { providerCode: error.providerCode ?? "NONE" });
      await prisma.clubCardPaymentAttempt.updateMany({
        where: { id: attempt.id, status: "PROCESSING", providerPaymentId: null },
        data: { status: "FAILED", activeChargeKey: null, failureCode: error.providerCode ?? "REJECTED", failureMessage: "The provider declined the payment.", completedAt: now, payerEmail: null },
      });
      throw new ClubChargeError("PAYMENT_FAILED", error.providerCode && DECLINE_CODES.has(error.providerCode) ? DECLINED_FAILURE : GENERIC_FAILURE);
    }
    // Uncertain: Square may or may not have the payment. The attempt stays active, and the same request key is safe to retry.
    throw new ClubChargeError("PAYMENT_UNCERTAIN", "We couldn't confirm your payment yet. Please try again in a moment: you won't be charged twice.");
  }

  const state = internalPaymentState(result.status);
  if (state.terminal && state.attemptStatus !== "SUCCEEDED") {
    await prisma.clubCardPaymentAttempt.updateMany({
      where: { id: attempt.id, status: "PROCESSING" },
      data: { status: state.attemptStatus === "FAILED" ? ("FAILED" as const) : ("CANCELED" as const), activeChargeKey: null, providerPaymentId: result.id, providerStatus: result.status, providerStatusAt: now, failureCode: result.status, failureMessage: "The provider did not complete the payment.", completedAt: now, payerEmail: null },
    });
    throw new ClubChargeError("PAYMENT_FAILED", GENERIC_FAILURE);
  }
  // Square has the payment. The attempt stays PROCESSING: only the signed webhook turns it into a paid charge.
  await prisma.clubCardPaymentAttempt.updateMany({
    where: { id: attempt.id, status: "PROCESSING" },
    data: { providerPaymentId: result.id, providerStatus: result.status, providerStatusAt: now },
  });
  return { outcome: "CONFIRMING", attemptId: attempt.id, ...(result.checkoutUrl ? { redirectUrl: result.checkoutUrl } : {}) };
}

/** Whether this attempt carries a permission to charge that this request does not repeat exactly, address included. */
async function consentDiffers(tx: Prisma.TransactionClient, attemptId: string, input: PayClubChargeInput): Promise<boolean> {
  const consent = await tx.clubAutopay.findUnique({ where: { setupAttemptId: attemptId }, select: { status: true, payerEmail: true, consentVersion: true, consentText: true } });
  if (!consent || consent.status !== "PENDING") return false;
  return !input.autopay
    || input.autopay.version !== consent.consentVersion
    || input.autopay.text !== consent.consentText
    || input.payerEmail.toLowerCase() !== consent.payerEmail?.toLowerCase();
}

/**
 * Ends an open checkout that would save a card under someone's permission, then gives that permission up (#2366). Nothing
 * changes unless Stripe confirms the checkout is closed unpaid; otherwise the request is refused.
 */
async function closeConsentedCheckout(
  attempt: { id: string; provider: string; providerAccountId: string; providerPaymentId: string | null },
  deps: StartDeps,
  now: Date,
) {
  const refuse = () => new ClubChargeError("PAYMENT_UNCERTAIN", "A payment for this is already open with automatic charges. Please wait about half an hour, then try again.");
  const processor = deps.processor === undefined ? getClubCardProcessor(attempt.provider) : deps.processor;
  if (attempt.provider !== "STRIPE" || !attempt.providerPaymentId || !processor?.expirePayment) throw refuse();
  const request = { accessToken: "", paymentId: attempt.providerPaymentId, accountId: attempt.providerAccountId };
  try {
    let session = await processor.getPayment(request);
    if (session.checkoutUrl) {
      await processor.expirePayment(request);
      session = await processor.getPayment(request);
    }
    if (session.status !== "CANCELED") throw refuse();
  } catch {
    throw refuse();
  }
  const prisma = getPrisma();
  await prisma.clubAutopay.updateMany({ where: { setupAttemptId: attempt.id, status: "PENDING" }, data: { status: "FAILED", livePlanKey: null, payerEmail: null, stopReason: "PAYMENT_FAILED" } });
  await prisma.clubCardPaymentAttempt.updateMany({
    where: { id: attempt.id, status: "PROCESSING" },
    data: { status: "CANCELED", activeChargeKey: null, failureCode: "CONSENT_CHANGED", failureMessage: "The checkout was closed so it could be started again.", completedAt: now, payerEmail: null },
  });
}

/** A payer who ticked automatic charges is never silently paid without them: the choice must be the one already recorded. */
async function requireRecordedConsent(tx: Prisma.TransactionClient, attemptId: string) {
  if (!(await tx.clubAutopay.findUnique({ where: { setupAttemptId: attemptId }, select: { id: true } }))) {
    throw new ClubChargeError("PAYMENT_UNAVAILABLE", "A payment for this is already open without automatic charges. Reload the page before you pay.");
  }
}

/**
 * Picks an open Stripe checkout back up. Still open: the payer is sent to the same page. Already paid: it waits for the
 * signed confirmation. Expired: the attempt is closed here (the charge is free again) and the payer is asked to start over.
 */
async function resumeStripeCheckout(
  attempt: { id: string; providerAccountId: string; providerPaymentId: string },
  processor: ClubCardProcessor,
  now: Date,
): Promise<StartPaymentResult> {
  let session;
  try {
    // Stripe is asked with the platform's key and the church's account, so there is no church token to open.
    session = await processor.getPayment({ accessToken: "", paymentId: attempt.providerPaymentId, accountId: attempt.providerAccountId });
  } catch {
    throw new ClubChargeError("PAYMENT_UNCERTAIN", "We couldn't confirm your payment yet. Please try again in a moment: you won't be charged twice.");
  }
  if (session.checkoutUrl) return { outcome: "CONFIRMING", attemptId: attempt.id, redirectUrl: session.checkoutUrl };
  if (session.status === "CANCELED") {
    await applyLookedUpPayment(attempt, session, now);
    throw new ClubChargeError("PAYMENT_FAILED", "That payment page expired. Please start again.");
  }
  return { outcome: "CONFIRMING", attemptId: attempt.id };
}

/**
 * Picks an open PayPal order back up. Still waiting for the payer: the payer is sent to the same PayPal page. Approved but not yet
 * taken (the payer said yes and never came back): it is captured now. Paid: that is counted. Too old or closed: the attempt ends
 * here (the charge is free again) and the payer is asked to start over.
 */
async function resumePayPalOrder(
  attempt: { id: string; providerAccountId: string; providerPaymentId: string; createdAt: Date },
  processor: ClubCardProcessor,
  now: Date,
): Promise<StartPaymentResult> {
  let order;
  try {
    order = await processor.getPayment({ accessToken: "", paymentId: attempt.providerPaymentId, accountId: attempt.providerAccountId });
  } catch {
    throw new ClubChargeError("PAYMENT_UNCERTAIN", "We couldn't confirm your payment yet. Please try again in a moment: you won't be charged twice.");
  }
  if (order.status === "APPROVED") {
    const taken = await capturePayPalOrder({ attemptId: attempt.id, orderId: attempt.providerPaymentId }, { processor, now });
    if (taken === "PAID") return { outcome: "PAID", attemptId: attempt.id };
    if (taken === "FAILED" || taken === "UNAVAILABLE") throw new ClubChargeError("PAYMENT_FAILED", GENERIC_FAILURE);
    return { outcome: "CONFIRMING", attemptId: attempt.id };
  }
  if (order.status === "OPEN") {
    if (now.getTime() - attempt.createdAt.getTime() <= PAYPAL_RESUME_MAX_MS && order.checkoutUrl) {
      return { outcome: "CONFIRMING", attemptId: attempt.id, redirectUrl: order.checkoutUrl };
    }
    await applyLookedUpPayment(attempt, { ...order, status: "CANCELED" }, now);
    throw new ClubChargeError("PAYMENT_FAILED", "That payment page expired. Please start again.");
  }
  if (order.status === "FAILED" || order.status === "CANCELED") {
    await applyLookedUpPayment(attempt, order, now);
    throw new ClubChargeError("PAYMENT_FAILED", "That payment page expired. Please start again.");
  }
  if (order.status === "COMPLETED") {
    const applied = await applyLookedUpPayment(attempt, order, now);
    return { outcome: applied ? "PAID" : "CONFIRMING", attemptId: attempt.id };
  }
  return { outcome: "CONFIRMING", attemptId: attempt.id };
}

/** Ends an attempt that never reached the provider. Does nothing for one that already has a payment id. */
async function closeUnsent(attemptId: string, code: string, now: Date) {
  await getPrisma().clubCardPaymentAttempt.updateMany({
    where: { id: attemptId, status: "PROCESSING", providerPaymentId: null },
    data: { status: "FAILED", activeChargeKey: null, failureCode: code, failureMessage: "The payment was not sent.", completedAt: now, payerEmail: null },
  });
}
