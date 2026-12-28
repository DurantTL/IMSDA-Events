import { formatCents } from "@/modules/payments/format-cents";
import "server-only";

import { Prisma, type RegistrationAdjustmentKind } from "@prisma/client";
import { z } from "zod";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { promoCodeConflictMessage } from "@/modules/promo-codes/domain";
import { claimPromoCode, PromoCodeOperationError, PublicPromoCodeError } from "@/modules/promo-codes/repository";
import { reconcileSessionFees } from "@/modules/event-sessions/fees";
import { getRegistrationById } from "@/modules/registrations/repository";
import { fundAwardSchema } from "@/modules/scholarship-funds/domain";
import { recordFundAward } from "@/modules/scholarship-funds/repository";
import { formatPersonName } from "@/lib/person-name";
import { attendeePriceCents, attendeeShareCentsFrom } from "@/modules/registrations/person-price";
import { appendLedgerEntry, appendTotalChange, staffLedgerActor } from "@/modules/ledger/entries";
import { systemActor } from "@/modules/ledger/domain";
import type { LedgerEntryKind } from "@/modules/ledger/domain";

/**
 * Staff adjustments to what a registration owes (#396): scholarships,
 * discounts, a promo code applied after submission, and corrections.
 *
 * Each adjustment is a line that is never edited. The registration total is
 * the priced total plus every line, so balances, reminders, exports, and
 * online payment all see the adjusted amount without knowing about lines.
 * Repricing (amendments, payment-choice changes) adds the lines back on top
 * of the new priced total with {@link adjustmentTotalCents}.
 */

export const createAdjustmentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("SCHOLARSHIP"),
    amountCents: z.number().int().min(1, "Enter an amount.").max(10_000_000),
    reason: z.string().trim().min(3, "Enter a reason.").max(500),
    attendeeId: z.string().trim().min(1).max(64).optional(),
    /** Draws the scholarship on the event's scholarship fund (#398), optionally marked pledged, not yet received. */
    fundAward: fundAwardSchema.optional(),
  }).strict(),
  z.object({
    kind: z.literal("DISCOUNT"),
    amountCents: z.number().int().min(1, "Enter an amount.").max(10_000_000),
    reason: z.string().trim().min(3, "Enter a reason.").max(500),
    attendeeId: z.string().trim().min(1).max(64).optional(),
  }).strict(),
  z.object({
    kind: z.literal("CORRECTION"),
    /** Positive raises the amount owed; negative lowers it. */
    amountCents: z.number().int().min(-10_000_000).max(10_000_000).refine((value) => value !== 0, "Enter an amount."),
    reason: z.string().trim().min(3, "Enter a reason.").max(500),
    attendeeId: z.string().trim().min(1).max(64).optional(),
  }).strict(),
  z.object({
    kind: z.literal("PROMO_CODE"),
    code: z.string().trim().min(1, "Enter a promo code.").max(40),
    reason: z.string().trim().min(3, "Enter a reason.").max(500),
    /** One person in the registration (#397): the code prices that person's share only. */
    attendeeId: z.string().trim().min(1).max(64).optional(),
  }).strict(),
  z.object({
    kind: z.literal("PRICE_OVERRIDE"),
    /** The one person whose price is set (#1509); required. */
    attendeeId: z.string().trim().min(1, "Choose a person.").max(64),
    /** The person's new price, in cents: what they owe in total for themselves, adjustments included. */
    priceCents: z.number().int("Enter a price.").min(0, "The price can't be less than $0.").max(10_000_000),
    reason: z.string().trim().min(3, "Enter a reason.").max(500),
  }).strict(),
]);

export const reverseAdjustmentSchema = z.object({
  reason: z.string().trim().min(3, "Enter a reason.").max(500),
}).strict();

export type CreateAdjustmentInput = z.infer<typeof createAdjustmentSchema>;

