/**
 * Read-only reconciliation between Square and this site: every payment
 * Square accepted for the configured location in a window, checked against
 * what this database recorded.
 *
 * It exists because the webhook is the only thing that ever marks a card
 * payment paid, and a webhook that never arrives — or that arrives and finds
 * nothing to attach to — is otherwise completely silent. A registration can be
 * settled in Square and read as unpaid here forever.
 *
 * Deliberately free of the `server-only` guard so an operator can run it from
 * a terminal against Production. It takes no money and writes nothing.
 */
import type { PrismaClient } from "@prisma/client";
import { merchandiseReviewWords, type MerchandiseReviewReason } from "@/modules/merchandise/card-payment-domain";
import { findAttemptForSquarePayment } from "@/modules/payments/square-attempt-match";
import {
  listSquarePayments,
  type Fetcher,
  type SquareListedPayment,
} from "@/modules/payments/square-http";
import type { SquareRuntimeConfiguration } from "@/modules/payments/square-config-domain";
import {
  registrationBalanceCents,
  squareConfirmationCodeCandidates,
} from "@/modules/payments/square-domain";

export type SquareReconciliationFindingCode =
  /** Square and this database agree. Nothing to do. */
  | "RECORDED"
  /**
   * Square took the money, this database never recorded it, and the
   * confirmation code and amount both resolve cleanly. Replaying the Square
   * webhook for this payment will now apply it.
   */
  | "APPLICABLE"
  /** Unrecorded, and the note and reference carry no confirmation code. */
  | "NO_CONFIRMATION_CODE"
  /** Unrecorded, and no payable registration carries the code it names. */
  | "NO_REGISTRATION"
  /** Unrecorded, and the code it names matches more than one registration. */
  | "AMBIGUOUS_REGISTRATION"
  /** Unrecorded, and the amount does not equal the outstanding balance. */
  | "AMOUNT_MISMATCH"
  /**
   * Unrecorded here, but the registration it names already shows no balance.
   * Never applied automatically: it is as likely to be a duplicate charge, or
   * a payment belonging to someone else, as a real second payment.
   */
  | "ALREADY_SETTLED"
  /**
   * Belongs to a card payment started on this site that has not recorded it. Attaching it to that registration
   * confirms the card payment.
   */
  | "ATTEMPT_UNSETTLED"
  | "ATTEMPT_AMOUNT_DIFFERS"
  | "ATTEMPT_SECOND_PAYMENT"
  /** A merchandise order payment not recorded here; replaying its webhook records it. */
  | "MERCHANDISE_APPLICABLE"
  /** A merchandise order payment whose amount is not the quote, which replaying cannot record. */
  | "MERCHANDISE_AMOUNT_MISMATCH"
  /** A second Square payment for one merchandise payment request. */
  | "MERCHANDISE_SECOND_PAYMENT"
  /** A merchandise payment recorded here but flagged for staff. */
  | "MERCHANDISE_NEEDS_REVIEW"
  /** Unrecorded, and taken at a Square location this app does not serve. */
  | "OTHER_LOCATION";

export type SquareReconciliationFinding = {
  code: SquareReconciliationFindingCode;
  providerPaymentId: string;
  amountCents: number;
  currency: string;
  createdAt: string | null;
  confirmationCode: string | null;
  balanceCents: number | null;
  detail: string;
  /**
   * What Square carries on the payment, for a human deciding which
   * registration it belongs to. The reconciliation script never prints these —
   * a note routinely names an attendee — but the staff-only matching screen
   * needs them, because for payments whose reference names no registration
   * they are the only evidence there is.
   */
  note: string | null;
  referenceId: string | null;
  /** The Square order behind the payment, whose line items may name the attendee. */
  orderId: string | null;
  /** Set when exactly one payable registration resolved, for a preselection. */
  registrationId: string | null;
};

export type SquareReconciliationReport = {
  environment: string;
  locationId: string;
  beginTime: string;
  endTime: string | null;
  /** Completed Square payments examined in the window. */
  examined: number;
  findings: SquareReconciliationFinding[];
  /**
   * Webhook deliveries this app received and declined to act on in the window.
   * A large count here means Square is reaching the endpoint but nothing is
   * attaching — a different failure from no findings at all, which means
   * Square is not reaching it.
   */
  ignoredWebhookEvents: Array<{
    eventType: string;
    objectId: string | null;
    reason: string | null;
    occurredAt: string;
  }>;
  unreachableSquare: boolean;
};

