import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { formatCentsPlain } from "@/modules/payments/format-cents";
import type { ParsedSquareWebhookEvent } from "@/modules/payments/square-domain";
import type { Alert } from "@/modules/operations/alerting";

/**
 * Card disputes (#119): record what Square reports and tell a person. Nothing here moves a balance, creates a refund or
 * answers Square; a dispute is never a refund.
 */

const stateWords: Record<string, string> = {
  INQUIRY_EVIDENCE_REQUIRED: "Question from the bank: evidence needed",
  INQUIRY_PROCESSING: "Question from the bank: being reviewed",
  INQUIRY_CLOSED: "Question from the bank: closed",
  EVIDENCE_REQUIRED: "Evidence needed",
  PROCESSING: "Being reviewed",
  WON: "Won",
  LOST: "Lost",
  ACCEPTED: "Accepted",
};

const finishedStates = new Set(["WON", "LOST", "ACCEPTED", "INQUIRY_CLOSED"]);

/** Whether Square is still waiting on something; an unknown state counts as open. */
export const disputeIsOpen = (state: string) => !finishedStates.has(state);

export const disputeStateWords = (state: string) => stateWords[state] ?? state.toLowerCase().replaceAll("_", " ");

function date(value: string | null | undefined) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Saves one dispute notice against its payment, in the caller's transaction. An older notice arriving late adds to the
 * history but never replaces the newer state. Returns the alert to send after commit, if a person should hear of it.
 */
export async function recordDispute(
  tx: Prisma.TransactionClient,
  input: {
    event: ParsedSquareWebhookEvent;
    providerDisputeId: string;
    environment: string;
    payment: { id: string; eventId: string; registration: { confirmationCode: string } };
  },
): Promise<{ disputeId: string; alerts: Alert[] }> {
  const provider = input.event.dispute!;
  const occurredAt = date(provider.updated_at) ?? input.event.occurredAt;
  const version = provider.version ?? 0;
  const key = { provider: "SQUARE", environment: input.environment, providerDisputeId: input.providerDisputeId };
  const existing = await tx.paymentDispute.findUnique({
    where: { provider_environment_providerDisputeId: key },
    select: { id: true, state: true, providerVersion: true, stateChangedAt: true },
  });
  const newer = !existing
    || version > existing.providerVersion
    || (version === existing.providerVersion && occurredAt >= existing.stateChangedAt);
  const current = {
    state: provider.state,
    providerVersion: version,
    stateChangedAt: occurredAt,
    amountCents: provider.amount_money.amount,
    reason: provider.reason ?? null,
    dueAt: date(provider.due_at),
  };
  const dispute = existing
    ? newer
      ? await tx.paymentDispute.update({ where: { id: existing.id }, data: current, select: { id: true } })
      : { id: existing.id }
    : await tx.paymentDispute.create({
        data: {
          ...key,
          ...current,
          eventId: input.payment.eventId,
          paymentId: input.payment.id,
          currency: provider.amount_money.currency,
          openedAt: date(provider.created_at) ?? occurredAt,
        },
        select: { id: true },
      });
  await tx.paymentDisputeStateChange.createMany({
    data: [{ disputeId: dispute.id, state: provider.state, providerVersion: version, occurredAt }],
    skipDuplicates: true,
  });

  // A person hears when a dispute opens, when it starts to need evidence, and when it is lost.
  const entered = (state: string) => newer && provider.state === state && existing?.state !== state;
  const reason = !existing
    ? "opened"
    : entered("LOST") ? "lost" : entered("EVIDENCE_REQUIRED") ? "evidence" : null;
  // A first notice that is already won or closed needs nobody.
  if (!reason || (reason === "opened" && !disputeIsOpen(provider.state) && provider.state !== "LOST")) {
    return { disputeId: dispute.id, alerts: [] };
  }
  const code = input.payment.registration.confirmationCode;
  const amount = `${formatCentsPlain(provider.amount_money.amount)} ${provider.amount_money.currency}`;
  return {
    disputeId: dispute.id,
    alerts: [{
      key: `payments.dispute.${input.providerDisputeId}${reason === "opened" ? "" : `.${reason}`}`,
      severity: "URGENT",
      summary: provider.state === "LOST"
        ? `A card dispute was lost on registration ${code}`
        : `A card payment on registration ${code} is being disputed`,
      detail: `Square dispute ${input.providerDisputeId} for ${amount}: ${disputeStateWords(provider.state)}. ${disputeIsOpen(provider.state) ? "Answer it in the Square Dashboard. " : ""}No balance has been changed here.`,
      context: { providerDisputeId: input.providerDisputeId, paymentId: input.payment.id },
    }],
  };
}

/** A dispute on a payment this app never recorded still has a deadline, so a person is told. */
export function unmatchedDisputeAlert(providerDisputeId: string, amount: { amount: number; currency: string }): Alert {
  return {
    key: `payments.dispute.${providerDisputeId}.unmatched`,
    severity: "URGENT",
    summary: "A Square card dispute matches no payment here",
    detail: `Square dispute ${providerDisputeId} for ${formatCentsPlain(amount.amount)} ${amount.currency}. Check it in the Square Dashboard.`,
    context: { providerDisputeId },
  };
}

export async function listEventDisputes(client: Pick<PrismaClient, "paymentDispute">, eventId: string) {
  const rows = await client.paymentDispute.findMany({
    where: { eventId },
    orderBy: [{ openedAt: "desc" }, { id: "asc" }],
    select: {
      id: true,
      amountCents: true,
      state: true,
      dueAt: true,
      payment: { select: { registrationId: true, registration: { select: { confirmationCode: true } } } },
    },
  });
  // Open disputes first; the newest first within each.
  return rows.map((row) => ({
    id: row.id,
    amountCents: row.amountCents,
    state: row.state,
    dueAt: row.dueAt,
    registrationId: row.payment.registrationId,
    confirmationCode: row.payment.registration.confirmationCode,
    open: disputeIsOpen(row.state),
  })).sort((a, b) => Number(b.open) - Number(a.open));
}