export type AdjustmentErrorCode =
  | "REGISTRATION_NOT_FOUND"
  | "REGISTRATION_NOT_ADJUSTABLE"
  | "ADJUSTMENT_NOT_FOUND"
  | "ADJUSTMENT_ALREADY_REVERSED"
  | "MEAL_ADJUSTMENT_NOT_REVERSIBLE"
  | "ASSET_ADJUSTMENT_NOT_REVERSIBLE"
  | "SESSION_FEE_ADJUSTMENT_NOT_REVERSIBLE"
  | "TOTAL_BELOW_ZERO"
  | "TOTAL_BELOW_PAID"
  | "PROMO_ALREADY_APPLIED"
  | "PROMO_INVALID"
  | "ATTENDEE_NOT_FOUND"
  | "ATTENDEE_PRICE_UNKNOWN"
  | "PRICE_OVERRIDE_UNCHANGED"
  | "FUND_AWARD_NOT_ALLOWED";

export class AdjustmentError extends Error {
  constructor(public readonly code: AdjustmentErrorCode, message: string) {
    super(message);
    this.name = "AdjustmentError";
  }
}

type Client = Prisma.TransactionClient;

function cents(value: { toString(): string } | number) {
  return Math.round(Number(value) * 100);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * One person's current share of what the registration owes: their priced lines plus every adjustment line (and
 * reversal) that names them, except meal and item lines. Null when the registration has no per-person pricing for them.
 */
async function attendeeShareCents(
  tx: Client,
  registration: Parameters<typeof attendeePriceCents>[0] & { id: string },
  attendee: { id: string },
  attendeeIndex: number,
) {
  const adjusted = await tx.registrationAdjustment.aggregate({
    // Meal, item and session charges are not part of the person's price, so an override never cancels them.
    where: { registrationId: registration.id, registrationAttendeeId: attendee.id, kind: { notIn: ["MEAL", "ASSET", "SESSION_FEE"] } },
    _sum: { amountCents: true },
  });
  return attendeeShareCentsFrom(registration, attendeeIndex, adjusted._sum.amountCents ?? 0);
}

/**
 * Records a price-override line in the ledger (#1509), in the caller's transaction: a CHARGE when the person's price went
 * up, a DISCOUNT when it came down. Money only (an attendee position, never a name).
 */
async function appendPriceOverrideLedgerEntry(
  tx: Client,
  input: {
    eventId: string; registrationId: string; actorUserId: string; adjustmentId: string;
    attendeeIndex: number; previousPriceCents: number; newPriceCents: number;
  },
) {
  const changeCents = input.newPriceCents - input.previousPriceCents;
  const kind: LedgerEntryKind = changeCents > 0 ? "CHARGE" : "DISCOUNT";
  await appendLedgerEntry(tx, {
    eventId: input.eventId,
    registrationId: input.registrationId,
    kind,
    amountCents: changeCents,
    currency: "USD",
    pricingSnapshot: {
      ...(input.attendeeIndex >= 0 ? { attendeeIndex: input.attendeeIndex } : {}),
      previousPriceCents: input.previousPriceCents,
      newPriceCents: input.newPriceCents,
      changeCents,
    },
    sourceType: "STAFF_PRICE_OVERRIDE",
    sourceId: input.adjustmentId,
    origin: "LIVE",
    // A ledger row is permanent and keeps no free text; the reason stays on the adjustment line.
    actor: await staffLedgerActor(tx, input.actorUserId),
    reason: null,
  });
}

const discountAdjustmentKinds = new Set<string>(["DISCOUNT", "SCHOLARSHIP", "SPONSORSHIP", "PROMO_CODE"]);

/** The ledger entry for one adjustment line that changed the total (price overrides write their own, above). */
async function appendAdjustmentLedgerEntry(
  tx: Client,
  input: {
    eventId: string; registrationId: string; actorUserId: string | null; adjustmentId: string;
    adjustmentKind: string; previousTotalCents: number; finalTotalCents: number;
    /** Who the ledger names when no staff member did it. */
    systemActorName?: string;
  },
) {
  await appendTotalChange(tx, {
    eventId: input.eventId,
    registrationId: input.registrationId,
    previousTotalCents: input.previousTotalCents,
    finalTotalCents: input.finalTotalCents,
    sourceType: "STAFF_ADJUSTMENT",
    sourceId: input.adjustmentId,
    actor: input.actorUserId ? await staffLedgerActor(tx, input.actorUserId) : systemActor(input.systemActorName ?? "Meal ledger"),
    discount: discountAdjustmentKinds.has(input.adjustmentKind),
    pricingSnapshot: { adjustmentKind: input.adjustmentKind },
  });
}