const actionableCodes = new Set<SquareReconciliationFindingCode>([
  "APPLICABLE",
  "ATTEMPT_UNSETTLED",
  "ATTEMPT_AMOUNT_DIFFERS",
  "ATTEMPT_SECOND_PAYMENT",
  "NO_CONFIRMATION_CODE",
  "NO_REGISTRATION",
  "AMBIGUOUS_REGISTRATION",
  "AMOUNT_MISMATCH",
  "ALREADY_SETTLED",
  "MERCHANDISE_APPLICABLE",
  "MERCHANDISE_AMOUNT_MISMATCH",
  "MERCHANDISE_SECOND_PAYMENT",
  "MERCHANDISE_NEEDS_REVIEW",
]);

export function isActionable(finding: SquareReconciliationFinding) {
  return actionableCodes.has(finding.code);
}

async function classify(
  prisma: PrismaClient,
  configuration: SquareRuntimeConfiguration,
  payment: SquareListedPayment,
): Promise<SquareReconciliationFinding> {
  const base = {
    providerPaymentId: payment.id,
    amountCents: payment.amountCents,
    currency: payment.currency,
    createdAt: payment.createdAt,
    confirmationCode: null as string | null,
    balanceCents: null as number | null,
    note: payment.note,
    referenceId: payment.referenceId,
    orderId: payment.orderId,
    registrationId: null as string | null,
  };

  const recordedSelect = { id: true, registration: { select: { confirmationCode: true } } } as const;
  const recorded = await prisma.payment.findFirst({
    where: { externalReference: payment.id, status: { not: "VOIDED" } },
    select: recordedSelect,
  });
  const onSite = { ...base, code: "RECORDED" as const, detail: "Recorded on this site." };
  if (recorded) {
    return { ...onSite, confirmationCode: recorded.registration.confirmationCode };
  }
  const attempt = await findAttemptForSquarePayment(prisma, configuration.environment, {
    id: payment.id,
    referenceId: payment.referenceId,
    orderId: payment.orderId,
  });
  if (attempt) {
    const confirmationCode = attempt.registration.confirmationCode;
    if (attempt.providerPaymentId === payment.id) {
      return { ...base, code: "RECORDED", confirmationCode, detail: `Tracked by a payment attempt in state ${attempt.status}.` };
    }
    const unsettled = { ...base, confirmationCode, registrationId: attempt.registrationId };
    if (attempt.providerPaymentId || attempt.status === "SUCCEEDED" || attempt.duplicateReason) {
      return { ...unsettled, code: "ATTEMPT_SECOND_PAYMENT", detail: "A second Square payment for one card payment started on this site. It cannot be attached. Replay its webhook from Square so it is recorded for a finance check." };
    }
    if (attempt.amountCents !== payment.amountCents || attempt.currency !== payment.currency) {
      return { ...unsettled, code: "ATTEMPT_AMOUNT_DIFFERS", detail: "Its amount differs from the card payment started on this site, so it cannot be attached. Replay its webhook from Square; if it stays listed, check the amount in Square." };
    }
    return { ...unsettled, code: "ATTEMPT_UNSETTLED", detail: "From a card payment started on this site that has not recorded it yet. Attach it to that registration." };
  }
  // A voided row on its own: a reversed attachment stays quiet.
  const voided = await prisma.payment.findFirst({ where: { externalReference: payment.id }, select: recordedSelect });
  if (voided) {
    return { ...onSite, confirmationCode: voided.registration.confirmationCode };
  }
  // Merchandise is its own ledger. Only a row this very payment completed counts as recorded.
  const merchandise = await prisma.merchandiseCardPayment.findFirst({
    where: { OR: [{ providerPaymentId: payment.id }, ...(payment.referenceId ? [{ id: payment.referenceId }] : [])] },
    select: { status: true, providerPaymentId: true, amountCents: true, needsReviewReason: true },
  });
  if (merchandise) {
    if (merchandise.providerPaymentId && merchandise.providerPaymentId !== payment.id) {
      return { ...base, code: "MERCHANDISE_SECOND_PAYMENT", detail: "A second Square payment for one merchandise order payment. Check the order and refund what is not owed in Square." };
    }
    if (merchandise.status === "SUCCEEDED") {
      // A second payment's flag is about that other payment, listed on its own.
      const reason = merchandise.needsReviewReason === "SECOND_PAYMENT" ? null : merchandise.needsReviewReason;
      return reason
        ? { ...base, code: "MERCHANDISE_NEEDS_REVIEW", detail: `Recorded as a merchandise card payment, but it needs review: ${merchandiseReviewWords[reason as MerchandiseReviewReason] ?? reason}. Check the order and refund what is not owed in Square.` }
        : { ...base, code: "RECORDED", detail: "Recorded as a merchandise order card payment." };
    }
    if (payment.amountCents !== merchandise.amountCents || payment.currency !== "USD") {
      return { ...base, code: "MERCHANDISE_AMOUNT_MISMATCH", detail: "A merchandise order payment whose amount differs from the quote, so it cannot be recorded by replaying the webhook. Check the order, and refund or collect the difference in Square." };
    }
    return {
      ...base,
      code: "MERCHANDISE_APPLICABLE",
      detail: `A merchandise order card payment still shown here as ${merchandise.status}. Replaying the Square webhook for it records it.`,
    };
  }
  if (payment.locationId && payment.locationId !== configuration.locationId) {
    return {
      ...base,
      code: "OTHER_LOCATION",
      detail: "Taken at a Square location this app does not serve.",
    };
  }

  const candidates = squareConfirmationCodeCandidates({
    note: payment.note,
    reference_id: payment.referenceId,
  });
  if (candidates.length === 0) {
    return {
      ...base,
      code: "NO_CONFIRMATION_CODE",
      detail: "Neither the note nor the reference names a confirmation code.",
    };
  }
  const registrations = await prisma.registration.findMany({
    where: {
      confirmationCode: { in: candidates },
      status: { in: ["SUBMITTED", "CONFIRMED"] },
    },
    select: {
      id: true,
      confirmationCode: true,
      totalAmount: true,
      payments: {
        where: { status: "SUCCEEDED" },
        select: {
          amount: true,
          refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } },
        },
      },
    },
    take: 2,
  });
  if (registrations.length === 0) {
    return {
      ...base,
      code: "NO_REGISTRATION",
      detail: `No payable registration is named ${candidates.join(" or ")}.`,
    };
  }
  if (registrations.length > 1) {
    return {
      ...base,
      code: "AMBIGUOUS_REGISTRATION",
      detail: "More than one registration carries the confirmation code it names.",
    };
  }
  const registration = registrations[0]!;
  const balanceCents = registrationBalanceCents(registration);
  if (payment.amountCents !== balanceCents) {
    return {
      ...base,
      code: balanceCents === 0 ? "ALREADY_SETTLED" : "AMOUNT_MISMATCH",
      confirmationCode: registration.confirmationCode,
      registrationId: registration.id,
      balanceCents,
      detail: balanceCents === 0
        ? "That registration already shows no outstanding balance, so this may be a duplicate or belong elsewhere."
        : "The amount does not equal the outstanding balance, so it needs a human decision.",
    };
  }
  return {
    ...base,
    code: "APPLICABLE",
    confirmationCode: registration.confirmationCode,
    registrationId: registration.id,
    balanceCents,
    detail: "Unrecorded here, and it settles the balance exactly. Replay the Square webhook to apply it.",
  };
}

