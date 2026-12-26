import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { calendarDateIn } from "@/modules/calendar/domain";
import { clubAutopayEnabled } from "@/modules/club-payments/autopay-domain";
import { autopayAvailability, loadPlanAutopays, type PlanAutopayView } from "@/modules/club-payments/autopay-repository";
import { planTotals } from "@/modules/club-payments/plan-domain";
import { getPrisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { formatPersonName } from "@/lib/person-name";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import {
  CLUB_CHARGE_LINK_TEMPLATE_KEY,
  clubChargeLinkEmail,
} from "@/modules/club-payments/charge-email";
import {
  clubChargePayPath,
  quoteClubCharge,
  type ClubChargeQuote,
  chargeRefundState,
  type ClubChargeRefundState,
  type ClubChargeStatusKey,
  type CreateClubChargeInput,
} from "@/modules/club-payments/charge-domain";
import { CARD_PAYMENTS_FEATURE_KEY, cardStateFor, type ClubPaymentCardState, type ClubPaymentProviderKey } from "@/modules/club-payments/domain";
import { getLiveConnection, type ClubPaymentActor } from "@/modules/club-payments/repository";
import { auditFields, ClubChargeError, whoColumns } from "@/modules/club-payments/charge-errors";

export { auditFields, ClubChargeError, whoColumns };
export type { ClubChargeErrorCode } from "@/modules/club-payments/charge-errors";
import { reconcileStaleClubAttempts } from "@/modules/club-payments/charge-reconcile";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { loadBranding } from "@/modules/system-admin/branding";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * A club's charges (#2094), the director side: create one, see its status, cancel it while it is open, and get its private
 * pay link. Every function is for one club and refuses another club's charge as "not found". The pay link is a random secret
 * of which only a SHA-256 is kept, so it is shown once (when made, or when replaced) and never read back; a new link replaces
 * the old one. Every write is audited with ids and the amount only, never the description, a name or an address.
 *
 * Card payment itself (the public page, the pay route and the signed webhook) is in `charge-checkout` and `charge-webhook`.
 */

export function payUrlFor(token: string): string {
  return new URL(clubChargePayPath(token), getServerEnv().APP_BASE_URL).toString();
}

export type ClubChargeRow = {
  id: string;
  description: string;
  amountCents: number;
  payerPaysCardFee: boolean;
  status: ClubChargeStatusKey;
  memberName: string | null;
  createdAt: string;
  paidAt: string | null;
  /** Refunds made in the club's own payment dashboard (#2095): none, in part, or in full, with the total and the last date. */
  refundState: ClubChargeRefundState;
  refundedCents: number;
  refundedAt: string | null;
  /** A payment is being confirmed right now, so the charge cannot be cancelled yet. */
  paymentInProgress: boolean;
  quote: ClubChargeQuote;
};

/** Where one plan email stands: still waiting to go, sent, or not deliverable. */
export type PlanEmailStatus = { state: "QUEUED" | "SENT" | "UNDELIVERED" | "NOT_RECORDED"; at: string };

export type ClubPaymentPlanPart = ClubChargeRow & { sequence: number; dueDate: string; dueEmail: PlanEmailStatus | null; reminderEmail: PlanEmailStatus | null };

export type ClubPaymentPlanRow = {
  id: string;
  description: string;
  totalCents: number;
  payerPaysCardFee: boolean;
  payerEmail: string | null;
  partCount: number;
  memberName: string | null;
  createdAt: string;
  cancelledAt: string | null;
  /** Automatic charging (#2366): whether the director offered it, and the payer's permission if one reached a saved card. */
  autopayOffered?: boolean;
  autopay?: PlanAutopayView | null;
  /** The price paid (less refunds), what was refunded, and the price still waiting; cancelled parts are in none. */
  paidCents: number;
  refundedCents: number;
  leftCents: number;
  parts: ClubPaymentPlanPart[];
};

export type ClubChargesPage = {
  state: ClubPaymentCardState;
  /** The company the live connection is with, so the page names it rather than assuming one. */
  provider: ClubPaymentProviderKey | null;
  /** Whether a new charge can be made now: an approved connection and the feature on. */
  canCreate: boolean;
  /** Single charges; the parts of a payment plan are under `plans`. */
  charges: ClubChargeRow[];
  /** Payment plans (#2289), newest first. */
  plans: ClubPaymentPlanRow[];
  /** Today's date in Central time, the earliest due date a new plan may use. */
  today: string;
  roster: { id: string; name: string }[];
  /** Whether a new plan may offer automatic charges (#2366), or needs Square connected again first. */
  autopay?: { available: boolean; needsReconnect: boolean };
};

/**
 * What the Charges section shows, or null for a viewer or club that may not see it (the club's card-payments page is gone
 * for them too). Never carries a token or a link.
 */
export async function loadClubChargesPage(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  now = new Date(),
): Promise<ClubChargesPage | null> {
  if (!capabilities.editProfile) return null;
  if (!(await isClubFeatureEnabled(organizationId, CARD_PAYMENTS_FEATURE_KEY))) return null;
  const prisma = getPrisma();
  await reconcileStaleClubAttempts({ organizationId }, { now });
  const connection = await getLiveConnection(organizationId);
  const [rows, planRows, members] = await Promise.all([
    prisma.clubCharge.findMany({
      where: { organizationId, planId: null },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: chargeRowSelect,
    }),
    prisma.clubPaymentPlan.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        id: true,
        description: true,
        totalCents: true,
        payerPaysCardFee: true,
        payerEmail: true,
        partCount: true,
        autopayOffered: true,
        cancelledAt: true,
        createdAt: true,
        rosterMember: { select: { person: { select: { firstName: true, lastName: true } } } },
        charges: {
          where: { organizationId },
          orderBy: { planSequence: "asc" },
          select: { ...chargeRowSelect, planSequence: true, dueDate: true, dueEmailSentAt: true, lateReminderSentAt: true, dueEmailMessageId: true, lateReminderMessageId: true },
        },
      },
    }),
    prisma.clubRosterMember.findMany({
      where: { organizationId, clubYear: clubYearFor(now), status: "ACTIVE", personId: { not: null } },
      select: { id: true, person: { select: { firstName: true, lastName: true } } },
    }),
  ]);
  const messageIds = planRows.flatMap((plan) => plan.charges.flatMap((part) => [part.dueEmailMessageId, part.lateReminderMessageId])).filter((id): id is string => Boolean(id));
  const messages = messageIds.length === 0 ? [] : await prisma.messageOutbox.findMany({ where: { id: { in: messageIds } }, select: { id: true, status: true, providerDeliveryStatus: true } });
  const messageById = new Map(messages.map((message) => [message.id, message]));
  const autopays = await loadPlanAutopays(organizationId, planRows.filter((plan) => plan.autopayOffered).map((plan) => plan.id));
  const emailStatus = (messageId: string | null, at: Date | null) => planEmailStatus(messageId, messageId ? messageById.get(messageId) ?? null : null, at);
  return {
    state: cardStateFor(connection?.status ?? null),
    provider: connection?.provider ?? null,
    canCreate: connection?.status === "APPROVED",
    charges: rows.map(toChargeRow),
    plans: planRows.map((plan) => {
      return {
        id: plan.id,
        description: plan.description,
        totalCents: plan.totalCents,
        payerPaysCardFee: plan.payerPaysCardFee,
        payerEmail: plan.payerEmail,
        partCount: plan.partCount,
        memberName: plan.rosterMember?.person ? formatPersonName(plan.rosterMember.person) : null,
        createdAt: plan.createdAt.toISOString(),
        cancelledAt: plan.cancelledAt ? plan.cancelledAt.toISOString() : null,
        ...planTotals(plan.charges),
        ...(plan.autopayOffered ? { autopayOffered: true, autopay: autopays.get(plan.id) ?? null } : {}),
        parts: plan.charges.map((part) => ({
          ...toChargeRow(part),
          sequence: part.planSequence ?? 0,
          dueDate: part.dueDate ?? "",
          dueEmail: emailStatus(part.dueEmailMessageId, part.dueEmailSentAt),
          reminderEmail: emailStatus(part.lateReminderMessageId, part.lateReminderSentAt),
        })),
      };
    }),
    today: calendarDateIn(now),
    ...(clubAutopayEnabled() ? { autopay: await autopayAvailability(organizationId) } : {}),
    roster: members
      .flatMap((member) => (member.person ? [{ id: member.id, name: formatPersonName(member.person) }] : []))
      .sort((left, right) => left.name.localeCompare(right.name, "en-US")),
  };
}

