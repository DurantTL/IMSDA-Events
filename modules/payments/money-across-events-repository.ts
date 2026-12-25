import "server-only";

import { getPrisma } from "@/lib/prisma";
import { findActiveMembership, listEventsForUser } from "@/modules/events/repository";
import { AccessDeniedError, requirePermission } from "@/modules/access/authorization";
import type { AuthenticatedUser } from "@/modules/access/authorization";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calendarDateIn } from "@/modules/calendar/domain";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { listUnallocatedSplitRemainders } from "@/modules/payments/split-payment-repository";
import { loadEventMoneyReport } from "@/modules/payments/event-money-report-repository";
import { moneyMethodLabels } from "@/modules/payments/event-money-report-domain";
import {
  buildMoneyAcrossEvents,
  safeReference,
  type DateRange,
  type EventControlFigures,
  type MoneyAcrossEvents,
  type RecordedMoneyEntry,
} from "@/modules/payments/money-across-events-domain";
import type { SquareKey, SquareLine, SquareReadState } from "@/modules/payments/square-money-domain";
import { getSquareConfiguration } from "@/modules/payments/square-config";

/**
 * Money across several events. Reads only. The caller passes the signed-in user; events are limited to those where
 * that user has MANAGE_FINANCE (scholarship gifts and deposits are finance-only), whatever ids were asked for.
 */

type Actor = AuthenticatedUser;
export type MoneyEventChoice = { id: string; name: string; archived: boolean };

export async function listMoneyReportEvents(user: Actor): Promise<MoneyEventChoice[]> {
  const events = await listEventsForUser(user.id, user.globalRole === "SYSTEM_ADMIN", { archived: "include" });
  const allowed = await Promise.all(events.map(async (event) => {
    // The same check every event money route makes.
    try {
      await requirePermission({ user }, event.id, "MANAGE_FINANCE", findActiveMembership);
      return true;
    } catch (error) {
      if (error instanceof AccessDeniedError) return false;
      throw error;
    }
  }));
  return events.filter((_, index) => allowed[index]).map((event) => ({ id: event.id, name: event.name, archived: Boolean(event.archivedAt) }));
}

const cents = (value: { toString(): string }) => Math.round(Number(value) * 100);
const centralDate = (value: Date) => calendarDateIn(value, CONFERENCE_TIME_ZONE);
/** A date-only column is stored at UTC midnight. */
const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

const squareKey = (kind: SquareKey["kind"], reference: string | null | undefined): SquareKey | null => (reference?.trim() ? { kind, id: reference.trim() } : null);

const contributionMethods: Record<string, string> = { CASH: "Cash", CHECK: "Check", CARD: "Card", BANK_TRANSFER: "Bank transfer", OTHER: "Other" };

