/**
 * Proves, against a real PostgreSQL database and a fake Square at the HTTP boundary (no network, no credentials, no
 * money), that one Square payment is recorded on one payment row, whichever of staff matching, the webhook and the
 * checkout reaches it first:
 *
 * - a card payment whose checkout Square did not confirm, then attached by staff, is settled through its own attempt
 *   (deposit flag, card fee once, one receipt), and a later webhook or checkout retry adds nothing;
 * - a payment already on a row without an attempt becomes the attempt's payment; on another registration it is held
 *   for staff and nothing is added;
 * - a counted row keeps counting when its attempt no longer fits the registration, a match that would record nothing
 *   is refused, and the repair script will not void a card payment's own row;
 * - staff matching racing the webhook, and two staff matches racing, leave one payment row;
 * - a payment that already shows a refund under another reference takes no second refund from a webhook or a plain
 *   run of the ignored-refund tool.
 *
 * Uses fictitious rows it creates and removes itself.
 *
 *   npm run test:square-payment-matching
 */
import { loadEnvConfig } from "@next/env";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";
import { parseSquareWebhookEvent, squareWebhookPayloadHash } from "../modules/payments/square-domain";
import type { SquareRuntimeConfiguration } from "../modules/payments/square-config";
import { createAttendeeSquarePayment, processSquareWebhook } from "../modules/payments/square-repository";
import { attachSquarePaymentToRegistration, SquareMatchOperationError } from "../modules/payments/square-match-repository";
import { recordIgnoredSquareRefunds } from "../modules/payments/square-ignored-refunds";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-square-payment-matching-synthetic-key-not-a-secret");
delete process.env.ALERT_WEBHOOK_URL;
for (const name of Object.keys(process.env)) if (name.startsWith("SQUARE_")) delete process.env[name];

const prisma = new PrismaClient();
const P = `spm_${randomUUID().slice(0, 8)}`;
const eventId = `${P}_event`;
const actorId = `${P}_finance`;
const LOCATION = `${P.toUpperCase()}-LOCATION`;
const depositOption = "Pay a deposit now";
const configuration: SquareRuntimeConfiguration = {
  environment: "sandbox",
  applicationId: "sandbox-sq0idb-synthetic",
  locationId: LOCATION,
  accessToken: "synthetic-access-token",
  apiUrl: "https://connect.squareupsandbox.com",
  apiVersion: "2026-07-15",
  scriptUrl: "https://sandbox.web.squarecdn.com/v1/square.js",
  webhookSignatureKey: "synthetic-signature-key",
  webhookNotificationUrl: "https://events.imsda.test/api/webhooks/square",
  paymentConfigured: true,
  webhookConfigured: true,
  issue: null,
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}

async function caught(promise: Promise<unknown>) {
  try { await promise; return null; } catch (error) { return error; }
}

// A fake Square: it keeps the payments and refunds it was given or asked to make. `loseAnswer` makes it take a card
// payment and then fail to answer, which leaves the checkout unconfirmed.
type FakePayment = Record<string, unknown> & { id: string; amount_money: { amount: number; currency: string } };
const square = { payments: new Map<string, FakePayment>(), byKey: new Map<string, FakePayment>(), refunds: new Map<string, unknown>(), loseAnswer: false, seq: 0 };
const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function squarePayment(amountCents: number, extra: Record<string, unknown> = {}): FakePayment {
  square.seq += 1;
  const at = new Date().toISOString();
  const payment = { id: `${P}-PAY-${square.seq}`, status: "COMPLETED", location_id: LOCATION, amount_money: { amount: amountCents, currency: "USD" }, created_at: at, updated_at: at, ...extra };
  square.payments.set(payment.id, payment);
  return payment;
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = init?.method ?? "GET";
  if (!url.startsWith("https://connect.squareupsandbox.com/")) throw new Error(`The fake Square refused a request to ${url}.`);
  const path = new URL(url).pathname;
  const last = decodeURIComponent(path.split("/").pop()!);
  if (method === "POST" && path === "/v2/payments") {
    const body = JSON.parse(String(init?.body)) as { idempotency_key: string; amount_money: { amount: number; currency: string }; reference_id: string };
    const payment = square.byKey.get(body.idempotency_key) ?? squarePayment(body.amount_money.amount, { reference_id: body.reference_id });
    square.byKey.set(body.idempotency_key, payment);
    if (square.loseAnswer) return jsonResponse(500, { errors: [{ code: "INTERNAL_SERVER_ERROR", detail: "Synthetic lost answer." }] });
    return jsonResponse(200, { payment });
  }
  if (method === "GET" && path.startsWith("/v2/payments/") && square.payments.has(last)) return jsonResponse(200, { payment: square.payments.get(last) });
  if (method === "GET" && path.startsWith("/v2/refunds/") && square.refunds.has(last)) return jsonResponse(200, { refund: square.refunds.get(last) });
  throw new Error(`The fake Square does not know ${method} ${path}.`);
}) as typeof fetch;