const UNDELIVERED_REPORTS = new Set(["BOUNCED", "FAILED", "COMPLAINED", "SUPPRESSED"]);

export function planEmailStatus(messageId: string | null, message: { status: string; providerDeliveryStatus: string | null } | null, at: Date | null): PlanEmailStatus | null {
  // Removed with old message history (#179), bounced and failed ones too: how it went is no longer known.
  if (messageId && !message && at) return { state: "NOT_RECORDED", at: at.toISOString() };
  // A cancelled message (paid, or replaced and to be sent again) says nothing about the address.
  if (!message || !at || message.status === "CANCELLED") return null;
  const undelivered = message.status === "FAILED" || message.status === "SUPPRESSED" || UNDELIVERED_REPORTS.has(message.providerDeliveryStatus ?? "");
  return { state: undelivered ? "UNDELIVERED" : message.status === "PENDING" || message.status === "PROCESSING" ? "QUEUED" : "SENT", at: at.toISOString() };
}

const chargeRowSelect = {
  id: true,
  description: true,
  amountCents: true,
  payerPaysCardFee: true,
  status: true,
  createdAt: true,
  paidAt: true,
  paidCents: true,
  refundedCents: true,
  lastRefundedAt: true,
  rosterMember: { select: { person: { select: { firstName: true, lastName: true } } } },
  cardAttempts: { where: { activeChargeKey: { not: null } }, select: { id: true }, take: 1 },
} satisfies Prisma.ClubChargeSelect;

