import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calendarDateIn } from "@/modules/calendar/domain";
import {
  AUTOPAY_CONSENT_VERSION,
  AUTOPAY_NOT_SENT_PREFIX,
  clubAutopayEnabled,
  consentText,
  providerCanAutopay,
  retryDate,
  type ConsentItem,
} from "@/modules/club-payments/autopay-domain";
import { autopayStopLinks } from "@/modules/club-payments/autopay-link";
import { stopClubAutopays } from "@/modules/club-payments/autopay-stop";
import { quoteClubCharge } from "@/modules/club-payments/charge-domain";
import { auditFields, ClubChargeError } from "@/modules/club-payments/charge-errors";
import type { ClubPaymentActor } from "@/modules/club-payments/repository";

/**
 * Automatic charging (#2366): what a payer can be offered, recording their permission, stopping it, and what the director
 * sees. Nothing here talks to a payment company; saving the card is `autopay-setup` and charging it `autopay-charges`.
 */

type Db = Prisma.TransactionClient;

type OfferCharge = { id: string; organizationId: string; planId: string | null };
type OfferConnection = { id: string; provider: string; status: string } | null;

/**
 * The box a payer may tick while paying this part, or null: the director offered it, the company can save cards (Square
 * needs the newer permissions), nothing is already set up for the plan, and at least one other unpaid part is due after today.
 */
export async function autopayOffer(db: Db, charge: OfferCharge, connection: OfferConnection, clubName: string, now: Date, resumingAttemptId?: string): Promise<{ items: ConsentItem[]; text: string } | null> {
  if (!clubAutopayEnabled() || !charge.planId || !connection || connection.status !== "APPROVED" || !providerCanAutopay(connection.provider)) return null;
  const plan = await db.clubPaymentPlan.findFirst({ where: { id: charge.planId, organizationId: charge.organizationId }, select: { autopayOffered: true, cancelledAt: true } });
  if (!plan?.autopayOffered || plan.cancelledAt) return null;
  if (connection.provider === "SQUARE") {
    const scoped = await db.clubPaymentConnection.findFirst({ where: { id: connection.id, autopayScopesGrantedAt: { not: null } }, select: { id: true } });
    if (!scoped) return null;
  }
  const live = await db.clubAutopay.findFirst({ where: { livePlanKey: charge.planId }, select: { status: true, setupAttemptId: true } });
  if (live && !(live.status === "PENDING" && live.setupAttemptId === resumingAttemptId)) {
    if (live.status !== "PENDING") return null;
    const setup = await db.clubCardPaymentAttempt.findUnique({ where: { id: live.setupAttemptId }, select: { status: true } });
    if (setup && setup.status !== "FAILED" && setup.status !== "CANCELED") return null;
  }
  const parts = await db.clubCharge.findMany({
    where: { planId: charge.planId, organizationId: charge.organizationId, status: "OPEN", id: { not: charge.id }, dueDate: { gt: calendarDateIn(now) } },
    orderBy: { dueDate: "asc" },
    select: { id: true, dueDate: true, amountCents: true, payerPaysCardFee: true },
  });
  const items = parts.flatMap((part) => (part.dueDate ? [{ chargeId: part.id, dueDate: part.dueDate, totalCents: quoteClubCharge(part).totalCents }] : []));
  if (items.length === 0) return null;
  return { items, text: consentText(clubName, items) };
}

/**
 * Records the permission with the payment it was given on, in that payment's own transaction. The wording the browser
 * showed must be exactly what the server works out now, so what is kept is what the payer read. It does nothing until the
 * payment is confirmed and the card saved.
 */