function formDefinition() {
  return {
    title: "Payment matching check",
    description: "",
    confirmationMessage: "Received.",
    payment: {
      enabled: true, currency: "USD", paymentMethodFieldKey: "payment_method", cardOptionValue: "Credit / debit card",
      percentageBasisPoints: 290, fixedFeeCents: 30, passFeeToRegistrant: true,
      deposit: { enabled: true, amountCents: 6_500, optionValue: depositOption },
    },
    sections: [{
      id: "payment-section", title: "Payment", description: "",
      fields: [{ id: "payment-method", key: "payment_method", label: "Payment method", helpText: "", type: "RADIO", scope: "REGISTRATION", required: true, options: ["Pay later", "Credit / debit card", depositOption] }],
    }],
  };
}

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: { startsWith: P } }, { eventId: { startsWith: P } }] } });
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('imsda.event_deletion', 'on', true)`;
    await tx.registrationPaymentChoiceOperation.deleteMany({ where: { eventId: { startsWith: P } } });
    await tx.event.deleteMany({ where: { id: { startsWith: P } } });
  });
  await prisma.person.deleteMany({ where: { id: { startsWith: P } } });
  await prisma.squareWebhookEvent.deleteMany({ where: { OR: [{ providerEventId: { startsWith: P } }, { objectId: { startsWith: P.toUpperCase() } }, { objectId: { startsWith: P } }] } });
  await prisma.user.deleteMany({ where: { id: { startsWith: P } } });
}

let counter = 0;
let formVersionId = "";
const TOTAL_CENTS = 30_000;
async function createRegistration() {
  counter += 1;
  const person = await prisma.person.create({ data: { id: `${P}_person_${counter}`, firstName: "Sample", lastName: `Match${counter}`, normalizedEmail: `${P}-${counter}@example.test` } });
  const confirmationCode = `SPM26-${String(counter).padStart(4, "0")}`;
  const registration = await prisma.registration.create({
    data: {
      eventId, accountHolderPersonId: person.id, confirmationCode, totalAmount: TOTAL_CENTS / 100, status: "CONFIRMED", submittedAt: new Date(),
      contactSnapshot: { firstName: "Sample", lastName: `Match${counter}`, email: `${P}-${counter}@example.test`, phone: "" },
    },
  });
  await prisma.publicRegistrationSubmission.create({
    data: { eventId, formVersionId, registrationId: registration.id, idempotencyKey: randomUUID(), requestHash: "hash", responses: { payment_method: "Pay later" }, pricingSnapshot: { currency: "USD", subtotalCents: TOTAL_CENTS } },
  });
  return { registrationId: registration.id, confirmationCode, access: { registrationId: registration.id, eventId } };
}

type Kind = "BALANCE" | "DEPOSIT";
/** A card payment Square took but did not confirm to the site: an attempt with no Square payment id. */
async function unconfirmedCheckout(kind: Kind) {
  const registration = await createRegistration();
  const idempotencyKey = randomUUID();
  const checkout = () => createAttendeeSquarePayment(registration.access, { sourceId: "cnon:synthetic-card-nonce", idempotencyKey, kind }, { configuration });
  square.loseAnswer = true;
  await caught(checkout());
  square.loseAnswer = false;
  const attempt = await prisma.paymentAttempt.findFirstOrThrow({ where: { registrationId: registration.registrationId } });
  assert(attempt.status === "PROCESSING" && attempt.providerPaymentId === null, "the unanswered checkout leaves an unconfirmed attempt");
  const payment = [...square.payments.values()].find((row) => row.reference_id === attempt.id)!;
  return { ...registration, attempt, payment, checkout };
}

let webhookCounter = 0;
async function sendWebhook(type: "payment" | "refund", object: Record<string, unknown> & { id?: unknown }) {
  webhookCounter += 1;
  const at = new Date().toISOString();
  const raw = JSON.stringify({ event_id: `${P}_evt_${webhookCounter}`, type: `${type}.updated`, created_at: at, data: { type, id: object.id, object: { [type]: object } } });
  return processSquareWebhook(parseSquareWebhookEvent(JSON.parse(raw)), squareWebhookPayloadHash(raw), { configuration });
}

const attach = (registrationId: string, providerPaymentId: string) =>
  attachSquarePaymentToRegistration(eventId, registrationId, actorId, { providerPaymentId }, { configuration });

async function assertSettledOnce(registrationId: string, providerPaymentId: string, kind: Kind, what: string) {
  const rows = await prisma.payment.findMany({ where: { externalReference: providerPaymentId }, include: { paymentAttempt: true } });
  assert(rows.length === 1, `${what}: one payment row (found ${rows.length})`);
  const row = rows[0]!;
  assert(row.registrationId === registrationId && row.status === "SUCCEEDED", `${what}: the row is counted on the attempt's registration`);
  assert(row.paymentAttempt?.status === "SUCCEEDED" && row.paymentAttempt.providerPaymentId === providerPaymentId, `${what}: the attempt carries the payment`);
  assert(row.isDeposit === (kind === "DEPOSIT"), `${what}: the deposit flag matches the checkout`);
  const amountCents = Math.round(Number(row.amount) * 100);
  assert(amountCents === row.paymentAttempt.amountCents, `${what}: the row holds the amount charged`);
  const registration = await prisma.registration.findUniqueOrThrow({ where: { id: registrationId }, select: { totalAmount: true } });
  assert(Math.round(Number(registration.totalAmount) * 100) === TOTAL_CENTS + row.paymentAttempt.surchargeCents, `${what}: the card fee is added once`);
  assert(await prisma.messageOutbox.count({ where: { registrationId, templateKey: "PAYMENT_RECEIPT" } }) === 1, `${what}: one receipt`);
  assert(await prisma.squareDuplicateCharge.count({ where: { providerPaymentId } }) === 0, `${what}: nothing is held as a duplicate`);
}