function attendeeName(attendee: { profileSnapshot: unknown; person: { firstName: string; lastName: string } }) {
  const profile = record(attendee.profileSnapshot);
  const first = typeof profile.firstName === "string" ? profile.firstName : attendee.person.firstName;
  const last = typeof profile.lastName === "string" ? profile.lastName : attendee.person.lastName;
  return formatPersonName({ firstName: first, lastName: last });
}

/** The sum of every adjustment line on a registration, in cents. */
export async function adjustmentTotalCents(client: Client, registrationId: string) {
  const result = await client.registrationAdjustment.aggregate({
    where: { registrationId },
    _sum: { amountCents: true },
  });
  return result._sum.amountCents ?? 0;
}

/**
 * `allowCancelled` lets a CANCELLED registration load so the caller can decide what is still allowed on it (only
 * returning a fund-linked scholarship to the fund, #398). Every other status is refused here, as before.
 */
async function loadRegistration(tx: Client, eventId: string, registrationId: string, options: { allowCancelled?: boolean } = {}) {
  const registration = await tx.registration.findFirst({
    where: { id: registrationId, eventId },
    select: {
      id: true,
      confirmationCode: true,
      status: true,
      totalAmount: true,
      submittedAt: true,
      createdAt: true,
      promoCodeRedemption: { select: { id: true } },
      event: { select: { billingMode: true } },
      attendees: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, profileSnapshot: true, person: { select: { firstName: true, lastName: true } }, attendeeTypeDefinition: { select: { code: true } } },
      },
      publicFormSubmission: { select: { pricingSnapshot: true } },
      operations: {
        where: { type: "AMENDMENT" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { afterSnapshot: true },
      },
      payments: {
        where: { status: "SUCCEEDED" },
        select: { amount: true, refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } } },
      },
    },
  });
  if (!registration) {
    throw new AdjustmentError("REGISTRATION_NOT_FOUND", "That registration could not be found.");
  }
  if (registration.status !== "SUBMITTED" && registration.status !== "CONFIRMED" && !(options.allowCancelled && registration.status === "CANCELLED")) {
    throw notAdjustable();
  }
  const paidCents = registration.payments.reduce((total, payment) => (
    total + cents(payment.amount) - payment.refunds.reduce((sum, refund) => sum + cents(refund.amount), 0)
  ), 0);
  return { ...registration, totalCents: cents(registration.totalAmount), paidCents };
}

function notAdjustable() {
  return new AdjustmentError(
    "REGISTRATION_NOT_ADJUSTABLE",
    "The amount owed can only be adjusted on submitted or confirmed registrations.",
  );
}

function checkNewTotal(currentTotalCents: number, changeCents: number, paidCents: number) {
  const next = currentTotalCents + changeCents;
  if (next < 0) {
    throw new AdjustmentError(
      "TOTAL_BELOW_ZERO",
      `That would make the total less than $0. The most it can come down is ${formatCents(currentTotalCents)}.`,
    );
  }
  // Only a change that lowers the total can create or add to an overpayment; one already there blocks no charge.
  if (changeCents < 0 && next < paidCents) {
    throw new AdjustmentError(
      "TOTAL_BELOW_PAID",
      `That would bring the total (${formatCents(next)}) below what has already been paid (${formatCents(paidCents)}). Record a refund first, then adjust.`,
    );
  }
  return next;
}

async function actorName(tx: Client, actorUserId: string) {
  const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { displayName: true } });
  return actor?.displayName ?? "Staff";
}

async function withRetry<T>(work: (tx: Client) => Promise<T>) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await getPrisma().$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === 4) throw error;
    }
  }
  throw new Error("unreachable");
}