export async function recordAutopayConsent(
  db: Db,
  input: {
    charge: OfferCharge;
    connection: NonNullable<OfferConnection>;
    clubName: string;
    attemptId: string;
    consent: { version: number; text: string };
    payerEmail: string;
    now: Date;
  },
): Promise<void> {
  const offer = await autopayOffer(db, input.charge, input.connection, input.clubName, input.now);
  if (!offer) throw new ClubChargeError("PAYMENT_UNAVAILABLE", "Automatic charges aren't available for this payment. Reload the page, then pay without them.");
  if (input.consent.version !== AUTOPAY_CONSENT_VERSION || input.consent.text !== offer.text) {
    throw new ClubChargeError("PAYMENT_UNAVAILABLE", "The amounts or dates for automatic charges have changed. Reload the page and check them before you pay.");
  }
  const planId = input.charge.planId!;
  // An earlier try whose payment failed gives up its place.
  await db.clubAutopay.updateMany({ where: { livePlanKey: planId, status: "PENDING" }, data: { status: "FAILED", livePlanKey: null, payerEmail: null, stopReason: "PAYMENT_FAILED" } });
  const autopay = await db.clubAutopay.create({
    data: {
      organizationId: input.charge.organizationId,
      planId,
      connectionId: input.connection.id,
      provider: input.connection.provider,
      setupAttemptId: input.attemptId,
      livePlanKey: planId,
      payerEmail: input.payerEmail,
      consentVersion: AUTOPAY_CONSENT_VERSION,
      consentText: offer.text,
      consentedAt: input.now,
    },
    select: { id: true },
  });
  await db.clubAutopayItem.createMany({ data: offer.items.map((item) => ({ autopayId: autopay.id, ...item })) });
  await writeAuditLog({
    action: "CLUB_AUTOPAY_CONSENTED",
    entityType: "ClubAutopay",
    entityId: autopay.id,
    summary: "A payer agreed to automatic charges for a club payment plan.",
    metadata: { organizationId: input.charge.organizationId, planId, chargeIds: offer.items.map((item) => item.chargeId), amountsCents: offer.items.map((item) => item.totalCents) },
  }, db);
}

/** Whether this part will be charged automatically, and when: the retry day after a refused card. */
export async function autopayCoveredDate(chargeId: string): Promise<string | null> {
  if (!clubAutopayEnabled()) return null;
  const item = await getPrisma().clubAutopayItem.findFirst({ where: { chargeId, gaveUpAt: null, autopay: { status: "ACTIVE" } }, select: { dueDate: true, autopayId: true } });
  if (!item) return null;
  const attempts = await getPrisma().clubCardPaymentAttempt.findMany({
    where: { chargeId, autopayId: item.autopayId, status: { in: ["FAILED", "CANCELED"] } },
    orderBy: { createdAt: "asc" },
    select: { completedAt: true, failureCode: true },
  });
  const refused = attempts.filter((attempt) => !attempt.failureCode?.startsWith(AUTOPAY_NOT_SENT_PREFIX)).at(-1);
  return refused?.completedAt ? retryDate(refused.completedAt) : item.dueDate;
}

/* ------------------------------ The stop link ------------------------------ */

export type AutopayStopView = {
  clubName: string;
  description: string;
  cardLabel: string | null;
  /** False once stopped (by anyone) or never set up. */
  active: boolean;
  /** Parts that would still be charged. */
  upcoming: { dueDate: string; totalCents: number }[];
  /** False while the server switch is off: nothing is being charged, though the permission still stands. */
  running: boolean;
  /** A charge has been sent to the payment company and not yet confirmed, so stopping may be too late for it. */
  inFlight: boolean;
};

async function autopayForToken(token: string) {
  const id = autopayStopLinks.idFromToken(token);
  if (!id) return null;
  const autopay = await getPrisma().clubAutopay.findUnique({
    where: { id },
    select: {
      id: true,
      organizationId: true,
      linkVersion: true,
      status: true,
      cardLabel: true,
      organization: { select: { name: true } },
      plan: { select: { description: true } },
      items: { orderBy: { dueDate: "asc" }, select: { dueDate: true, totalCents: true, gaveUpAt: true, charge: { select: { status: true } } } },
    },
  });
  return autopay && autopayStopLinks.matches(token, autopay) ? autopay : null;
}

export async function loadAutopayStopView(token: string): Promise<AutopayStopView | null> {
  const autopay = await autopayForToken(token);
  if (!autopay) return null;
  const inFlight = await getPrisma().clubCardPaymentAttempt.count({ where: { autopayId: autopay.id, activeChargeKey: { not: null } } });
  const active = autopay.status === "ACTIVE" || autopay.status === "PENDING";
  return {
    clubName: autopay.organization.name,
    description: autopay.plan.description,
    cardLabel: autopay.cardLabel,
    active,
    upcoming: active ? autopay.items.filter((item) => !item.gaveUpAt && item.charge.status === "OPEN").map((item) => ({ dueDate: item.dueDate, totalCents: item.totalCents })) : [],
    running: clubAutopayEnabled(),
    inFlight: inFlight > 0,
  };
}

/** Stops from the emailed link. Pressing it again is fine. False for a link that is not genuine. */
export async function stopAutopayByToken(token: string, now = new Date()): Promise<boolean> {
  const autopay = await autopayForToken(token);
  if (!autopay) return false;
  await getPrisma().$transaction((tx) => stopClubAutopays(tx, { id: autopay.id }, "PAYER", now));
  return true;
}

