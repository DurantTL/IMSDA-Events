import "server-only";

import { randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { loadBranding } from "@/modules/system-admin/branding";
import { assertEventOpenForMoney } from "@/modules/events/money-lock";
import { runSerializableTransaction } from "@/modules/payments/serializable";
import { getSquarePayment } from "@/modules/payments/square-http";
import { lockSquarePayment } from "@/modules/payments/square-payment-lock";
import { findAttemptForSquarePayment } from "@/modules/payments/square-attempt-match";
import { finishStaffSettlement, settleAttemptFromStaffMatch } from "@/modules/payments/square-repository";
import {
  getSquareConfiguration,
  type SquareRuntimeConfiguration,
} from "@/modules/payments/square-config";
import {
  collectSquareReconciliationReport,
  isActionable,
  type SquareReconciliationFinding,
} from "@/modules/payments/square-reconciliation";
import {
  moneyToCents,
  registrationBalanceCents,
} from "@/modules/payments/square-domain";

export class SquareMatchOperationError extends Error {
  constructor(
    public readonly code:
      | "SQUARE_NOT_CONFIGURED"
      | "SQUARE_UNREACHABLE"
      | "PROVIDER_PAYMENT_NOT_FOUND"
      | "PROVIDER_PAYMENT_NOT_COMPLETED"
      | "PROVIDER_PAYMENT_WRONG_LOCATION"
      | "PAYMENT_ALREADY_RECORDED"
      | "PAYMENT_LIKELY_DUPLICATE"
      | "PAYMENT_CONFLICT"
      | "PAYMENT_BELONGS_TO_CARD_PAYMENT"
      | "PAYMENT_HELD_FOR_REVIEW"
      | "REGISTRATION_NOT_FOUND"
      | "REGISTRATION_NOT_PAYABLE",
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "SquareMatchOperationError";
  }
}

const defaultWindowDays = 90;

/**
 * Completed Square payments this database never recorded, for the staff screen
 * that attaches them by hand. Read-only.
 *
 * Scoped to one event: a payment is listed only when it resolves to a
 * registration of that event. Payments that name no registration (no
 * confirmation code, no match, or more than one match) cannot be tied to any
 * event, so they are listed only when `includeUnattributed` is set, which
 * callers do for system administrators.
 */
export async function listUnmatchedSquarePayments(
  options: {
    eventId: string;
    includeUnattributed?: boolean;
    days?: number;
    configuration?: SquareRuntimeConfiguration;
  },
): Promise<{
  findings: SquareReconciliationFinding[];
  examined: number;
  unreachableSquare: boolean;
  environment: string;
}> {
  const configuration = options.configuration ?? getSquareConfiguration();
  if (!configuration.paymentConfigured) {
    throw new SquareMatchOperationError(
      "SQUARE_NOT_CONFIGURED",
      "Square is not configured for this site.",
    );
  }
  const days = Math.min(Math.max(options.days ?? defaultWindowDays, 1), 365);
  const beginTime = new Date(
    Date.now() - days * 24 * 60 * 60 * 1000,
  ).toISOString();
  const report = await collectSquareReconciliationReport(
    getPrisma(),
    configuration,
    { beginTime },
  );
  const actionable = report.findings.filter(isActionable);
  const registrationIds = [
    ...new Set(
      actionable.flatMap((finding) =>
        finding.registrationId ? [finding.registrationId] : [],
      ),
    ),
  ];
  const owned = new Set(
    registrationIds.length === 0
      ? []
      : (
          await getPrisma().registration.findMany({
            where: { id: { in: registrationIds }, eventId: options.eventId },
            select: { id: true },
          })
        ).map((row) => row.id),
  );
  const findings = actionable.filter((finding) =>
    finding.registrationId
      ? owned.has(finding.registrationId)
      : options.includeUnattributed === true,
  );
  return {
    findings,
    examined: report.examined,
    unreachableSquare: report.unreachableSquare,
    environment: report.environment,
  };
}

/**
 * Attach a Square payment to a registration, on a staff member's decision.
 *
 * The browser names the provider payment and the registration; it never says
 * what the payment was worth. The amount, status, and location are re-read
 * from Square here, so a tampered request cannot invent a payment or inflate
 * one. The recorded amount is exactly what Square took — where that exceeds
 * the outstanding balance (the card fee the payer was charged on top), the
 * registration is left showing the overpayment rather than having its total
 * quietly rewritten, because the reason for the gap is a judgement only the
 * finance team can make.
 *
 * No receipt is sent. These payments are often weeks old, and a surprise
 * receipt for money already paid causes more confusion than it settles.
 */
export async function attachSquarePaymentToRegistration(
  eventId: string,
  registrationId: string,
  actorUserId: string,
  input: {
    providerPaymentId: string;
    note?: string;
    /**
     * Set only when a human has looked at the existing payment and confirmed
     * this is a genuine second payment, not the same money under another
     * reference.
     */
    acknowledgeDuplicate?: boolean;
  },
  options: {
    configuration?: SquareRuntimeConfiguration;
    /** Set by a check-in station: the audit entry then names the station. */
    auditContext?: { station: { id: string; label: string } };
  } = {},
) {
  const configuration = options.configuration ?? getSquareConfiguration();
  if (!configuration.paymentConfigured) {
    throw new SquareMatchOperationError(
      "SQUARE_NOT_CONFIGURED",
      "Square is not configured for this site.",
    );
  }
  const prisma = getPrisma();

  let provider;
  try {
    provider = await getSquarePayment(configuration, input.providerPaymentId);
  } catch {
    throw new SquareMatchOperationError(
      "SQUARE_UNREACHABLE",
      "Square could not confirm this payment. Try again shortly.",
    );
  }
  if (!provider) {
    throw new SquareMatchOperationError(
      "PROVIDER_PAYMENT_NOT_FOUND",
      "Square has no payment with that reference.",
    );
  }
  if (provider.status !== "COMPLETED") {
    throw new SquareMatchOperationError(
      "PROVIDER_PAYMENT_NOT_COMPLETED",
      `Square reports this payment as ${provider.status.toLowerCase()}, so it cannot be recorded as received.`,
    );
  }
  if (provider.locationId && provider.locationId !== configuration.locationId) {
    throw new SquareMatchOperationError(
      "PROVIDER_PAYMENT_WRONG_LOCATION",
      "That payment was taken at a Square location this site does not serve.",
    );
  }

  const merchandise = await prisma.merchandiseCardPayment.findFirst({
    where: { OR: [{ providerPaymentId: provider.id }, ...(provider.referenceId ? [{ id: provider.referenceId }] : [])] },
    select: { id: true },
  });
  if (merchandise) {
    throw new SquareMatchOperationError(
      "PAYMENT_ALREADY_RECORDED",
      "That Square payment is for a merchandise order, so it cannot be attached to a registration. Check the merchandise order and the payment in Square.",
    );
  }

  const registration = await prisma.registration.findFirst({
    where: { id: registrationId, eventId },
    select: {
      id: true,
      confirmationCode: true,
      status: true,
      totalAmount: true,
      payments: {
        where: { status: "SUCCEEDED" },
        select: {
          id: true,
          amount: true,
          externalReference: true,
          refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } },
        },
      },
    },
  });
  if (!registration) {
    throw new SquareMatchOperationError(
      "REGISTRATION_NOT_FOUND",
      "That registration is not part of this event.",
    );
  }
  if (
    registration.status !== "SUBMITTED"
    && registration.status !== "CONFIRMED"
  ) {
    throw new SquareMatchOperationError(
      "REGISTRATION_NOT_PAYABLE",
      "Payments can only be attached to submitted or confirmed registrations.",
    );
  }
  const balanceCents = registrationBalanceCents(registration);

  // The reference this app records is not the only one in circulation. The
  // WR26 import copied a "Square Payment ID" column straight out of the source
  // spreadsheet (`wr26-bundle.ts`), unverified, and where that column held an
  // id from another namespace the same real payment is already on the
  // registration under a reference Square would not recognise. Deduplicating
  // on the provider id alone cannot see it, so the money would be counted
  // twice — which is exactly what happened before this guard existed.
  //
  // Nor can the amount settle it: that same import records a successful
  // payment at the registration's Final Amount, while the external checkout
  // charged the fee on top, so the two differ by the fee on the very rows most
  // at risk. Any money already received is therefore the signal, and the
  // existing payments go back to the caller so a person can see what is there
  // rather than being asked to trust a verdict.
  //
  // This screen exists for payments nothing recorded, so a registration that
  // already shows money is worth a second look by definition. A group paying
  // in genuine instalments is the false positive, and it costs one confirming
  // press.
  if (registration.payments.length > 0 && !input.acknowledgeDuplicate) {
    const netPaidCents = registration.payments.reduce((total, existing) => {
      const refunded = existing.refunds.reduce(
        (sum, refund) => sum + moneyToCents(refund.amount),
        0,
      );
      return total + moneyToCents(existing.amount) - refunded;
    }, 0);
    throw new SquareMatchOperationError(
      "PAYMENT_LIKELY_DUPLICATE",
      `Registration ${registration.confirmationCode} already shows ${
        registration.payments.length
      } payment${registration.payments.length === 1 ? "" : "s"} received.`,
      {
        netPaidCents,
        attachingCents: provider.amountCents,
        resultingPaidCents: netPaidCents + provider.amountCents,
        totalCents: moneyToCents(registration.totalAmount),
        existingPayments: registration.payments.map((existing) => ({
          id: existing.id,
          amountCents: moneyToCents(existing.amount),
          externalReference: existing.externalReference,
        })),
      },
    );
  }

  // Serializable, like the webhook and checkout, so a writer whose snapshot is older than another's commit runs again.
  const outcome = await runSerializableTransaction(async (tx) => {
    await lockSquarePayment(tx, provider.id);
    // A Closed event takes no new payments; checked in this transaction, before anything is written.
    await assertEventOpenForMoney(tx, eventId, "staff");
    // Inside the transaction: two staff members working the same list must not
    // both record the same provider payment.
    // A card payment started on this site records its own money, so it is looked for under the same lock.
    const attempt = await findAttemptForSquarePayment(tx, configuration.environment, {
      id: provider.id,
      referenceId: provider.referenceId,
      orderId: provider.orderId,
    });
    const existing = await tx.payment.findFirst({
      // A reversed attachment does not stop the card payment it belongs to from being confirmed.
      where: { externalReference: provider.id, ...(attempt ? { status: { not: "VOIDED" as const } } : {}) },
      select: { id: true },
    });
    if (existing) {
      throw new SquareMatchOperationError(
        "PAYMENT_ALREADY_RECORDED",
        "That Square payment is already recorded against a registration.",
      );
    }
    if (attempt) {
      if (
        attempt.registrationId !== registration.id
        || attempt.amountCents !== provider.amountCents
        || attempt.currency !== provider.currency
        || attempt.duplicateReason !== null
        || attempt.status === "SUCCEEDED"
        || (attempt.providerPaymentId !== null && attempt.providerPaymentId !== provider.id)
      ) {
        throw new SquareMatchOperationError(
          "PAYMENT_BELONGS_TO_CARD_PAYMENT",
          `That Square payment belongs to a card payment started on this site for registration ${attempt.registration.confirmationCode}, so it cannot be attached here. Refresh the page to see its current state.`,
        );
      }
      const applied = await settleAttemptFromStaffMatch(tx, attempt.id, {
        id: provider.id,
        status: "COMPLETED",
        amountCents: provider.amountCents,
        currency: provider.currency,
        createdAt: provider.createdAt,
        updatedAt: provider.updatedAt ?? null,
        orderId: provider.orderId,
      });
      const held = Boolean(applied.heldForStaff || applied.attempt.duplicateReason);
      // Success is only reported for money that is now on the attempt; anything else writes nothing.
      if (!held && (applied.attempt.status !== "SUCCEEDED" || !applied.attempt.paymentId)) {
        throw new SquareMatchOperationError(
          "PAYMENT_BELONGS_TO_CARD_PAYMENT",
          `That card payment could not be recorded from here. Refresh the page to see its current state, or replay its webhook from Square.`,
        );
      }
      await tx.auditLog.create({
        data: {
          eventId,
          actorUserId,
          // Not the hand-attachment action: this row is the card payment's own and is not reversed by the repair script.
          action: held ? "SQUARE_CARD_PAYMENT_MATCH_HELD" : "SQUARE_CARD_PAYMENT_CONFIRMED_BY_STAFF",
          entityType: "PaymentAttempt",
          entityId: attempt.id,
          correlationId: randomUUID(),
          summary: held
            ? `Tried to confirm the card payment for registration ${registration.confirmationCode} from Square; it was held for a finance check and not counted.`
            : `Confirmed the card payment for registration ${registration.confirmationCode} from Square.`,
          metadata: {
            providerPaymentId: provider.id,
            amountCents: provider.amountCents,
            staffNote: input.note?.slice(0, 500) ?? null,
            ...(options.auditContext
              ? { channel: "CHECK_IN_STATION", station: { id: options.auditContext.station.id, label: options.auditContext.station.label } }
              : {}),
          },
        },
      });
      return { applied, paymentId: held ? null : applied.attempt.paymentId };
    }
    const created = await tx.payment.create({
      data: {
        eventId,
        registrationId: registration.id,
        amount: provider.amountCents / 100,
        status: "SUCCEEDED",
        method: "CARD_REFERENCE",
        externalReference: provider.id,
        receivedAt: provider.createdAt
          ? new Date(provider.createdAt)
          : new Date(),
      },
    });
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "SQUARE_PAYMENT_MANUALLY_MATCHED",
        entityType: "Payment",
        entityId: created.id,
        correlationId: randomUUID(),
        summary: `Attached a Square payment taken outside ${(await loadBranding(tx)).productName} to registration ${registration.confirmationCode}.`,
        metadata: {
          provider: "SQUARE",
          providerPaymentId: provider.id,
          providerReference: provider.referenceId,
          amountCents: provider.amountCents,
          currency: provider.currency,
          balanceBeforeCents: balanceCents,
          overpaidCents: Math.max(provider.amountCents - balanceCents, 0),
          staffNote: input.note?.slice(0, 500) ?? null,
          acknowledgedOverExistingPaymentIds: input.acknowledgeDuplicate
            ? registration.payments.map((existing) => existing.id)
            : [],
          ...(options.auditContext
            ? {
                channel: "CHECK_IN_STATION",
                station: { id: options.auditContext.station.id, label: options.auditContext.station.label },
              }
            : {}),
        },
      },
    });
    return { applied: null, paymentId: created.id };
  }, () => new SquareMatchOperationError(
    "PAYMENT_CONFLICT",
    "Another payment changed this registration at the same time. Refresh and try again.",
  ));

  if (outcome.applied) {
    await finishStaffSettlement(outcome.applied, configuration);
    if (outcome.applied.heldForStaff || outcome.applied.attempt.duplicateReason) {
      throw new SquareMatchOperationError(
        "PAYMENT_HELD_FOR_REVIEW",
        "That Square payment was not counted and needs a finance check. Refresh the page.",
      );
    }
  }

  return {
    paymentId: outcome.paymentId!,
    registrationId: registration.id,
    confirmationCode: registration.confirmationCode,
    amountCents: provider.amountCents,
    balanceBeforeCents: balanceCents,
    // A settled card payment added its card fee to the total, so the fee is not an overpayment.
    overpaidCents: Math.max(provider.amountCents - balanceCents - (outcome.applied?.attempt.surchargeCents ?? 0), 0),
  };
}
