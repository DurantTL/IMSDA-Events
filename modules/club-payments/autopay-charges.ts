import "server-only";

import { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { logError, logWarn } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calendarDateIn, formatLongDate } from "@/modules/calendar/domain";
import { conferenceHour } from "@/modules/club-calendar/domain";
import {
  AUTOPAY_BUDGET_MS,
  AUTOPAY_CHARGE_CAP,
  AUTOPAY_MAX_TRIES,
  AUTOPAY_RESEND_AFTER_MS,
  clubAutopayEnabled,
  retryDate,
  STRIPE_RESEND_MAX_MS,
} from "@/modules/club-payments/autopay-domain";
import { autopayDirectorEmail, autopayRetryEmail, CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY, CLUB_AUTOPAY_DIRECTOR_TEMPLATE_KEY } from "@/modules/club-payments/autopay-email";
import { autopayStopUrl } from "@/modules/club-payments/autopay-link";
import { deliverAutopayEmails, queueAutopayEmail } from "@/modules/club-payments/autopay-outbox";
import { finishAutopaySetups, type ProcessorFor } from "@/modules/club-payments/autopay-setup";
import { stopClubAutopays } from "@/modules/club-payments/autopay-stop";
import { getClubCardProcessor, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { alertClubPaymentNeedsReview } from "@/modules/club-payments/charge-alerts";
import { clubPaymentNote, quoteClubCharge } from "@/modules/club-payments/charge-domain";
import { clubProviderIdempotencyKey } from "@/modules/club-payments/charge-keys";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import { clubProviderPayReady } from "@/modules/club-payments/provider-readiness";
import { getPayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";
import { getStripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";
import { openAccessToken } from "@/modules/club-payments/token-store";
import { isAccountEmailConfigured } from "@/modules/communications/account-email";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { directorGrantIsActive } from "@/modules/organizations/director-grants-domain";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * The scheduled charging of saved cards (#2366), run by the outbox sweep from 8 a.m. Central, before the plan emails.
 *
 * Why a part is charged once: the attempt, with its idempotency key, is written under the charge's row lock before the
 * company is contacted, and a charge has at most one active attempt, so a second sweep or a payer paying by hand cannot
 * also send one. Everything is checked again under that lock: the switch, the feature, the club, the same approved
 * connection the payer agreed to, the plan, the permission, the part, its date and the agreed total.
 *
 * Nothing here marks a charge paid: only the signed confirmation does. A send with no answer stays in progress and never
 * gets a new key. Stripe keeps a key for at least 24 hours, so the same request is repeated within that; Square publishes
 * no such period, so its unanswered sends are held for the confirmation and shown to the director and staff.
 */

export const AUTOPAY_START_HOUR = 8;

export type ClubAutopayResult = {
  status: "OFF" | "NOT_DUE" | "RAN";
  setUp: number;
  sent: number;
  refused: number;
  unknown: number;
  gaveUp: number;
  failed: number;
};

type Options = { now?: Date; processorFor?: ProcessorFor; clock?: () => number };

const itemSelect = {
  id: true,
  chargeId: true,
  totalCents: true,
  declineNoticeAt: true,
  autopay: {
    select: {
      id: true,
      organizationId: true,
      connectionId: true,
      payerEmail: true,
      linkVersion: true,
      organization: { select: { name: true } },
      plan: { select: { description: true, partCount: true } },
    },
  },
  charge: { select: { planSequence: true, amountCents: true } },
} satisfies Prisma.ClubAutopayItemSelect;
type Item = Prisma.ClubAutopayItemGetPayload<{ select: typeof itemSelect }>;

export async function runClubAutopay(options: Options = {}): Promise<ClubAutopayResult> {
  const now = options.now ?? new Date();
  const processorFor = options.processorFor ?? getClubCardProcessor;
  const result: ClubAutopayResult = { status: "OFF", setUp: 0, sent: 0, refused: 0, unknown: 0, gaveUp: 0, failed: 0 };
  if (!clubAutopayEnabled()) return result;
  result.setUp = await finishAutopaySetups({ now, processorFor });
  if (conferenceHour(now) < AUTOPAY_START_HOUR) return { ...result, status: "NOT_DUE" };
  result.status = "RAN";
  const prisma = getPrisma();
  const today = calendarDateIn(now);
  const clock = options.clock ?? Date.now;
  const started = clock();
  const messageIds: string[] = [];

  // A permission with nothing left to charge is finished, and its email address goes with it.
  const done = await prisma.clubAutopay.findMany({ where: { status: "ACTIVE", items: { none: { charge: { status: "OPEN" } } } }, select: { id: true } });
  for (const { id } of done) await prisma.$transaction((tx) => stopClubAutopays(tx, { id }, "COMPLETED", now));

  await resendUnanswered(now, today, processorFor, result, () => clock() - started < AUTOPAY_BUDGET_MS);

  // Parts whose date has come, under a live permission.
  const items = await prisma.clubAutopayItem.findMany({
    where: { gaveUpAt: null, autopay: { status: "ACTIVE" }, charge: { status: "OPEN", dueDate: { lte: today }, dueEmailSentAt: null } },
    orderBy: [{ dueDate: "asc" }, { id: "asc" }],
    select: itemSelect,
  });
  let dispatched = 0;
  for (const item of items) {
    try {
      const tries = await prisma.clubCardPaymentAttempt.findMany({
        where: { chargeId: item.chargeId, autopayId: item.autopay.id },
        orderBy: { createdAt: "asc" },
        select: { status: true, completedAt: true, activeChargeKey: true },
      });
      if (tries.some((attempt) => attempt.activeChargeKey)) continue;
      const refused = tries.filter((attempt) => attempt.status === "FAILED" || attempt.status === "CANCELED");
      if (refused.length >= AUTOPAY_MAX_TRIES) {
        if (await giveUp(item, "DECLINED", now, messageIds)) result.gaveUp += 1;
        continue;
      }
      if (refused.length > 0) {
        const again = retryDate(refused[refused.length - 1]!.completedAt ?? now);
        await sendRetryNotice(item, again, now, messageIds);
        if (again > today) continue;
      }
      if (dispatched >= AUTOPAY_CHARGE_CAP || clock() - started >= AUTOPAY_BUDGET_MS) continue;
      const outcome = await chargePart(item, tries.length + 1, now, today, processorFor);
      if (outcome === "AMOUNT_CHANGED") {
        if (await giveUp(item, "AMOUNT_CHANGED", now, messageIds)) result.gaveUp += 1;
      } else if (outcome !== "SKIPPED") {
        dispatched += 1;
        if (outcome === "SENT") result.sent += 1;
        else if (outcome === "REFUSED") result.refused += 1;
        else result.unknown += 1;
      }
    } catch (error) {
      result.failed += 1;
      logError("An automatic charge could not be handled", error, { organizationId: item.autopay.organizationId, chargeId: item.chargeId });
    }
  }

  await deliverAutopayEmails(messageIds);
  return result;
}

/** Ends automatic charging of one part; the plan emails then send its pay link, and the director is told now. */
async function giveUp(item: Item, reason: "DECLINED" | "AMOUNT_CHANGED", now: Date, messageIds: string[]): Promise<boolean> {
  const prisma = getPrisma();
  const branding = await loadBranding();
  const { autopay, charge } = item;
  const grants = await prisma.clubDirectorGrant.findMany({
    where: {
      organizationId: autopay.organizationId,
      role: { in: ["DIRECTOR", "DEPUTY"] },
      revokedAt: null,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      attendeeAccount: { disabledAt: null, status: "ACTIVE" },
    },
    select: { effectiveFrom: true, effectiveTo: true, revokedAt: true, role: true, attendeeAccount: { select: { email: true } } },
  });
  const directors = [...new Set(grants.filter((grant) => directorGrantIsActive(grant, now)).map((grant) => grant.attendeeAccount.email))];
  const queued = await prisma.$transaction(async (tx) => {
    const claimed = await tx.clubAutopayItem.updateMany({ where: { id: item.id, gaveUpAt: null }, data: { gaveUpAt: now, gaveUpReason: reason } });
    if (claimed.count !== 1) return null;
    await writeAuditLog({
      action: "CLUB_AUTOPAY_GAVE_UP",
      entityType: "ClubCharge",
      entityId: item.chargeId,
      summary: "Automatic charging of a plan payment ended without a payment.",
      metadata: { organizationId: autopay.organizationId, chargeId: item.chargeId, autopayId: autopay.id, totalCents: item.totalCents, reason },
    }, tx);
    if (!isAccountEmailConfigured()) return [];
    const content = autopayDirectorEmail({
      clubName: autopay.organization.name,
      description: autopay.plan.description,
      amountCents: charge.amountCents,
      sequence: charge.planSequence ?? 0,
      partCount: autopay.plan.partCount,
      chargesUrl: new URL(`/account/clubs/${autopay.organizationId}/card-payments/charges`, getServerEnv().APP_BASE_URL).toString(),
      declined: reason === "DECLINED",
      productName: branding.productName,
    });
    const ids: string[] = [];
    for (const [index, email] of directors.entries()) {
      ids.push(await queueAutopayEmail(tx, {
        branding,
        templateKey: CLUB_AUTOPAY_DIRECTOR_TEMPLATE_KEY,
        to: email,
        clubName: autopay.organization.name,
        content,
        organizationId: autopay.organizationId,
        idempotencyKey: `club-autopay-director:${item.id}:${index}`,
      }));
    }
    return ids;
  });
  if (queued) messageIds.push(...queued);
  return queued !== null;
}

/** Tells the payer once that the first try did not go through and when the second is. */
async function sendRetryNotice(item: Item, retryOn: string, now: Date, messageIds: string[]) {
  if (item.declineNoticeAt || !item.autopay.payerEmail || !isAccountEmailConfigured()) return;
  const branding = await loadBranding();
  const { autopay } = item;
  const id = await getPrisma().$transaction(async (tx) => {
    const claimed = await tx.clubAutopayItem.updateMany({ where: { id: item.id, declineNoticeAt: null }, data: { declineNoticeAt: now } });
    if (claimed.count !== 1) return null;
    return queueAutopayEmail(tx, {
      branding,
      templateKey: CLUB_AUTOPAY_DECLINED_TEMPLATE_KEY,
      to: autopay.payerEmail!,
      clubName: autopay.organization.name,
      content: autopayRetryEmail({ clubName: autopay.organization.name, description: autopay.plan.description, amountCents: item.totalCents, retryOn: formatLongDate(retryOn), stopUrl: autopayStopUrl(autopay), productName: branding.productName }),
      organizationId: autopay.organizationId,
      idempotencyKey: `club-autopay-retry:${item.id}`,
    });
  });
  if (id) messageIds.push(id);
}

/** Everything that must still be true at the moment of sending, read under the charge's and the permission's row locks. */
async function stillAllowed(tx: Prisma.TransactionClient, autopayId: string, chargeId: string, today: string) {
  if (!clubAutopayEnabled()) return null;
  await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${chargeId} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "ClubAutopay" WHERE "id" = ${autopayId} FOR UPDATE`;
  const autopay = await tx.clubAutopay.findFirst({
    where: { id: autopayId, status: "ACTIVE" },
    select: { id: true, organizationId: true, connectionId: true, payerEmail: true, providerCustomerId: true, providerCardId: true },
  });
  if (!autopay?.providerCustomerId || !autopay.providerCardId) return null;
  const item = await tx.clubAutopayItem.findFirst({ where: { autopayId, chargeId, gaveUpAt: null }, select: { totalCents: true } });
  const charge = await tx.clubCharge.findFirst({
    where: { id: chargeId, organizationId: autopay.organizationId, status: "OPEN", dueDate: { lte: today }, dueEmailSentAt: null, plan: { cancelledAt: null } },
    select: { description: true, amountCents: true, payerPaysCardFee: true },
  });
  if (!item || !charge) return null;
  const club = await tx.organization.findFirst({
    where: { ...conferenceClubWhere(), id: autopay.organizationId, clubOptionalFeatures: { some: { featureKey: CARD_PAYMENTS_FEATURE_KEY } } },
    select: { name: true },
  });
  const connection = await tx.clubPaymentConnection.findFirst({
    where: { id: autopay.connectionId, organizationId: autopay.organizationId, status: "APPROVED" },
    select: { id: true, provider: true, providerAccountId: true, providerLocationId: true, sealedAccessToken: true },
  });
  if (!club || !connection?.providerAccountId || !connection.providerLocationId || !connection.sealedAccessToken || !clubProviderPayReady(connection.provider)) return null;
  return { autopay, item, charge, club, connection: { ...connection, providerAccountId: connection.providerAccountId, providerLocationId: connection.providerLocationId, sealedAccessToken: connection.sealedAccessToken } };
}

type Allowed = NonNullable<Awaited<ReturnType<typeof stillAllowed>>>;
type ChargeOutcome = "SENT" | "REFUSED" | "UNKNOWN" | "SKIPPED" | "AMOUNT_CHANGED";

function environmentOf(provider: string) {
  if (provider === "STRIPE") return getStripeConnectConfiguration().mode;
  return provider === "PAYPAL" ? getPayPalPartnerConfiguration().mode : getSquareOAuthConfiguration().environment;
}

async function chargePart(item: Item, tryNumber: number, now: Date, today: string, processorFor: ProcessorFor): Promise<ChargeOutcome> {
  const prisma = getPrisma();
  let prepared: { attemptId: string; idempotencyKey: string; amountCents: number; allowed: Allowed; processor: ClubCardProcessor; accessToken: string } | "AMOUNT_CHANGED" | null;
  try {
    prepared = await prisma.$transaction(async (tx) => {
      const allowed = await stillAllowed(tx, item.autopay.id, item.chargeId, today);
      if (!allowed) return null;
      if (await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId: item.chargeId, activeChargeKey: { not: null } }, select: { id: true } })) return null;
      const quote = quoteClubCharge(allowed.charge);
      if (quote.totalCents !== allowed.item.totalCents) return "AMOUNT_CHANGED" as const;
      const processor = processorFor(allowed.connection.provider);
      if (!processor?.chargeSaved) return null;
      const accessToken = allowed.connection.provider === "SQUARE" ? openAccessToken(allowed.connection.id, allowed.connection.sealedAccessToken) : "";
      const clientKey = `autopay:${item.autopay.id}:${item.chargeId}:${tryNumber}`;
      const attempt = await tx.clubCardPaymentAttempt.create({
        data: {
          organizationId: allowed.autopay.organizationId,
          chargeId: item.chargeId,
          connectionId: allowed.connection.id,
          provider: allowed.connection.provider,
          environment: environmentOf(allowed.connection.provider),
          providerAccountId: allowed.connection.providerAccountId,
          providerLocationId: allowed.connection.providerLocationId,
          clientIdempotencyKey: clientKey,
          providerIdempotencyKey: clubProviderIdempotencyKey(item.chargeId, clientKey),
          activeChargeKey: item.chargeId,
          amountCents: quote.totalCents,
          surchargeCents: quote.surchargeCents,
          payerEmail: allowed.autopay.payerEmail,
          autopayId: item.autopay.id,
          lastRequestedAt: now,
        },
        select: { id: true, providerIdempotencyKey: true },
      });
      await writeAuditLog({
        action: "CLUB_AUTOPAY_CHARGE_SENT",
        entityType: "ClubCharge",
        entityId: item.chargeId,
        summary: "Sent an automatic charge to the club's payment company.",
        metadata: { organizationId: allowed.autopay.organizationId, chargeId: item.chargeId, autopayId: item.autopay.id, attemptId: attempt.id, totalCents: quote.totalCents },
      }, tx);
      return { attemptId: attempt.id, idempotencyKey: attempt.providerIdempotencyKey, amountCents: quote.totalCents, allowed, processor, accessToken };
    });
  } catch (error) {
    // Another send for this part got there first.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "SKIPPED";
    throw error;
  }
  if (prepared === "AMOUNT_CHANGED") return prepared;
  if (!prepared) return "SKIPPED";
  return send(prepared, now);
}

/** Makes the call for a written attempt and records a definite answer. An unclear one changes nothing. */
async function send(
  prepared: { attemptId: string; idempotencyKey: string; amountCents: number; allowed: Allowed; processor: ClubCardProcessor; accessToken: string },
  now: Date,
): Promise<"SENT" | "REFUSED" | "UNKNOWN"> {
  const { allowed, attemptId } = prepared;
  const answer = await prepared.processor.chargeSaved!({
    accessToken: prepared.accessToken,
    accountId: allowed.connection.providerAccountId,
    locationId: allowed.connection.providerLocationId,
    customerId: allowed.autopay.providerCustomerId!,
    cardId: allowed.autopay.providerCardId!,
    amountCents: prepared.amountCents,
    idempotencyKey: prepared.idempotencyKey,
    referenceId: attemptId,
    note: clubPaymentNote(allowed.club.name, allowed.charge.description),
  }).catch(() => ({ kind: "UNKNOWN" as const }));
  if (answer.kind === "UNKNOWN") return "UNKNOWN";
  const attempts = getPrisma().clubCardPaymentAttempt;
  if (answer.kind === "SENT") {
    await attempts.updateMany({ where: { id: attemptId, status: "PROCESSING" }, data: { providerPaymentId: answer.paymentId, providerStatus: answer.status, providerStatusAt: now } });
    return "SENT";
  }
  logWarn("An automatic charge was refused", { attemptId, providerCode: answer.code });
  await attempts.updateMany({
    where: { id: attemptId, status: "PROCESSING" },
    data: { status: "FAILED", activeChargeKey: null, providerPaymentId: answer.paymentId ?? null, failureCode: answer.code.slice(0, 80), failureMessage: "The provider refused the automatic charge.", completedAt: now, payerEmail: null },
  });
  return "REFUSED";
}

/**
 * Sends with no answer. Stripe: the same request with the same key while Stripe is sure to still know it, and only if the
 * charge would still be allowed. Everything else waits for the signed confirmation; after a day staff are alerted.
 */
async function resendUnanswered(now: Date, today: string, processorFor: ProcessorFor, result: ClubAutopayResult, haveTime: () => boolean) {
  const prisma = getPrisma();
  const waiting = await prisma.clubCardPaymentAttempt.findMany({
    where: { autopayId: { not: null }, status: "PROCESSING", activeChargeKey: { not: null }, providerPaymentId: null, lastRequestedAt: { lt: new Date(now.getTime() - AUTOPAY_RESEND_AFTER_MS) } },
    orderBy: { createdAt: "asc" },
    take: AUTOPAY_CHARGE_CAP,
    select: { id: true, chargeId: true, autopayId: true, provider: true, amountCents: true, providerAccountId: true, providerIdempotencyKey: true, createdAt: true },
  });
  for (const attempt of waiting) {
    if (now.getTime() - attempt.createdAt.getTime() >= STRIPE_RESEND_MAX_MS) {
      // Too old to repeat: someone has to look in the church's payment account. Repeat alerts are held back by the alert itself.
      await alertClubPaymentNeedsReview({ attemptId: attempt.id, reason: "AUTOMATIC_CHARGE_UNCONFIRMED" });
      continue;
    }
    if (attempt.provider !== "STRIPE" || !haveTime()) continue;
    try {
      const allowed = await prisma.$transaction(async (tx) => {
        const found = await stillAllowed(tx, attempt.autopayId!, attempt.chargeId, today);
        if (!found || found.connection.providerAccountId !== attempt.providerAccountId) return null;
        const claimed = await tx.clubCardPaymentAttempt.updateMany({ where: { id: attempt.id, status: "PROCESSING", providerPaymentId: null }, data: { lastRequestedAt: now, requestCount: { increment: 1 } } });
        return claimed.count === 1 ? found : null;
      });
      const processor = allowed ? processorFor("STRIPE") : null;
      if (!allowed || !processor?.chargeSaved) continue;
      const outcome = await send({ attemptId: attempt.id, idempotencyKey: attempt.providerIdempotencyKey, amountCents: attempt.amountCents, allowed, processor, accessToken: "" }, now);
      if (outcome === "SENT") result.sent += 1;
      else if (outcome === "REFUSED") result.refused += 1;
      else result.unknown += 1;
    } catch (error) {
      result.failed += 1;
      logError("An unanswered automatic charge could not be repeated", error, { chargeId: attempt.chargeId });
    }
  }
}