export async function createRegistrationAdjustment(
  eventId: string,
  registrationId: string,
  actorUserId: string,
  input: CreateAdjustmentInput,
) {
  await withRetry(async (tx) => {
    const registration = await loadRegistration(tx, eventId, registrationId);
    let kind: RegistrationAdjustmentKind = input.kind;
    let changeCents: number;
    let promo: { id: string; code: string } | null = null;
    let priceOverride: { previousPriceCents: number; newPriceCents: number } | null = null;
    if (input.kind === "SCHOLARSHIP" && input.fundAward && registration.event?.billingMode === "DEFERRED_ORGANIZATION_INVOICE") {
      // A church-billed registration adjusts an estimate that is invoiced later, not an amount a fund award can cover.
      throw new AdjustmentError(
        "FUND_AWARD_NOT_ALLOWED",
        "A scholarship fund award can't be added to a registration billed to its church. Use a plain scholarship adjustment.",
      );
    }
    const attendeeIndex = input.attendeeId
      ? registration.attendees.findIndex((attendee) => attendee.id === input.attendeeId)
      : -1;
    if (input.attendeeId && attendeeIndex < 0) {
      throw new AdjustmentError("ATTENDEE_NOT_FOUND", "That person isn't on this registration.");
    }
    const attendee = attendeeIndex >= 0 ? registration.attendees[attendeeIndex]! : null;

    if (input.kind === "PROMO_CODE") {
      // Per person only (#397): one code per person, and never on top of a
      // whole-registration code.
      const activePromos = await tx.registrationAdjustment.findMany({
        where: { registrationId, kind: "PROMO_CODE", reversedBy: null, reversesAdjustmentId: null },
        select: { registrationAttendeeId: true, promoCodeId: true },
      });
      const wholeRegistrationPromo = Boolean(registration.promoCodeRedemption)
        || activePromos.some((existing) => !existing.registrationAttendeeId);
      if (wholeRegistrationPromo || (!attendee && activePromos.length > 0)) {
        throw new AdjustmentError(
          "PROMO_ALREADY_APPLIED",
          attendee
            ? "This registration already has a code for everyone on it, so a per-person code would double up. Reverse that code first."
            : "This registration already has a promo code. Use a discount instead, or reverse the earlier code first.",
        );
      }
      if (attendee && activePromos.some((existing) => existing.registrationAttendeeId === attendee.id)) {
        throw new AdjustmentError(
          "PROMO_ALREADY_APPLIED",
          `${attendeeName(attendee)} already has a promo code. Reverse it first to use a different one.`,
        );
      }
      // The code is judged against the price before any adjustments (or that
      // person's share of it), on the date the person registered — so an
      // early-bird code still counts for someone who registered in the
      // early-bird window.
      const personCents = attendee ? attendeePriceCents(registration, attendeeIndex) : null;
      if (attendee && personCents === null) {
        throw new AdjustmentError(
          "ATTENDEE_PRICE_UNKNOWN",
          `There's no per-person price on file for ${attendeeName(attendee)}. Apply the code to the whole registration, or use a discount for the amount.`,
        );
      }
      const pricedCents = personCents ?? registration.totalCents - await adjustmentTotalCents(tx, registrationId);
      const pricingDate = (registration.submittedAt ?? registration.createdAt).toISOString().slice(0, 10);
      try {
        const claimed = await claimPromoCode(tx, {
          eventId,
          submittedCode: input.code,
          eligibleSubtotalCents: pricedCents,
          pricingDate,
          fieldId: "promo_code",
          // A code restricted to attendee types (#102) is only valid for a person of that type; whole-registration
          // staff use of a restricted code is refused (no scope).
          ...(attendee ? { attendeeScope: { kind: "ATTENDEE" as const, attendeeTypeCode: attendee.attendeeTypeDefinition?.code ?? null } } : {}),
        });
        // A church-sponsored code is the registration's only code (#961). The claim above is rolled back with this
        // transaction when the new code conflicts with one already on a person here.
        const heldIds = [...new Set(activePromos.flatMap((existing) => existing.promoCodeId ? [existing.promoCodeId] : []))];
        const heldCodes = heldIds.length > 0
          ? await tx.promoCode.findMany({ where: { id: { in: heldIds } }, select: { normalizedCode: true, sponsoringOrganizationId: true } })
          : [];
        const conflict = promoCodeConflictMessage(
          heldCodes.map((code) => ({ normalizedCode: code.normalizedCode, sponsored: Boolean(code.sponsoringOrganizationId) })),
          { normalizedCode: claimed.evaluation.normalizedCode, sponsored: Boolean(claimed.promoCode.sponsoringOrganizationId) },
        );
        if (conflict) throw new AdjustmentError("PROMO_ALREADY_APPLIED", conflict);
        changeCents = -claimed.evaluation.discountAmountCents;
        promo = { id: claimed.promoCode.id, code: claimed.promoCode.code };
      } catch (error) {
        if (error instanceof PublicPromoCodeError || error instanceof PromoCodeOperationError) {
          throw new AdjustmentError("PROMO_INVALID", error.message);
        }
        throw error;
      }
    } else if (input.kind === "PRICE_OVERRIDE") {
      if (!attendee) throw new AdjustmentError("ATTENDEE_NOT_FOUND", "That person isn't on this registration.");
      const share = await attendeeShareCents(tx, registration, attendee, attendeeIndex);
      if (share === null) {
        throw new AdjustmentError(
          "ATTENDEE_PRICE_UNKNOWN",
          `There's no per-person price on file for ${attendeeName(attendee)}. Use a discount or a correction for the amount.`,
        );
      }
      if (input.priceCents === share) {
        throw new AdjustmentError("PRICE_OVERRIDE_UNCHANGED", `${attendeeName(attendee)} already pays ${formatCents(share)}. Enter a different price.`);
      }
      priceOverride = { previousPriceCents: share, newPriceCents: input.priceCents };
      changeCents = input.priceCents - share;
    } else if (input.kind === "CORRECTION") {
      changeCents = input.amountCents;
    } else {
      kind = input.kind;
      changeCents = -input.amountCents;
    }

    const nextTotal = checkNewTotal(registration.totalCents, changeCents, registration.paidCents);
    const adjustment = await tx.registrationAdjustment.create({
      data: {
        eventId,
        registrationId,
        kind,
        amountCents: changeCents,
        reason: input.reason,
        promoCodeId: promo?.id ?? null,
        promoCodeSnapshot: promo?.code ?? null,
        registrationAttendeeId: attendee?.id ?? null,
        createdByUserId: actorUserId,
        createdByNameSnapshot: await actorName(tx, actorUserId),
      },
    });
    await tx.registration.update({
      where: { id: registrationId },
      data: { totalAmount: nextTotal / 100 },
    });
    if (!priceOverride) {
      await appendAdjustmentLedgerEntry(tx, {
        eventId, registrationId, actorUserId, adjustmentId: adjustment.id, adjustmentKind: kind,
        previousTotalCents: registration.totalCents, finalTotalCents: nextTotal,
      });
    }
    if (input.kind === "SCHOLARSHIP" && input.fundAward) {
      // Draws on the event's fund inside this same SERIALIZABLE transaction: a refused draw rolls the line back too.
      await recordFundAward(tx, {
        eventId,
        registrationId,
        adjustmentId: adjustment.id,
        actorUserId,
        amountCents: -changeCents,
        award: input.fundAward,
      });
    }
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "REGISTRATION_ADJUSTMENT_ADDED",
      entityType: "RegistrationAdjustment",
      entityId: adjustment.id,
      summary: `Adjusted the amount owed on registration ${registration.confirmationCode}.`,
      metadata: {
        registrationId,
        kind,
        amountCents: changeCents,
        totalBeforeCents: registration.totalCents,
        totalAfterCents: nextTotal,
        promoCode: promo?.code ?? null,
        registrationAttendeeId: attendee?.id ?? null,
      },
    }, tx);
    if (priceOverride && attendee) {
      await appendPriceOverrideLedgerEntry(tx, {
        eventId, registrationId, actorUserId, adjustmentId: adjustment.id,
        attendeeIndex, ...priceOverride,
      });
      await writeAuditLog({
        eventId,
        actorUserId,
        action: "REGISTRATION_PRICE_OVERRIDDEN",
        entityType: "RegistrationAdjustment",
        entityId: adjustment.id,
        summary: `Set one person's price on registration ${registration.confirmationCode}.`,
        metadata: {
          registrationId,
          adjustmentId: adjustment.id,
          registrationAttendeeId: attendee.id,
          personPriceBeforeCents: priceOverride.previousPriceCents,
          personPriceAfterCents: priceOverride.newPriceCents,
          totalBeforeCents: registration.totalCents,
          totalAfterCents: nextTotal,
        },
      }, tx);
    }
    // A session fee credit that stopped at $0 is posted once the total allows it (#2428).
    await reconcileSessionFees(tx, { eventId, registrationId, actorUserId });
  });
  return getRegistrationById(eventId, registrationId);
}