async function loadMoneyEntries(eventIds: string[]): Promise<RecordedMoneyEntry[]> {
  if (eventIds.length === 0) return [];
  const prisma = getPrisma();
  const where = { eventId: { in: eventIds } };
  const [payments, invoicePayments, dayPasses, merchandise, contributions, deposits, remainders] = await Promise.all([
    prisma.payment.findMany({
      where: { ...where, status: "SUCCEEDED" },
      select: {
        eventId: true, amount: true, method: true, externalReference: true, receivedAt: true, createdAt: true,
        registration: { select: { confirmationCode: true } },
        refunds: { where: { status: "SUCCEEDED" }, select: { amount: true, externalReference: true, createdAt: true } },
      },
    }),
    prisma.invoicePayment.findMany({
      where,
      select: { eventId: true, kind: true, amountCents: true, checkNumber: true, receivedOn: true, invoice: { select: { baseNumber: true } } },
    }),
    prisma.dayPassOrder.findMany({
      where: { ...where, status: "PAID" },
      select: { eventId: true, totalCents: true, paymentMethod: true, paymentReference: true, paidAt: true, createdAt: true, confirmationCode: true },
    }),
    prisma.merchandiseOrder.findMany({
      where: { ...where, status: "PAID" },
      select: { eventId: true, totalCents: true, paymentMethod: true, paymentReference: true, paidAt: true, createdAt: true, receiptNumber: true },
    }),
    prisma.scholarshipContribution.findMany({ where, select: { eventId: true, amountCents: true, method: true, receivedOn: true } }),
    prisma.assetLedgerEntry.findMany({
      where: { ...where, kind: { in: ["DEPOSIT_RECEIVED", "DEPOSIT_RETURNED", "DEPOSIT_HANDED_BACK_LATE"] } },
      select: { eventId: true, kind: true, amountCents: true, createdAt: true, registration: { select: { confirmationCode: true } } },
    }),
    listUnallocatedSplitRemainders(eventIds),
  ]);
  return [
    ...payments.flatMap((payment): RecordedMoneyEntry[] => {
      const base = { eventId: payment.eventId, source: "REGISTRATION" as const, method: moneyMethodLabels[payment.method], reference: payment.registration.confirmationCode, card: payment.method === "CARD_REFERENCE" };
      return [
        { ...base, date: centralDate(payment.receivedAt ?? payment.createdAt), type: "Payment", cents: cents(payment.amount), externalReference: safeReference(payment.externalReference, payment.method), squareKey: squareKey("payment", payment.externalReference) },
        ...payment.refunds.map((refund): RecordedMoneyEntry => ({ ...base, date: centralDate(refund.createdAt), type: "Refund", cents: -cents(refund.amount), externalReference: safeReference(refund.externalReference, payment.method), squareKey: squareKey("refund", refund.externalReference) })),
      ];
    }),
    // Money received that is on no registration (#118): in the bank like the rest, so it is listed.
    ...remainders.map((left): RecordedMoneyEntry => ({
      eventId: left.eventId, date: centralDate(left.receivedAt), source: "REGISTRATION", type: "Payment", method: moneyMethodLabels[left.method],
      cents: left.cents, reference: "Not applied to a registration", externalReference: safeReference(left.reference, left.method),
    })),
    ...invoicePayments.map((payment): RecordedMoneyEntry => ({
      eventId: payment.eventId, date: dateOnly(payment.receivedOn), source: "CHURCH_INVOICE",
      type: payment.kind === "REVERSAL" ? "Voided payment" : "Payment", method: payment.checkNumber ? "Check" : "Church payment",
      cents: payment.kind === "REVERSAL" ? -payment.amountCents : payment.amountCents,
      reference: payment.invoice.baseNumber ?? "", externalReference: safeReference(payment.checkNumber, "CHECK"),
    })),
    ...dayPasses.map((order): RecordedMoneyEntry => ({
      eventId: order.eventId, date: centralDate(order.paidAt ?? order.createdAt), source: "DAY_PASS", type: "Payment",
      method: order.paymentMethod ? moneyMethodLabels[order.paymentMethod] : "Not recorded", cents: order.totalCents,
      reference: order.confirmationCode, card: order.paymentMethod === "CARD_REFERENCE", squareKey: squareKey("payment", order.paymentReference), externalReference: safeReference(order.paymentReference, order.paymentMethod === "CARD_REFERENCE" ? null : order.paymentMethod),
    })),
    ...merchandise.map((order): RecordedMoneyEntry => ({
      eventId: order.eventId, date: centralDate(order.paidAt ?? order.createdAt), source: "MERCHANDISE", type: "Payment",
      method: order.paymentMethod ? moneyMethodLabels[order.paymentMethod] : "Not recorded", cents: order.totalCents,
      reference: order.receiptNumber ?? "", card: order.paymentMethod === "CARD_REFERENCE", squareKey: squareKey("payment", order.paymentReference), externalReference: safeReference(order.paymentReference, order.paymentMethod === "CARD_REFERENCE" ? null : order.paymentMethod),
    })),
    ...contributions.map((gift): RecordedMoneyEntry => ({
      eventId: gift.eventId, date: dateOnly(gift.receivedOn), source: "SCHOLARSHIP",
      type: gift.amountCents < 0 ? "Voided payment" : "Payment", method: contributionMethods[gift.method] ?? gift.method,
      cents: gift.amountCents, reference: "Scholarship fund", externalReference: "",
    })),
    ...deposits.map((deposit): RecordedMoneyEntry => ({
      eventId: deposit.eventId, date: centralDate(deposit.createdAt), source: "CASH_DEPOSIT",
      type: deposit.kind === "DEPOSIT_RECEIVED" ? "Deposit" : "Deposit returned", method: "Cash",
      cents: deposit.kind === "DEPOSIT_RECEIVED" ? deposit.amountCents : -deposit.amountCents,
      reference: deposit.registration?.confirmationCode ?? "", externalReference: "",
    })),
  ];
}