function toChargeRow(row: Prisma.ClubChargeGetPayload<{ select: typeof chargeRowSelect }>): ClubChargeRow {
  return {
    id: row.id,
    description: row.description,
    amountCents: row.amountCents,
    payerPaysCardFee: row.payerPaysCardFee,
    status: row.status,
    memberName: row.rosterMember?.person ? formatPersonName(row.rosterMember.person) : null,
    createdAt: row.createdAt.toISOString(),
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    refundState: chargeRefundState(row),
    refundedCents: row.refundedCents,
    refundedAt: row.lastRefundedAt ? row.lastRefundedAt.toISOString() : null,
    paymentInProgress: row.cardAttempts.length > 0,
    quote: quoteClubCharge(row),
  };
}

/**
 * Makes a charge and its private pay link. Only while the club has an approved connection and the feature on, so a paused
 * or disconnected club cannot start new charges. The roster member, if any, must be on this club's roster.
 */
export async function createClubCharge(
  organizationId: string,
  input: CreateClubChargeInput,
  actor: ClubPaymentActor,
): Promise<{ id: string; payUrl: string }> {
  const prisma = getPrisma();
  const token = createOpaqueToken();
  const who = whoColumns(actor);
  const id = await prisma.$transaction(async (tx) => {
    await assertCanMakeCharges(tx, organizationId, input.rosterMemberId);
    const created = await tx.clubCharge.create({
      data: {
        organizationId,
        rosterMemberId: input.rosterMemberId ?? null,
        description: input.description,
        amountCents: input.amountCents,
        payerPaysCardFee: input.payerPaysCardFee,
        sourceKind: "MANUAL",
        payTokenHash: hashOpaqueToken(token),
        createdByAccountId: who.accountId,
        createdByUserId: who.userId,
        updatedByAccountId: who.accountId,
        updatedByUserId: who.userId,
      },
      select: { id: true },
    });
    const audit = auditFields(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_CHARGE_CREATED",
      entityType: "ClubCharge",
      entityId: created.id,
      summary: "Made a club charge that can be paid by card.",
      metadata: { organizationId, chargeId: created.id, amountCents: input.amountCents, payerPaysCardFee: input.payerPaysCardFee, ...audit.metadata },
    }, tx);
    return created.id;
  });
  return { id, payUrl: payUrlFor(token) };
}

