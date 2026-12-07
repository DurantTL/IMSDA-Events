import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { getClubCardProcessor, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import {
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
import { reconcileStaleClubAttempts } from "@/modules/club-payments/charge-reconcile";
import { clubProviderIdempotencyKey } from "@/modules/club-payments/charge-keys";
import { ClubChargeError } from "@/modules/club-payments/charge-repository";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import type { ClubPaymentStatus } from "@/modules/club-payments/domain";
import { openAccessToken } from "@/modules/club-payments/token-store";
import { getSquareClubWebhookConfiguration } from "@/modules/club-payments/square-club-webhook-config";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";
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
  | { available: true; square: { applicationId: string; locationId: string; scriptUrl: string; environment: "sandbox" | "production" } }
  | { available: false; reason: PayBlockReason; message: string };

export type PublicChargeView = {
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
};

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

function payerSquareReady(): boolean {
  return getSquareOAuthConfiguration().configured && getSquareClubWebhookConfiguration().configured;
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
      organization: { select: { name: true, type: true, isActive: true } },
      cardAttempts: { where: { activeChargeKey: { not: null } }, select: { id: true }, take: 1 },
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
    squareConfigured: payerSquareReady(),
  });
  const square = getSquareConfiguration();
  const oauth = getSquareOAuthConfiguration();
  return {
    clubName: charge.organization.name,
    description: charge.description,
    status: charge.status,
    refund: { state: chargeRefundState(charge), refundedCents: charge.refundedCents, refundedAt: charge.lastRefundedAt ? charge.lastRefundedAt.toISOString() : null },
    quote: quoteClubCharge(charge),
    payerPaysCardFee: charge.payerPaysCardFee,
    confirming: charge.cardAttempts.length > 0,
    state: availability.available && usable?.providerLocationId
      ? { available: true, square: { applicationId: oauth.applicationId, locationId: usable.providerLocationId, scriptUrl: square.scriptUrl, environment: oauth.environment } }
      : { available: false, reason: availability.available ? "NO_CONNECTION" : availability.reason, message: payBlockCopy[availability.available ? "NO_CONNECTION" : availability.reason] },
  };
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

export type StartPaymentResult = { outcome: "CONFIRMING" | "PAID"; attemptId: string };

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
  const { attempt, replay } = await prisma.$transaction(async (tx) => {
    const found = await tx.clubCharge.findUnique({ where: { payTokenHash: hash }, select: { id: true } });
    if (!found) throw new ClubChargeError("NOT_FOUND", "This payment link is not valid.");
    await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${found.id} FOR UPDATE`;
    const charge = await tx.clubCharge.findUnique({
      where: { id: found.id },
      select: { id: true, organizationId: true, description: true, amountCents: true, payerPaysCardFee: true, status: true, payTokenHash: true, organization: { select: { type: true, isActive: true } } },
    });
    // The link may have been replaced or the charge cancelled while we waited for the lock.
    if (!charge || charge.payTokenHash !== hash || charge.organization.type !== "CLUB" || !charge.organization.isActive) {
      throw new ClubChargeError("NOT_FOUND", "This payment link is not valid.");
    }
    const existing = await tx.clubCardPaymentAttempt.findUnique({ where: { clientIdempotencyKey: input.requestKey } });
    if (existing) {
      if (existing.chargeId !== charge.id) throw new ClubChargeError("NOT_FOUND", "This payment link is not valid.");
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
      squareConfigured: payerSquareReady(),
    });
    if (!availability.available || !connection?.providerAccountId || !connection.providerLocationId) {
      throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy[availability.available ? "NO_CONNECTION" : availability.reason]);
    }
    if (connection.provider !== "SQUARE") throw new ClubChargeError("PAYMENT_UNAVAILABLE", payBlockCopy.NO_CONNECTION);
    const active = await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId: charge.id, activeChargeKey: { not: null } } });
    if (active) {
      const stale = active.providerPaymentId === null && now.getTime() - active.createdAt.getTime() > STALE_ATTEMPT_MS;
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
          provider: "SQUARE",
          environment: getSquareOAuthConfiguration().environment,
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
      return { attempt: created, replay: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ClubChargeError("PAYMENT_IN_PROGRESS", "A payment for this is already being confirmed. Please wait a minute before trying again.");
      }
      throw error;
    }
  });

  // A request key that already has an attempt: answer from what is stored, and only reach Square again for an attempt
  // that never got a payment id (the uncertain case), with the same idempotency key.
  if (replay) {
    if (attempt.status === "SUCCEEDED") return { outcome: "PAID", attemptId: attempt.id };
    if (attempt.status === "FAILED" || attempt.status === "CANCELED") {
      throw new ClubChargeError("PAYMENT_FAILED", attempt.failureCode && DECLINE_CODES.has(attempt.failureCode) ? DECLINED_FAILURE : GENERIC_FAILURE);
    }
    if (attempt.providerPaymentId) return { outcome: "CONFIRMING", attemptId: attempt.id };
    await prisma.clubCardPaymentAttempt.update({ where: { id: attempt.id }, data: { requestCount: { increment: 1 }, lastRequestedAt: now }, select: { id: true } });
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
      sourceId: input.sourceId,
      idempotencyKey: attempt.providerIdempotencyKey,
      amountCents: attempt.amountCents,
      locationId: attempt.providerLocationId,
      referenceId: attempt.id,
      note: clubPaymentNote(charge?.organization.name ?? "Club", charge?.description ?? "Payment"),
      buyerEmail: input.payerEmail,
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
  return { outcome: "CONFIRMING", attemptId: attempt.id };
}

/** Ends an attempt that never reached the provider. Does nothing for one that already has a payment id. */
async function closeUnsent(attemptId: string, code: string, now: Date) {
  await getPrisma().clubCardPaymentAttempt.updateMany({
    where: { id: attemptId, status: "PROCESSING", providerPaymentId: null },
    data: { status: "FAILED", activeChargeKey: null, failureCode: code, failureMessage: "The payment was not sent.", completedAt: now, payerEmail: null },
  });
}
