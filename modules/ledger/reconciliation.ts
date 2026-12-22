import "server-only";

import type { PrismaClient } from "@prisma/client";
import { deriveRegistrationTotalCents } from "@/modules/ledger/domain";
import { moneyToCents } from "@/modules/payments/square-domain";

/**
 * Shadow reconciliation (#117): for each registration, the total derived from its ledger entries against the stored
 * `Registration.totalAmount`, which stays authoritative. Read-only. Slices 2 to 5 lean on this as their safety net.
 */
export type LedgerDiscrepancy = {
  registrationId: string;
  confirmationCode: string;
  status: string;
  expectedCents: number;
  ledgerCents: number;
  differenceCents: number;
  entryCount: number;
  hasNoEntries: boolean;
};

export type LedgerReconciliation = {
  checked: number;
  failing: LedgerDiscrepancy[];
};

type Reader = Pick<PrismaClient, "registration" | "registrationLedgerEntry">;

export async function reconcileRegistrationLedger(
  client: Reader,
  scope: { eventId: string; registrationIds?: readonly string[] },
): Promise<LedgerReconciliation> {
  const registrationFilter = scope.registrationIds ? { id: { in: [...scope.registrationIds] } } : {};
  const [registrations, entries] = await Promise.all([
    client.registration.findMany({
      where: { eventId: scope.eventId, ...registrationFilter },
      select: { id: true, confirmationCode: true, status: true, totalAmount: true },
      orderBy: [{ confirmationCode: "asc" }, { id: "asc" }],
    }),
    client.registrationLedgerEntry.findMany({
      where: {
        eventId: scope.eventId,
        ...(scope.registrationIds ? { registrationId: { in: [...scope.registrationIds] } } : {}),
      },
      select: { registrationId: true, amountCents: true },
    }),
  ]);
  const byRegistration = new Map<string, Array<{ amountCents: number }>>();
  for (const entry of entries) {
    const list = byRegistration.get(entry.registrationId);
    if (list) list.push(entry);
    else byRegistration.set(entry.registrationId, [entry]);
  }
  const failing: LedgerDiscrepancy[] = [];
  for (const registration of registrations) {
    const own = byRegistration.get(registration.id) ?? [];
    const ledgerCents = deriveRegistrationTotalCents(own);
    const expectedCents = moneyToCents(registration.totalAmount);
    if (own.length > 0 && ledgerCents === expectedCents) continue;
    failing.push({
      registrationId: registration.id,
      confirmationCode: registration.confirmationCode,
      status: registration.status,
      expectedCents,
      ledgerCents,
      differenceCents: expectedCents - ledgerCents,
      entryCount: own.length,
      hasNoEntries: own.length === 0,
    });
  }
  return { checked: registrations.length, failing };
}

/**
 * The same check for payments (#118): for each registration, what its counted payments are worth against what their
 * allocations say belongs to it. Refunds are checked separately, below.
 */
export type AllocationDiscrepancy = {
  registrationId: string;
  confirmationCode: string;
  paidCents: number;
  allocatedCents: number;
  differenceCents: number;
};

type AllocationReader = Pick<PrismaClient, "payment" | "paymentAllocation" | "registration">;

export async function reconcilePaymentAllocations(
  client: AllocationReader,
  scope: { eventId: string },
): Promise<{ failing: AllocationDiscrepancy[] }> {
  // Only succeeded payments count toward a balance (the same filter the registration views use).
  const [payments, allocations] = await Promise.all([
    client.payment.findMany({
      where: { eventId: scope.eventId, status: "SUCCEEDED" },
      select: { registrationId: true, amount: true },
    }),
    client.paymentAllocation.findMany({
      where: { eventId: scope.eventId, payment: { status: "SUCCEEDED" } },
      select: { registrationId: true, amountCents: true },
    }),
  ]);
  return differingRegistrations(
    client,
    scope.eventId,
    payments.map((payment) => ({ registrationId: payment.registrationId, cents: moneyToCents(payment.amount) })),
    allocations,
  );
}

/** Registrations where the recorded money and the allocations add up differently. */
async function differingRegistrations(
  client: Pick<PrismaClient, "registration">,
  eventId: string,
  recorded: ReadonlyArray<{ registrationId: string; cents: number }>,
  allocations: ReadonlyArray<{ registrationId: string; amountCents: number }>,
): Promise<{ failing: AllocationDiscrepancy[] }> {
  const paid = new Map<string, number>();
  for (const row of recorded) paid.set(row.registrationId, (paid.get(row.registrationId) ?? 0) + row.cents);
  const allocated = new Map<string, number>();
  for (const allocation of allocations) {
    allocated.set(allocation.registrationId, (allocated.get(allocation.registrationId) ?? 0) + allocation.amountCents);
  }
  const differing = [...new Set([...paid.keys(), ...allocated.keys()])]
    .filter((id) => (paid.get(id) ?? 0) !== (allocated.get(id) ?? 0));
  if (differing.length === 0) return { failing: [] };
  const registrations = await client.registration.findMany({
    where: { eventId, id: { in: differing } },
    select: { id: true, confirmationCode: true },
    orderBy: [{ confirmationCode: "asc" }, { id: "asc" }],
  });
  return {
    failing: registrations.map((registration) => {
      const paidCents = paid.get(registration.id) ?? 0;
      const allocatedCents = allocated.get(registration.id) ?? 0;
      return {
        registrationId: registration.id,
        confirmationCode: registration.confirmationCode,
        paidCents,
        allocatedCents,
        differenceCents: paidCents - allocatedCents,
      };
    }),
  };
}

/** The refund side (#119): each registration's counted refunds against what their allocations say came off it. */
export async function reconcileRefundAllocations(
  client: Pick<PrismaClient, "refund" | "refundAllocation" | "registration">,
  scope: { eventId: string },
): Promise<{ failing: AllocationDiscrepancy[] }> {
  // The same filter as the balance: a succeeded refund of a succeeded payment.
  const counted = { status: "SUCCEEDED" as const, payment: { status: "SUCCEEDED" as const } };
  const [refunds, allocations] = await Promise.all([
    client.refund.findMany({
      where: { eventId: scope.eventId, ...counted },
      select: { amount: true, payment: { select: { registrationId: true } } },
    }),
    client.refundAllocation.findMany({
      where: { eventId: scope.eventId, refund: counted },
      select: { registrationId: true, amountCents: true },
    }),
  ]);
  return differingRegistrations(
    client,
    scope.eventId,
    refunds.map((refund) => ({ registrationId: refund.payment.registrationId, cents: moneyToCents(refund.amount) })),
    allocations,
  );
}