/**
 * Posts one meal charge or credit from the meal ledger (#210) to a registration as a MEAL adjustment line, inside the
 * caller's transaction, with the same rules as any adjustment: submitted or confirmed registrations only, never below
 * $0, never below what has been paid. Returns the adjustment id for the ledger entry to keep.
 */
export async function postMealAdjustment(
  tx: Client,
  input: {
    eventId: string; registrationId: string; actorUserId: string | null; amountCents: number; reason: string; attendeeId: string | null;
    /**
     * Skips only the "not below what was paid" comparison, for a caller that checked the combined change itself: the
     * amendment that removes an attendee, and a meal swap that does not lower the total. Every other check still applies.
     */
    skipBelowPaidCheck?: boolean;
  },
) {
  const registration = await loadRegistration(tx, input.eventId, input.registrationId);
  const nextTotal = checkNewTotal(registration.totalCents, input.amountCents, input.skipBelowPaidCheck ? 0 : registration.paidCents);
  const adjustment = await tx.registrationAdjustment.create({
    data: {
      eventId: input.eventId,
      registrationId: input.registrationId,
      kind: "MEAL",
      amountCents: input.amountCents,
      reason: input.reason,
      registrationAttendeeId: input.attendeeId,
      createdByUserId: input.actorUserId,
      createdByNameSnapshot: input.actorUserId ? await actorName(tx, input.actorUserId) : "Meal ledger",
    },
  });
  await tx.registration.update({ where: { id: input.registrationId }, data: { totalAmount: nextTotal / 100 } });
  await appendAdjustmentLedgerEntry(tx, {
    eventId: input.eventId, registrationId: input.registrationId, actorUserId: input.actorUserId, adjustmentId: adjustment.id,
    adjustmentKind: "MEAL", previousTotalCents: registration.totalCents, finalTotalCents: nextTotal,
  });
  await writeAuditLog({
    eventId: input.eventId,
    actorUserId: input.actorUserId ?? undefined,
    action: "REGISTRATION_MEAL_ADJUSTMENT_POSTED",
    entityType: "RegistrationAdjustment",
    entityId: adjustment.id,
    summary: `Posted a meal ${input.amountCents < 0 ? "credit" : "charge"} to registration ${registration.confirmationCode}.`,
    metadata: { registrationId: input.registrationId, amountCents: input.amountCents, totalBeforeCents: registration.totalCents, totalAfterCents: nextTotal },
  }, tx);
  return adjustment.id;
}