/* ------------------------------ The director side ------------------------------ */

/** The director stops a plan's automatic charges. Another club's plan is "not found". */
export async function stopPlanAutopayAsDirector(organizationId: string, planId: string, actor: ClubPaymentActor, now = new Date()): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const plan = await tx.clubPaymentPlan.findFirst({ where: { id: planId, organizationId }, select: { id: true } });
    if (!plan) throw new ClubChargeError("NOT_FOUND", "That payment plan could not be found.");
    await stopClubAutopays(tx, { planId, organizationId }, "DIRECTOR", now, auditFields(actor));
  });
}

/** Whether a new plan of this club may offer automatic charges, or only after Square is connected again. */
export async function autopayAvailability(organizationId: string, db: Db = getPrisma()): Promise<{ available: boolean; needsReconnect: boolean }> {
  const none = { available: false, needsReconnect: false };
  if (!clubAutopayEnabled()) return none;
  const connection = await db.clubPaymentConnection.findFirst({
    where: { organizationId, status: "APPROVED" },
    select: { provider: true, autopayScopesGrantedAt: true },
  });
  if (!connection || !providerCanAutopay(connection.provider)) return none;
  if (connection.provider === "SQUARE" && !connection.autopayScopesGrantedAt) return { available: false, needsReconnect: true };
  return { available: true, needsReconnect: false };
}

export type PartAutoState = "SCHEDULED" | "RETRYING" | "GAVE_UP" | "UNCONFIRMED";

export type PlanAutopayView = {
  status: "ACTIVE" | "STOPPED";
  /** Active, but the server switch is off, so nothing is charged. */
  paused: boolean;
  cardLabel: string | null;
  stopReason: string | null;
  stoppedAt: string | null;
  parts: Record<string, PartAutoState>;
};

/** The latest permission of each plan that got as far as a saved card, and where each covered unpaid part stands. */
export async function loadPlanAutopays(organizationId: string, planIds: string[]): Promise<Map<string, PlanAutopayView>> {
  const found = new Map<string, PlanAutopayView>();
  if (planIds.length === 0) return found;
  const prisma = getPrisma();
  const rows = await prisma.clubAutopay.findMany({
    where: { organizationId, planId: { in: planIds }, status: { in: ["ACTIVE", "STOPPED"] } },
    orderBy: { createdAt: "desc" },
    select: { id: true, planId: true, status: true, cardLabel: true, stopReason: true, stoppedAt: true, items: { select: { chargeId: true, gaveUpAt: true, charge: { select: { status: true } } } } },
  });
  const latest = rows.filter((row, index) => rows.findIndex((other) => other.planId === row.planId) === index);
  const attempts = latest.length === 0 ? [] : await prisma.clubCardPaymentAttempt.findMany({
    where: { organizationId, autopayId: { in: latest.map((row) => row.id) } },
    select: { chargeId: true, autopayId: true, status: true, activeChargeKey: true, createdAt: true, failureCode: true },
  });
  const unconfirmedBefore = Date.now() - 60 * 60 * 1000;
  const paused = !clubAutopayEnabled();
  for (const row of latest) {
    const parts: Record<string, PartAutoState> = {};
    for (const item of row.items) {
      if (item.charge.status !== "OPEN") continue;
      const mine = attempts.filter((attempt) => attempt.autopayId === row.id && attempt.chargeId === item.chargeId);
      if (mine.some((attempt) => attempt.activeChargeKey && attempt.createdAt.getTime() < unconfirmedBefore)) parts[item.chargeId] = "UNCONFIRMED";
      else if (item.gaveUpAt) parts[item.chargeId] = "GAVE_UP";
      else if (row.status !== "ACTIVE" || paused) continue;
      else parts[item.chargeId] = mine.some((attempt) => (attempt.status === "FAILED" || attempt.status === "CANCELED") && !attempt.failureCode?.startsWith(AUTOPAY_NOT_SENT_PREFIX)) ? "RETRYING" : "SCHEDULED";
    }
    found.set(row.planId, {
      status: row.status === "ACTIVE" ? "ACTIVE" : "STOPPED",
      paused: row.status === "ACTIVE" && paused,
      cardLabel: row.cardLabel,
      stopReason: row.stopReason,
      stoppedAt: row.stoppedAt ? row.stoppedAt.toISOString() : null,
      parts,
    });
  }
  return found;
}
