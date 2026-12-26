/**
 * Proves one payment across several registrations (#118) against a real PostgreSQL database. No network, no money:
 * every row is fictitious, created here and removed here.
 *
 * - Off until switched on. Then one check writes one ordinary payment per registration, leaves the rest unallocated, and
 *   each balance, payment allocation and the event money report read it correctly.
 * - A retry records nothing twice; a changed retry, a share above a balance and a Closed event are refused.
 * - The database refuses shares above the amount received (also under concurrency), a change to a share's split and any
 *   UPDATE or DELETE of the record. Deleting the event removes it all.
 *
 *   npm run test:split-payments
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-split-payments-synthetic-key-not-a-secret");
delete process.env.ALERT_WEBHOOK_URL;

const P = `spl_${randomUUID().slice(0, 8)}`;
const userId = `${P}_user`;
const eventId = `${P}_ev`;
const surname = `Split${P}`;

const prisma = new PrismaClient();
(globalThis as unknown as { prisma?: unknown }).prisma = prisma;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function rejects(promise: Promise<unknown>, fragment: string, message: string) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  assert(error instanceof Error && error.message.includes(fragment), `${message}: expected "${fragment}", got ${String(error)}`);
}

async function removeEvent() {
  const { removeEventOwnedRows } = await import("../modules/events/deletion-repository");
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('imsda.event_deletion', 'on', true)`;
    if (await tx.event.findUnique({ where: { id: eventId }, select: { id: true } })) await removeEventOwnedRows(tx, eventId);
  }, { timeout: 30_000 });
}

async function main() {
  const { recordSplitPayment, listSplitPayments } = await import("../modules/payments/split-payment-repository");
  const { getSplitPaymentsSwitch, setSplitPaymentsEnabled } = await import("../modules/payments/split-payment-switch");
  const { loadEventMoneyReport } = await import("../modules/payments/event-money-report-repository");
  const { recordRefund } = await import("../modules/payments/repository");

  const before = await getSplitPaymentsSwitch();
  try {
    await prisma.user.create({ data: { id: userId, email: `${P}@example.test`, displayName: "Split verifier" } });
    await prisma.event.create({ data: { id: eventId, slug: `${P}-event`, name: "Split payment check", startsAt: new Date("2028-06-01T15:00:00Z"), endsAt: new Date("2028-06-02T15:00:00Z") } });
    const holder = await prisma.person.create({ data: { id: `${P}_person`, firstName: "Sample", lastName: surname } });
    const make = (code: string, totalAmount: number) => prisma.registration.create({
      data: { eventId, accountHolderPersonId: holder.id, confirmationCode: `${P.toUpperCase()}-${code}`, status: "SUBMITTED", totalAmount },
    });
    const one = await make("A", 100);
    const two = await make("B", 50);
    const actor = { id: userId, displayName: "Split verifier" };
    const input = {
      amountCents: 20_000, method: "CHECK" as const, reference: "1001", reason: "One synthetic check", idempotencyKey: `${P}-key-0001`,
      portions: [{ registrationId: one.id, amountCents: 10_000 }, { registrationId: two.id, amountCents: 3_000 }],
    };

    await setSplitPaymentsEnabled(false, userId);
    await rejects(recordSplitPayment(eventId, actor, input), "turned off", "refused while the switch is off");
    await setSplitPaymentsEnabled(true, userId);
    await rejects(
      recordSplitPayment(eventId, actor, { ...input, portions: [{ registrationId: one.id, amountCents: 10_001 }, input.portions[1]!] }),
      "exceeds its current balance", "a share above the balance",
    );
    assert(await prisma.payment.count({ where: { eventId } }) === 0, "a refused payment writes nothing");

    const first = await recordSplitPayment(eventId, actor, input);
    const retry = await recordSplitPayment(eventId, actor, input);
    assert(first.replayedAt === null && retry.replayedAt !== null && retry.splitPayments?.length === 1, "a retry says it was already saved");
    await rejects(recordSplitPayment(eventId, actor, { ...input, reference: "1002" }), "already used", "a changed retry");
    await rejects(recordSplitPayment(eventId, actor, { ...input, reason: "Another reason" }), "already used", "a retry with another reason");
    const [split, ...more] = await listSplitPayments(eventId);
    assert(split && more.length === 0, "one record after a retry");
    assert(split.unallocatedCents === 7_000, "the rest is unallocated");
    const payments = await prisma.payment.findMany({ where: { eventId }, include: { allocations: true }, orderBy: { amount: "desc" } });
    assert(payments.length === 2 && payments.every((payment) => payment.splitPaymentId === split.id), "one payment per registration");
    assert(
      payments.every((payment) => payment.allocations.length === 1 && payment.allocations[0]!.amountCents === Math.round(Number(payment.amount) * 100) && payment.allocations[0]!.registrationId === payment.registrationId),
      "each share is allocated to its own registration",
    );
    let { report } = await loadEventMoneyReport(eventId);
    assert(report.paid.byMethod.CHECK === 13_000 && report.outstandingCents === 2_000 && report.unallocatedShared.cents === 7_000 && report.check.ok, "the money report");

    // A refund of one share moves only that registration.
    await recordRefund(eventId, payments[0]!.id, userId, { amountCents: 1_000, reason: "Synthetic refund", idempotencyKey: `${P}-refund-01` });
    ({ report } = await loadEventMoneyReport(eventId));
    assert(report.outstandingCents === 3_000 && report.unallocatedShared.cents === 7_000 && report.check.ok, "after a refund of one share");

    // The database, not only the code.
    const extra = (splitPaymentId: string, amount: number) => prisma.payment.create({
      data: { eventId, registrationId: two.id, splitPaymentId, amount, status: "SUCCEEDED", method: "CHECK" },
    });
    await rejects(extra(split.id, 70.01), "shared out", "shares above the amount received");
    const race = await Promise.allSettled([extra(split.id, 60), extra(split.id, 60)]);
    assert(race.filter((result) => result.status === "fulfilled").length === 1, "two concurrent shares cannot both pass the limit");
    await rejects(prisma.payment.update({ where: { id: payments[0]!.id }, data: { splitPaymentId: null } }), "cannot change", "leaving a split");
    await rejects(prisma.payment.update({ where: { id: payments[1]!.id }, data: { amount: 101 } }), "shared out", "raising a share above the limit");
    await rejects(prisma.splitPayment.update({ where: { id: split.id }, data: { amountCents: 99_000 } }), "append-only", "editing the record");
    await rejects(prisma.splitPayment.delete({ where: { id: split.id } }), "append-only", "deleting the record");

    await prisma.event.update({ where: { id: eventId }, data: { lifecycleState: "CLOSED" } });
    await rejects(recordSplitPayment(eventId, actor, { ...input, idempotencyKey: `${P}-key-0002` }), "closed", "a Closed event");
    await prisma.event.update({ where: { id: eventId }, data: { lifecycleState: null } });

    // The largest payment allowed, within the transaction limit.
    const many = [];
    for (let index = 0; index < 50; index += 1) many.push({ registrationId: (await make(`M${index}`, 10)).id, amountCents: 1_000 });
    await recordSplitPayment(eventId, actor, { ...input, amountCents: 50_000, portions: many, idempotencyKey: `${P}-key-0050` });
    assert((await listSplitPayments(eventId)).find((row) => row.amountCents === 50_000)?.shares.length === 50, "fifty shares are recorded");

    await removeEvent();
    assert(await prisma.splitPayment.count({ where: { eventId } }) === 0 && await prisma.payment.count({ where: { eventId } }) === 0, "event deletion removes it all");
    console.log("Split payments verified.");
  } finally {
    await removeEvent();
    await setSplitPaymentsEnabled(before.enabled, userId);
    await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: userId }, { eventId }] } });
    await prisma.person.deleteMany({ where: { id: `${P}_person` } });
    await prisma.platformSettings.updateMany({ where: { splitPaymentsSetByUserId: userId }, data: { splitPaymentsSetAt: null, splitPaymentsSetByUserId: null } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