/**
 * Posts one session fee charge or credit (#2428) to a registration as a SESSION_FEE adjustment line, inside the
 * caller's transaction; the two callers are in `modules/event-sessions/fees.ts`. Submitted or confirmed registrations only and never
 * below $0 (a credit stops there). Unlike a meal, it may take the total below what was paid: leaving a session is never
 * refused, nothing is refunded by itself, and the difference stays as credit. Returns the cents posted.
 * A cancelled registration takes a line only for a refund (`fees.ts`).
 */
export async function postSessionFeeAdjustment(
  tx: Client,
  input: {
    eventId: string; registrationId: string; actorUserId: string | null; amountCents: number; attendeeId: string | null; reason?: string;
    /** Who the line and the ledger name when no staff member did it. */
    systemActorName?: string;
    /** Only the refund lines of a cancelled registration. */
    allowCancelled?: boolean;
  },
) {
  const registration = await loadRegistration(tx, input.eventId, input.registrationId, { allowCancelled: input.allowCancelled });
  const systemActorName = input.systemActorName ?? "Session sign-up";
  const amountCents = Math.max(input.amountCents, -registration.totalCents);
  if (amountCents === 0) return 0;
  const nextTotal = registration.totalCents + amountCents;
  const adjustment = await tx.registrationAdjustment.create({
    data: {
      eventId: input.eventId,
      registrationId: input.registrationId,
      kind: "SESSION_FEE",
      amountCents,
      reason: input.reason ?? (amountCents < 0 ? "Session fee taken off" : "Session fee"),
      registrationAttendeeId: input.attendeeId,
      createdByUserId: input.actorUserId,
      createdByNameSnapshot: input.actorUserId ? await actorName(tx, input.actorUserId) : systemActorName,
    },
  });
  await tx.registration.update({ where: { id: input.registrationId }, data: { totalAmount: nextTotal / 100 } });
  await appendAdjustmentLedgerEntry(tx, {
    eventId: input.eventId, registrationId: input.registrationId, actorUserId: input.actorUserId, adjustmentId: adjustment.id,
    adjustmentKind: "SESSION_FEE", previousTotalCents: registration.totalCents, finalTotalCents: nextTotal, systemActorName,
  });
  await writeAuditLog({
    eventId: input.eventId,
    actorUserId: input.actorUserId ?? undefined,
    action: "REGISTRATION_SESSION_FEE_POSTED",
    entityType: "RegistrationAdjustment",
    entityId: adjustment.id,
    summary: `Posted a session fee ${amountCents < 0 ? "credit" : "charge"} to registration ${registration.confirmationCode}.`,
    metadata: { registrationId: input.registrationId, amountCents, totalBeforeCents: registration.totalCents, totalAfterCents: nextTotal },
  }, tx);
  return amountCents;
}