export async function collectSquareReconciliationReport(
  prisma: PrismaClient,
  configuration: SquareRuntimeConfiguration,
  options: { beginTime: string; endTime?: string; maxPages?: number },
  fetcher: Fetcher = fetch,
): Promise<SquareReconciliationReport> {
  const findings: SquareReconciliationFinding[] = [];
  const maxPages = options.maxPages ?? 20;
  let cursor: string | null = null;
  let examined = 0;
  let unreachableSquare = false;

  for (let page = 0; page < maxPages; page += 1) {
    let batch: Awaited<ReturnType<typeof listSquarePayments>>;
    try {
      batch = await listSquarePayments(
        configuration,
        {
          beginTime: options.beginTime,
          endTime: options.endTime,
          cursor,
        },
        fetcher,
      );
    } catch {
      // A report that lists what the webhook already declined is still worth
      // printing when Square itself cannot be reached.
      unreachableSquare = true;
      break;
    }
    for (const payment of batch.payments) {
      if (payment.status !== "COMPLETED") continue;
      examined += 1;
      findings.push(await classify(prisma, configuration, payment));
    }
    cursor = batch.cursor;
    if (!cursor) break;
  }

  const ignored = await prisma.squareWebhookEvent.findMany({
    where: {
      status: "IGNORED",
      occurredAt: {
        gte: new Date(options.beginTime),
        ...(options.endTime ? { lte: new Date(options.endTime) } : {}),
      },
    },
    orderBy: { occurredAt: "desc" },
    take: 100,
    select: {
      eventType: true,
      objectId: true,
      reason: true,
      occurredAt: true,
    },
  });

  return {
    environment: configuration.environment,
    locationId: configuration.locationId,
    beginTime: options.beginTime,
    endTime: options.endTime ?? null,
    examined,
    findings,
    ignoredWebhookEvents: ignored.map((row) => ({
      eventType: row.eventType,
      objectId: row.objectId,
      reason: row.reason,
      occurredAt: row.occurredAt.toISOString(),
    })),
    unreachableSquare,
  };
}