type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];

/**
 * The checks before a club may make anything to be paid by card (a charge, or a payment plan): an active club with the
 * feature on and an approved connection, and the roster member, if one is named, on this club's roster.
 */
export async function assertCanMakeCharges(tx: Tx, organizationId: string, rosterMemberId: string | undefined): Promise<void> {
  const club = await tx.organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubChargeError("NOT_FOUND", "That page could not be found.");
  const feature = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CARD_PAYMENTS_FEATURE_KEY } },
    select: { id: true },
  });
  if (!feature) throw new ClubChargeError("NOT_FOUND", "That page could not be found.");
  const connection = await tx.clubPaymentConnection.findFirst({ where: { organizationId, status: "APPROVED" }, select: { id: true } });
  if (!connection) throw new ClubChargeError("CARD_NOT_AVAILABLE", "Your club can't take card payments right now. The conference has to approve your connection first.");
  if (rosterMemberId) {
    const member = await tx.clubRosterMember.findFirst({ where: { id: rosterMemberId, organizationId, status: "ACTIVE" }, select: { id: true } });
    if (!member) throw new ClubChargeError("MEMBER_NOT_FOUND", "That person isn't on your club's roster.");
  }
}

/** Locks one of this club's charges for the rest of the transaction. Another club's charge is "not found". */
async function lockOwnCharge(tx: Tx, organizationId: string, chargeId: string) {
  await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${chargeId} AND "organizationId" = ${organizationId} FOR UPDATE`;
  const charge = await tx.clubCharge.findFirst({ where: { id: chargeId, organizationId }, select: { id: true, status: true, description: true, amountCents: true, payerPaysCardFee: true } });
  if (!charge) throw new ClubChargeError("NOT_FOUND", "That charge could not be found.");
  return charge;
}

/** A new link or a link email would swap the link under a payer who is paying right now, so both wait. */
async function refuseWhilePaying(tx: Tx, chargeId: string) {
  const active = await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId, activeChargeKey: { not: null } }, select: { id: true } });
  if (active) throw new ClubChargeError("PAYMENT_IN_PROGRESS", "A card payment for this charge is being confirmed. Try again in a few minutes.");
}

/** Cancels an open charge, which also ends its pay link. Refused while a payment is being confirmed. */
export async function cancelClubCharge(organizationId: string, chargeId: string, actor: ClubPaymentActor, now = new Date()): Promise<void> {
  const who = whoColumns(actor);
  await getPrisma().$transaction(async (tx) => {
    const charge = await lockOwnCharge(tx, organizationId, chargeId);
    if (charge.status !== "OPEN") throw new ClubChargeError("WRONG_STATE", "Only a charge that is waiting for payment can be cancelled.");
    const active = await tx.clubCardPaymentAttempt.findFirst({ where: { chargeId, activeChargeKey: { not: null } }, select: { id: true } });
    if (active) throw new ClubChargeError("WRONG_STATE", "A card payment for this charge is being confirmed. Try again in a few minutes.");
    await tx.clubCharge.update({
      where: { id: chargeId },
      data: { status: "CANCELLED", cancelledAt: now, payTokenHash: null, updatedByAccountId: who.accountId, updatedByUserId: who.userId },
      select: { id: true },
    });
    const audit = auditFields(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_CHARGE_CANCELLED",
      entityType: "ClubCharge",
      entityId: chargeId,
      summary: "Cancelled a club charge.",
      metadata: { organizationId, chargeId, amountCents: charge.amountCents, ...audit.metadata },
    }, tx);
  });
}

/** Replaces an open charge's pay link with a new one, and shows it once. The earlier link stops working. */
export async function replaceClubChargeLink(organizationId: string, chargeId: string, actor: ClubPaymentActor): Promise<{ payUrl: string }> {
  const token = createOpaqueToken();
  const who = whoColumns(actor);
  await getPrisma().$transaction(async (tx) => {
    const charge = await lockOwnCharge(tx, organizationId, chargeId);
    if (charge.status !== "OPEN") throw new ClubChargeError("WRONG_STATE", "Only a charge that is waiting for payment has a pay link.");
    await refuseWhilePaying(tx, chargeId);
    await tx.clubCharge.update({ where: { id: chargeId }, data: { payTokenHash: hashOpaqueToken(token), updatedByAccountId: who.accountId, updatedByUserId: who.userId }, select: { id: true } });
    const audit = auditFields(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_CHARGE_LINK_REPLACED",
      entityType: "ClubCharge",
      entityId: chargeId,
      summary: "Made a new pay link for a club charge.",
      metadata: { organizationId, chargeId, ...audit.metadata },
    }, tx);
  });
  return { payUrl: payUrlFor(token) };
}

/**
 * Emails the pay link, in the club's name, to the one address the director typed. This makes a new link (the earlier one
 * stops working) and queues one message in the same transaction; the caller delivers it after the response. The address is
 * in the outbox row only, never in the audit entry.
 */
export async function emailClubChargeLink(
  organizationId: string,
  chargeId: string,
  recipientEmail: string,
  actor: ClubPaymentActor,
): Promise<{ messageId: string }> {
  if (!isAccountEmailConfigured()) {
    throw new ClubChargeError("EMAIL_NOT_CONFIGURED", "Email isn't set up on this server, so the link can't be sent yet. Copy the link instead, or ask the conference office.");
  }
  const branding = await loadBranding();
  const sender = getAccountEmailSender(branding);
  const token = createOpaqueToken();
  const who = whoColumns(actor);
  const to = recipientEmail.trim().toLowerCase();
  return getPrisma().$transaction(async (tx) => {
    const charge = await lockOwnCharge(tx, organizationId, chargeId);
    if (charge.status !== "OPEN") throw new ClubChargeError("WRONG_STATE", "Only a charge that is waiting for payment has a pay link.");
    await refuseWhilePaying(tx, chargeId);
    const club = await tx.organization.findUnique({ where: { id: organizationId }, select: { name: true } });
    if (!club) throw new ClubChargeError("NOT_FOUND", "That charge could not be found.");
    await tx.clubCharge.update({ where: { id: chargeId }, data: { payTokenHash: hashOpaqueToken(token), updatedByAccountId: who.accountId, updatedByUserId: who.userId }, select: { id: true } });
    const content = clubChargeLinkEmail({ clubName: club.name, description: charge.description, amountCents: charge.amountCents, payUrl: payUrlFor(token), productName: branding.productName });
    const message = await tx.messageOutbox.create({
      data: {
        eventId: null,
        templateKey: CLUB_CHARGE_LINK_TEMPLATE_KEY,
        recipientKind: "ACCOUNT",
        recipientEmail: to,
        recipientName: null,
        senderNameSnapshot: club.name.slice(0, 120),
        senderEmailSnapshot: sender.address,
        replyToEmailSnapshot: sender.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        metadata: { trigger: CLUB_CHARGE_LINK_TEMPLATE_KEY, accountEmail: true, realDelivery: true, organizationId, clubChargeId: chargeId },
        idempotencyKey: `club-charge-link:${chargeId}:${randomUUID()}`,
        correlationId: randomUUID(),
        status: "PENDING",
      },
      select: { id: true },
    });
    const audit = auditFields(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_CHARGE_LINK_EMAILED",
      entityType: "ClubCharge",
      entityId: chargeId,
      summary: "Emailed the pay link for a club charge.",
      metadata: { organizationId, chargeId, messageId: message.id, ...audit.metadata },
    }, tx);
    return { messageId: message.id };
  });
}