/**
 * Posts one issued-asset charge (positive) or its waiver (negative, `reversesAdjustmentId` naming the charge's line) to a
 * registration as an ASSET adjustment line (#214), inside the caller's transaction, with the same rules as any
 * adjustment: submitted or confirmed registrations only, never below $0, never below what has been paid (a charge that
 * was already paid cannot be waived here: record the refund first, which is a human decision). The line carries no
 * attendee, so it never moves with a person. Returns the adjustment id for the asset ledger entry to keep.
 */
export async function postAssetAdjustment(
  tx: Client,
  input: { eventId: string; registrationId: string; actorUserId: string; amountCents: number; reason: string; reversesAdjustmentId?: string },
) {
  const registration = await loadRegistration(tx, input.eventId, input.registrationId);
  const nextTotal = checkNewTotal(registration.totalCents, input.amountCents, registration.paidCents);
  const adjustment = await tx.registrationAdjustment.create({
    data: {
      eventId: input.eventId,
      registrationId: input.registrationId,
      kind: "ASSET",
      amountCents: input.amountCents,
      reason: input.reason,
      reversesAdjustmentId: input.reversesAdjustmentId ?? null,
      createdByUserId: input.actorUserId,
      createdByNameSnapshot: await actorName(tx, input.actorUserId),
    },
  });
  await tx.registration.update({ where: { id: input.registrationId }, data: { totalAmount: nextTotal / 100 } });
  await appendAdjustmentLedgerEntry(tx, {
    eventId: input.eventId, registrationId: input.registrationId, actorUserId: input.actorUserId, adjustmentId: adjustment.id,
    adjustmentKind: "ASSET", previousTotalCents: registration.totalCents, finalTotalCents: nextTotal,
  });
  await writeAuditLog({
    eventId: input.eventId,
    actorUserId: input.actorUserId,
    action: input.amountCents < 0 ? "REGISTRATION_ASSET_ADJUSTMENT_WAIVED" : "REGISTRATION_ASSET_ADJUSTMENT_POSTED",
    entityType: "RegistrationAdjustment",
    entityId: adjustment.id,
    summary: `${input.amountCents < 0 ? "Waived" : "Posted"} an issued-item charge ${input.amountCents < 0 ? "on" : "to"} registration ${registration.confirmationCode}.`,
    metadata: { registrationId: input.registrationId, amountCents: input.amountCents, totalBeforeCents: registration.totalCents, totalAfterCents: nextTotal },
  }, tx);
  return adjustment.id;
}