/** A counted row that already carries the Square payment id with no attempt behind it. */
async function rowWithoutAttempt(registrationId: string, payment: FakePayment) {
  return prisma.payment.create({
    data: { eventId, registrationId, amount: payment.amount_money.amount / 100, status: "SUCCEEDED", method: "CARD_REFERENCE", externalReference: payment.id, receivedAt: new Date() },
    select: { id: true },
  });
}

const RACE_ROUNDS = 8;

async function main() {
  await cleanup();
  try {
    await prisma.user.create({ data: { id: actorId, email: `${actorId}@example.test`, displayName: "Pat Finance", globalRole: "SYSTEM_ADMIN" } });
    const day = 86_400_000;
    await prisma.event.create({
      data: {
        id: eventId, slug: `${P.replace(/_/g, "-")}-slug`, name: "Payment Matching Check Event", startsAt: new Date(Date.now() + 30 * day), endsAt: new Date(Date.now() + 31 * day),
        isPublished: true, audience: "GENERAL", billingMode: "ATTENDEE_PAY",
      },
    });
    const form = await prisma.registrationForm.create({ data: { eventId, createdByUserId: actorId, name: "Form", slug: `${P.replace(/_/g, "-")}-form` } });
    formVersionId = (await prisma.registrationFormVersion.create({
      data: { formId: form.id, createdByUserId: actorId, versionNumber: 1, status: "PUBLISHED", publishedAt: new Date(), definition: formDefinition() },
    })).id;

    for (const kind of ["BALANCE", "DEPOSIT"] as const) {
      // Attach, then the webhook and a checkout retry.
      const first = await unconfirmedCheckout(kind);
      await attach(first.registrationId, first.payment.id);
      await assertSettledOnce(first.registrationId, first.payment.id, kind, `${kind} attach`);
      await sendWebhook("payment", first.payment);
      await first.checkout();
      await assertSettledOnce(first.registrationId, first.payment.id, kind, `${kind} attach, webhook, checkout`);

      // A row without an attempt, then the webhook, and in another registration the checkout retry.
      for (const next of ["webhook", "checkout"] as const) {
        const adopted = await unconfirmedCheckout(kind);
        const row = await rowWithoutAttempt(adopted.registrationId, adopted.payment);
        await (next === "webhook" ? sendWebhook("payment", adopted.payment) : adopted.checkout());
        await assertSettledOnce(adopted.registrationId, adopted.payment.id, kind, `${kind} adopted by the ${next}`);
        assert(await prisma.payment.count({ where: { id: row.id } }) === 1, `${kind}: the existing row is kept`);
      }
    }

    // Staff cannot attach a card payment to a different registration.
    const owner = await unconfirmedCheckout("BALANCE");
    const other = await createRegistration();
    const refused = await caught(attach(other.registrationId, owner.payment.id));
    assert(refused instanceof SquareMatchOperationError && refused.code === "PAYMENT_BELONGS_TO_CARD_PAYMENT", "attaching to another registration is refused");
    assert(await prisma.payment.count({ where: { externalReference: owner.payment.id } }) === 0, "a refused attach writes nothing");
    // A row already on another registration is held: nothing added, nothing moved.
    const elsewhere = await rowWithoutAttempt(other.registrationId, owner.payment);
    await sendWebhook("payment", owner.payment);
    const held = await prisma.payment.findMany({ where: { externalReference: owner.payment.id } });
    assert(held.length === 1 && held[0]!.id === elsewhere.id && held[0]!.registrationId === other.registrationId, "the row on another registration is not adopted or repeated");
    assert(await prisma.auditLog.count({ where: { eventId, action: "SQUARE_PAYMENT_ALREADY_RECORDED_ELSEWHERE" } }) > 0, "staff are told");
    assert((await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: owner.attempt.id } })).activeRegistrationKey !== null, "money on another registration keeps the card payment waiting");

    // A counted row stays counted when its card payment no longer fits the registration.
    for (const [what, change] of [
      ["the total was lowered", async (registrationId: string) => {
        await prisma.registration.update({ where: { id: registrationId }, data: { totalAmount: 250 } });
      }],
      ["the registration was cancelled and partly refunded", async (registrationId: string, paymentId: string) => {
        await prisma.registration.update({ where: { id: registrationId }, data: { status: "CANCELLED" } });
        await prisma.refund.create({ data: { eventId, paymentId, amount: 100, status: "SUCCEEDED", reason: "Square card refund", externalReference: `${P}-CANCEL-REFUND` } });
      }],
    ] as const) {
      const moved = await unconfirmedCheckout("BALANCE");
      const row = await rowWithoutAttempt(moved.registrationId, moved.payment);
      await change(moved.registrationId, row.id);
      await sendWebhook("payment", moved.payment);
      await moved.checkout().catch(() => null);
      const kept = await prisma.payment.findMany({ where: { externalReference: moved.payment.id } });
      assert(kept.length === 1 && kept[0]!.id === row.id && kept[0]!.status === "SUCCEEDED", `${what}: the counted row still counts`);
      assert(await prisma.squareDuplicateCharge.count({ where: { providerPaymentId: moved.payment.id } }) === 0, `${what}: nothing is held as evidence`);
    }

    // After an adopted row conflicts, the registration can pay again, but never for money already counted.
    for (const [what, totalCents, refundCents] of [
      ["the total was lowered", 25_000, 0],
      ["it was partly refunded and the total lowered", 20_000, 10_000],
      ["it was partly refunded", TOTAL_CENTS, 10_000],
    ] as const) {
      const counted = await unconfirmedCheckout("BALANCE");
      const row = await rowWithoutAttempt(counted.registrationId, counted.payment);
      await prisma.registration.update({ where: { id: counted.registrationId }, data: { totalAmount: totalCents / 100 } });
      if (refundCents) await prisma.refund.create({ data: { eventId, paymentId: row.id, amount: refundCents / 100, status: "SUCCEEDED", reason: "Square card refund", externalReference: `${P}-PART-${totalCents}` } });
      await sendWebhook("payment", counted.payment);
      const held = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: counted.attempt.id } });
      assert(held.activeRegistrationKey === null, `${what}: the registration is not left waiting on the held payment`);
      const owedCents = Math.max(totalCents - (counted.payment.amount_money.amount - refundCents), 0);
      const chargesBefore = square.payments.size;
      await caught(createAttendeeSquarePayment(counted.access, { sourceId: "cnon:synthetic-card-nonce", idempotencyKey: randomUUID(), kind: "BALANCE" }, { configuration }));
      if (owedCents === 0) {
        assert(square.payments.size === chargesBefore, `${what}: nothing is charged for money already counted`);
      } else {
        const next = await prisma.paymentAttempt.findFirstOrThrow({ where: { registrationId: counted.registrationId, id: { not: counted.attempt.id } } });
        assert(square.payments.size === chargesBefore + 1 && next.amountCents - next.surchargeCents === owedCents, `${what}: only the amount still owed is charged`);
      }
    }

    // A match that would record nothing is refused: the attempt has seen a later notice than Square now shows.
    const late = await unconfirmedCheckout("BALANCE");
    await prisma.paymentAttempt.update({ where: { id: late.attempt.id }, data: { providerStatusAt: new Date(Date.now() + 86_400_000) } });
    const nothing = await caught(attach(late.registrationId, late.payment.id));
    assert(nothing instanceof SquareMatchOperationError && nothing.code === "PAYMENT_BELONGS_TO_CARD_PAYMENT", "a match that records nothing is refused");
    assert(await prisma.payment.count({ where: { externalReference: late.payment.id } }) === 0, "it writes no payment");

    // A match that is held is audited as held, naming who tried, and not as confirmed.
    const overtaken = await unconfirmedCheckout("BALANCE");
    await prisma.registration.update({ where: { id: overtaken.registrationId }, data: { totalAmount: 250 } });
    const heldMatch = await caught(attach(overtaken.registrationId, overtaken.payment.id));
    assert(heldMatch instanceof SquareMatchOperationError && heldMatch.code === "PAYMENT_HELD_FOR_REVIEW", "a match that cannot be counted is held");
    const trail = await prisma.auditLog.findMany({ where: { eventId, entityId: overtaken.attempt.id, actorUserId: actorId } });
    assert(trail.length === 1 && trail[0]!.action === "SQUARE_CARD_PAYMENT_MATCH_HELD", "the audit says held and names who tried");

    // The repair script does not void a row a card payment is recorded on.
    const own = await unconfirmedCheckout("BALANCE");
    await rowWithoutAttempt(own.registrationId, own.payment);
    await sendWebhook("payment", own.payment);
    const ownRow = await prisma.payment.findFirstOrThrow({ where: { externalReference: own.payment.id } });
    await prisma.auditLog.create({ data: { eventId, actorUserId: actorId, action: "SQUARE_PAYMENT_MANUALLY_MATCHED", entityType: "Payment", entityId: ownRow.id, correlationId: randomUUID(), summary: "Synthetic earlier match." } });
    const voided = execFileSync("npx", ["tsx", "--require", "./scripts/support/allow-server-only.cjs", "scripts/square-match-audit.ts", "--void", ownRow.id, "--reason", "Synthetic check"], { encoding: "utf8" });
    assert(voided.includes("Not voided") && (await prisma.payment.findUniqueOrThrow({ where: { id: ownRow.id } })).status === "SUCCEEDED", "void refuses a card payment's row");

    // Staff matching racing the webhook for one card payment.
    for (let round = 0; round < RACE_ROUNDS; round += 1) {
      const raced = await unconfirmedCheckout(round % 2 ? "DEPOSIT" : "BALANCE");
      const results = await Promise.allSettled([attach(raced.registrationId, raced.payment.id), sendWebhook("payment", raced.payment)]);
      assert(results[1].status === "fulfilled", `race ${round}: the webhook is processed (${String((results[1] as PromiseRejectedResult).reason)})`);
      await assertSettledOnce(raced.registrationId, raced.payment.id, round % 2 ? "DEPOSIT" : "BALANCE", `race ${round}`);
    }
    // A payment taken outside the site: two staff matches, then a match racing the webhook.
    for (let round = 0; round < RACE_ROUNDS; round += 1) {
      const target = await createRegistration();
      const payment = squarePayment(4_000, { note: `Balance ${target.confirmationCode}` });
      await Promise.allSettled([
        attach(target.registrationId, payment.id),
        round % 2 ? attach(target.registrationId, payment.id) : sendWebhook("payment", payment),
      ]);
      assert(await prisma.payment.count({ where: { externalReference: payment.id } }) === 1, `outside race ${round}: one payment row`);
    }

    // A refund already noted on the payment under another reference.
    const imported = await createRegistration();
    const payment = squarePayment(10_000);
    const row = await rowWithoutAttempt(imported.registrationId, payment);
    await prisma.refund.create({ data: { eventId, paymentId: row.id, amount: 30, status: "SUCCEEDED", externalReference: `wr26:${P}`, reason: "Imported refund" } });
    const at = new Date().toISOString();
    const refund = { id: `${P}-REFUND-1`, status: "COMPLETED", payment_id: payment.id, location_id: LOCATION, amount_money: { amount: 3_000, currency: "USD" }, created_at: at, updated_at: at };
    square.refunds.set(refund.id, refund);
    await sendWebhook("refund", refund);
    assert(await prisma.refund.count({ where: { paymentId: row.id } }) === 1, "the webhook records no second refund");
    for (const apply of [false, true]) {
      const outcome = (await recordIgnoredSquareRefunds({ apply, configuration })).find((entry) => entry.providerRefundId === refund.id);
      assert(outcome?.outcome === "NEEDS_REVIEW" && outcome.existingRefunds?.[0]?.reference === `wr26:${P}`, "the tool asks for a review and lists the existing refund");
    }
    assert(await prisma.refund.count({ where: { paymentId: row.id } }) === 1, "a plain apply writes nothing");

    // The same once the imported row carries the card payment's attempt, and a refund the cancellation flow sent is not
    // mistaken for one.
    const linked = await unconfirmedCheckout("BALANCE");
    await attach(linked.registrationId, linked.payment.id);
    const linkedRow = await prisma.payment.findFirstOrThrow({ where: { externalReference: linked.payment.id } });
    await prisma.refund.create({ data: { eventId, paymentId: linkedRow.id, amount: 20, status: "SUCCEEDED", externalReference: `wr26:${P}-linked`, reason: "Imported refund" } });
    const second = { ...refund, id: `${P}-REFUND-2`, payment_id: linked.payment.id, amount_money: { amount: 2_000, currency: "USD" } };
    square.refunds.set(second.id, second);
    await sendWebhook("refund", second);
    assert(await prisma.refund.count({ where: { paymentId: linkedRow.id } }) === 1, "a card payment with an imported refund takes no second one");

    console.log("square payment matching: all checks passed");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