/** The stored payout lines for these rows, from the Square account and location the site is set to. */
async function loadSquareLines(entries: readonly RecordedMoneyEntry[]): Promise<SquareLine[]> {
  const ids = (kind: SquareKey["kind"]) => [...new Set(entries.flatMap((entry) => (entry.card && entry.squareKey?.kind === kind ? [entry.squareKey.id] : [])))];
  const payments = ids("payment");
  const refunds = ids("refund");
  if (payments.length === 0 && refunds.length === 0) return [];
  const { environment, locationId } = getSquareConfiguration();
  const lines = await getPrisma().squarePayoutEntry.findMany({
    where: {
      payout: { environment, locationId },
      // By payment id this includes its refunds, so one made only in Square is noticed.
      OR: [{ providerPaymentId: { in: payments } }, { providerRefundId: { in: refunds } }],
    },
    select: {
      type: true, grossCents: true, feeCents: true, netCents: true, providerPaymentId: true, providerRefundId: true,
      payout: { select: { status: true, arrivalDate: true } },
    },
  });
  return lines.map(({ payout, ...line }) => ({ ...line, payoutStatus: payout.status, arrivalDate: payout.arrivalDate }));
}

export async function loadSquareReadState(): Promise<SquareReadState> {
  const { environment, paymentConfigured } = getSquareConfiguration();
  const row = await getPrisma().squarePayoutSync.findUnique({ where: { environment } });
  return {
    configured: paymentConfigured,
    lastReadAt: row?.lastSucceededAt?.toISOString() ?? null,
    problem: row?.lastError ?? null,
    pendingPayouts: row?.pendingPayouts ?? 0,
  };
}

/** `eventIds` null means every event this user may see. */
export async function loadMoneyAcrossEvents(user: Actor, eventIds: string[] | null, range: DateRange): Promise<{ choices: MoneyEventChoice[]; data: MoneyAcrossEvents }> {
  const choices = await listMoneyReportEvents(user);
  const wanted = eventIds ? new Set(eventIds) : null;
  const chosen = choices.filter((event) => !wanted || wanted.has(event.id));
  const ids = chosen.map((event) => event.id);
  // A payment saved between reading the reports and reading the rows would look like a mismatch, so read once more.
  let data = await readOnce(chosen, ids, range);
  if (data.events.some((line) => line.problems.length > 0)) data = await readOnce(chosen, ids, range);
  return { choices, data };
}

const lostStates = new Set(["LOST", "ACCEPTED"]);

async function readOnce(chosen: MoneyEventChoice[], ids: string[], range: DateRange) {
  const controls: EventControlFigures[] = [];
  const disputes = await getPrisma().paymentDispute.findMany({
    where: { eventId: { in: ids }, state: { notIn: ["WON", "INQUIRY_CLOSED"] } },
    select: { eventId: true, amountCents: true, state: true },
  });
  const disputeTotal = (eventId: string, lost: boolean) => disputes
    .filter((dispute) => dispute.eventId === eventId && lostStates.has(dispute.state) === lost)
    .reduce((total, dispute) => total + dispute.amountCents, 0);
  // One event at a time: each report reads several tables, and many at once would use up the database connections.
  for (const event of chosen) {
    const { report } = await loadEventMoneyReport(event.id);
    controls.push({
      eventId: event.id,
      eventName: event.name,
      balances: {
        netDueCents: report.charges.netDueCents,
        outstandingCents: report.outstandingCents,
        churchStillOwedCents: report.churchBilled.invoices.stillOwedCents,
      },
      notCounted: {
        pendingCents: report.uncountedPayments.PENDING.cents,
        openDisputeCents: disputeTotal(event.id, false),
        lostDisputeCents: disputeTotal(event.id, true),
      },
      reportAddsUp: report.check.ok,
      registrationNetPaidCents: report.paid.totalCents - report.refundsCents + report.unallocatedShared.cents,
      churchReceivedCents: report.churchBilled.invoices.receivedCents,
    });
  }
  const entries = await loadMoneyEntries(ids);
  return buildMoneyAcrossEvents(controls, entries, range, await loadSquareLines(entries));
}

/** The download's data, with one audit line per event in it (counts only). */
export async function exportMoneyAcrossEvents(user: Actor, eventIds: string[] | null, range: DateRange, kind: "summary" | "transactions") {
  const { data } = await loadMoneyAcrossEvents(user, eventIds, range);
  for (const line of data.events) {
    await writeAuditLog({
      eventId: line.eventId,
      actorUserId: user.id,
      action: "MONEY_ACROSS_EVENTS_EXPORTED",
      entityType: "EventMoneyReport",
      summary: "Exported money across events.",
      metadata: { kind, events: data.events.length, from: range.from, to: range.to, checkOk: line.problems.length === 0 },
    });
  }
  return data;
}