/** Cancels an adjustment with an opposite line; the original stays on record. */
export async function reverseRegistrationAdjustment(
  eventId: string,
  registrationId: string,
  adjustmentId: string,
  actorUserId: string,
  reason: string,
) {
  await withRetry(async (tx) => {
    const registration = await loadRegistration(tx, eventId, registrationId, { allowCancelled: true });
    const original = await tx.registrationAdjustment.findFirst({
      where: { id: adjustmentId, registrationId, eventId },
      select: { scholarshipAward: { select: { id: true } }, id: true, kind: true, amountCents: true, promoCodeId: true, promoCodeSnapshot: true, registrationAttendeeId: true, reversesAdjustmentId: true, reversedBy: { select: { id: true } } },
    });
    if (!original || original.reversesAdjustmentId) {
      throw new AdjustmentError("ADJUSTMENT_NOT_FOUND", "That adjustment could not be found.");
    }
    if (registration.status === "CANCELLED" && !(original.kind === "SCHOLARSHIP" && original.scholarshipAward)) {
      // On a cancelled registration only a fund-linked scholarship may be reversed, so staff can release its money by hand.
      throw notAdjustable();
    }
    if (original.kind === "MEAL") {
      throw new AdjustmentError("MEAL_ADJUSTMENT_NOT_REVERSIBLE", "A meal charge is changed by changing the meal order, not by reversing the line.");
    }
    if (original.kind === "ASSET") {
      throw new AdjustmentError("ASSET_ADJUSTMENT_NOT_REVERSIBLE", "A key or item charge is waived from the issued-asset closeout, which records who approved it and why.");
    }
    if (original.kind === "SESSION_FEE") {
      throw new AdjustmentError("SESSION_FEE_ADJUSTMENT_NOT_REVERSIBLE", "A session fee is changed by changing the session sign-up, not by reversing the line.");
    }
    if (original.reversedBy) {
      throw new AdjustmentError("ADJUSTMENT_ALREADY_REVERSED", "That adjustment was already reversed.");
    }
    const changeCents = -original.amountCents;
    const nextTotal = checkNewTotal(registration.totalCents, changeCents, registration.paidCents);
    // The person's share before the reversal, for the ledger entry a price override's reversal writes (#1509).
    const overrideAttendeeIndex = original.kind === "PRICE_OVERRIDE" && original.registrationAttendeeId
      ? registration.attendees.findIndex((candidate) => candidate.id === original.registrationAttendeeId)
      : -1;
    const shareBeforeReversal = overrideAttendeeIndex >= 0
      ? await attendeeShareCents(tx, registration, { id: original.registrationAttendeeId! }, overrideAttendeeIndex)
      : null;
    const reversal = await tx.registrationAdjustment.create({
      data: {
        eventId,
        registrationId,
        kind: original.kind,
        amountCents: changeCents,
        reason,
        promoCodeId: original.promoCodeId,
        promoCodeSnapshot: original.promoCodeSnapshot,
        registrationAttendeeId: original.registrationAttendeeId,
        reversesAdjustmentId: original.id,
        createdByUserId: actorUserId,
        createdByNameSnapshot: await actorName(tx, actorUserId),
      },
    });
    if (original.kind === "PROMO_CODE" && original.promoCodeId) {
      // Give the use back to the code.
      await tx.promoCode.updateMany({
        where: { id: original.promoCodeId, redeemedCount: { gt: 0 } },
        data: { redeemedCount: { decrement: 1 } },
      });
    }
    await tx.registration.update({
      where: { id: registrationId },
      data: { totalAmount: nextTotal / 100 },
    });
    if (original.kind === "PRICE_OVERRIDE") {
      // Without a per-person price on file (an override can only be written with one) the share is the line alone.
      const previousPriceCents = shareBeforeReversal ?? original.amountCents;
      await appendPriceOverrideLedgerEntry(tx, {
        eventId, registrationId, actorUserId, adjustmentId: reversal.id,
        attendeeIndex: overrideAttendeeIndex, previousPriceCents, newPriceCents: previousPriceCents + changeCents,
      });
    } else {
      await appendAdjustmentLedgerEntry(tx, {
        eventId, registrationId, actorUserId, adjustmentId: reversal.id, adjustmentKind: original.kind,
        previousTotalCents: registration.totalCents, finalTotalCents: nextTotal,
      });
    }
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "REGISTRATION_ADJUSTMENT_REVERSED",
      entityType: "RegistrationAdjustment",
      entityId: reversal.id,
      summary: `Reversed an adjustment on registration ${registration.confirmationCode}.`,
      metadata: {
        registrationId,
        reversesAdjustmentId: original.id,
        kind: original.kind,
        amountCents: changeCents,
        totalBeforeCents: registration.totalCents,
        totalAfterCents: nextTotal,
      },
    }, tx);
    await reconcileSessionFees(tx, { eventId, registrationId, actorUserId });
  });
  return getRegistrationById(eventId, registrationId);
}
