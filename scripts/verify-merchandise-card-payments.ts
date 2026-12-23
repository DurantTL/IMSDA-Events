/**
 * Real-database check of Square card payment for merchandise (#147), with Square's create-payment call faked and the
 * verified-webhook processing run for real: off until turned on; buying after registration creates one paid order for
 * one charge; a repeated request charges once; duplicate, early and late webhooks complete an order once; a stale
 * quote holds nothing; a declined card releases the stock; an unconfirmed request is held, then released, and a late
 * success takes the stock back or is flagged; another registration's order id is not found; a pay-later registration
 * pays only for its merchandise; a failed card never cancels an order made with the registration; staff cannot act on
 * an order while its card payment is being confirmed; a payment Square completed but this site did not record is not
 * reported as recorded; a late success after a second purchase is flagged as a possible duplicate; a new registration
 * and the sweep give up abandoned holds; a retry after the switch is off or the registration cancelled sends no charge;
 * a second payment is flagged only when it succeeds; artwork and the sales cutoff are offered; and no registration
 * total or Payment row ever changes.
 * Synthetic data only.
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { PrismaClient, RegistrationFormStatus } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";
import { futureEventWindow } from "./support/fixture-dates";
import { registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { submitPublicRegistration } from "@/modules/forms/public-repository";
import type { PublicRegistrationInput } from "@/modules/forms/public-domain";
import { setCatalogOnlinePayment } from "@/modules/merchandise/catalog-approval";
import { findPublishedEventAsset } from "@/modules/events/asset-repository";
import { sweepStaleMerchandisePayments } from "@/modules/merchandise/card-payment-release";
import { getMerchandiseCardView, MerchandiseCardError, payForMerchandise, quoteMerchandisePurchase } from "@/modules/merchandise/card-payments";
import { applyMerchandiseOrderAction, MerchandiseOrderActionError } from "@/modules/merchandise/order-actions";
import { merchandiseOrderActionSchema } from "@/modules/merchandise/order-actions-domain";
import { getSquareConfiguration } from "@/modules/payments/square-config";
import { collectSquareReconciliationReport } from "@/modules/payments/square-reconciliation";
import { squareConfirmationCodeCandidates } from "@/modules/payments/square-domain";
import { SquareAdapterError } from "@/modules/payments/square-http";
import { processSquareWebhook } from "@/modules/payments/square-repository";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-merchandise-card-payments-synthetic-key-not-a-secret");

const prisma = new PrismaClient();
const P = `merch147_${randomUUID().slice(0, 8)}`;
const userId = `${P}_user`;
const surname = `Merch${P}`;
const formSlug = `${P}-form`;
const configuration = getSquareConfiguration({
  SQUARE_ENVIRONMENT: "sandbox", SQUARE_APPLICATION_ID: "sandbox-synthetic", SQUARE_LOCATION_ID: "SYNTHETIC_LOCATION",
  SQUARE_ACCESS_TOKEN: "synthetic-token", SQUARE_WEBHOOK_SIGNATURE_KEY: "synthetic-signature", APP_BASE_URL: "http://localhost:3000",
});

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}
async function refused(promise: Promise<unknown>, code: string, message: string) {
  const error = await promise.then(() => null, (caught: unknown) => caught);
  assert((error instanceof MerchandiseCardError || error instanceof MerchandiseOrderActionError) && error.code === code, `${message} (got ${String((error as Error | null)?.message ?? error)})`);
}

const definition = registrationFormDefinitionSchema.parse({
  title: "Merchandise card verification", description: "Synthetic.", confirmationMessage: "Received.",
  sections: [{ id: "contact", title: "Contact", description: "", fields: [
    { id: "f_first", key: "first_name", label: "First name", helpText: "", type: "TEXT", scope: "REGISTRATION", required: true, options: [] },
    { id: "f_last", key: "last_name", label: "Last name", helpText: "", type: "TEXT", scope: "REGISTRATION", required: true, options: [] },
    { id: "f_email", key: "email", label: "Email", helpText: "", type: "EMAIL", scope: "REGISTRATION", required: true, options: [] },
    { id: "f_type", key: "registration_type", label: "Registration type", helpText: "", type: "SELECT", scope: "REGISTRATION", required: true, options: ["Adult", "Youth"], choicePricesCents: { Adult: 10000, Youth: 5000 } },
  ] }],
});

async function makeEvent(name: string) {
  const eventId = `${P}_${name}`;
  const slug = `${eventId}-slug`;
  await prisma.event.create({ data: { id: eventId, slug, name: `Merch card ${name}`, ...futureEventWindow(), timezone: "America/Chicago", location: "Synthetic venue", capacity: 100, isPublished: true } });
  const versionId = `${eventId}_v1`;
  await prisma.registrationForm.create({ data: { id: `${eventId}_form`, eventId, createdByUserId: userId, name: definition.title, slug: formSlug, status: RegistrationFormStatus.PUBLISHED,
    versions: { create: { id: versionId, createdByUserId: userId, versionNumber: 1, status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date(), definition } } } });
  await prisma.merchandiseCatalog.create({ data: { eventId, isEnabled: true, status: "APPROVED" } });
  const variants = { large: `${eventId}_vl`, last: `${eventId}_vlast` };
  const availability = (priceCents: number, tracked: number | null) => ({ create: { versionNumber: 1, priceCents, taxTreatment: "TAXABLE" as const, feePolicy: "ABSORBED_BY_EVENT" as const, inventoryPolicy: tracked === null ? "UNLIMITED" as const : "TRACKED" as const, inventoryQuantity: tracked, createdByUserId: userId, maxQuantity: 5 } });
  await prisma.merchandiseProduct.create({ data: { id: `${eventId}_p1`, eventId, name: "Camp Shirt", position: 0, variants: { create: [
    { id: variants.large, label: "Large", position: 0, availability: availability(3000, null) },
    { id: variants.last, label: "Last one", position: 1, availability: availability(1000, 1) },
  ] } } });
  return { eventId, slug, versionId, variants };
}
type Fixture = Awaited<ReturnType<typeof makeEvent>>;

async function register(fixture: Fixture, tag: string, merchandise?: Array<{ variantId: string; quantity: number }>) {
  const submitted = await submitPublicRegistration(fixture.slug, formSlug, { versionId: fixture.versionId, idempotencyKey: randomUUID(), responses: { first_name: tag, last_name: surname, email: `${P}.${tag}@example.test`, registration_type: "Adult" }, website: "", ...(merchandise ? { merchandise } : {}) } as PublicRegistrationInput);
  const registration = await prisma.registration.findFirstOrThrow({ where: { eventId: fixture.eventId, confirmationCode: submitted.confirmationCode } });
  return { kind: "attendee-account" as const, registrationId: registration.id, eventId: fixture.eventId };
}

let charges = 0;
/** A fake Square that, like the real one, answers a repeated idempotency key with the same payment. */
function fakeSquare(status = "COMPLETED") {
  const byKey = new Map<string, string>();
  const calls: Array<{ referenceId: string; amountCents: number; note: string; id: string }> = [];
  const create = async (_configuration: unknown, input: { idempotencyKey: string; referenceId: string; amountCents: number; note: string }) => {
    let id = byKey.get(input.idempotencyKey);
    if (!id) {
      id = `${P}_sq_${++charges}`;
      byKey.set(input.idempotencyKey, id);
      calls.push({ referenceId: input.referenceId, amountCents: input.amountCents, note: input.note, id });
    }
    return { id, status, amountCents: input.amountCents, currency: "USD", createdAt: null, updatedAt: null };
  };
  return { create, calls };
}

function webhook(payment: { id: string; referenceId: string; amountCents: number }, status = "COMPLETED", eventKey: string = randomUUID()) {
  return processSquareWebhook({
    providerEventId: `${P}_${eventKey}`, eventType: "payment.updated", occurredAt: new Date(), kind: "PAYMENT",
    payment: { id: payment.id, status, amount_money: { amount: payment.amountCents, currency: "USD" }, reference_id: payment.referenceId, location_id: "SYNTHETIC_LOCATION" },
  }, "synthetic-hash", { configuration });
}

const options = (square: ReturnType<typeof fakeSquare>, now?: Date) => ({ configuration, createPayment: square.create, ...(now ? { now } : {}) });
const buy = (lines: Array<{ variantId: string; quantity: number }>, expectedTotalCents: number, key: string = randomUUID()) => ({ action: "pay" as const, idempotencyKey: key, sourceId: "synthetic-source", expectedTotalCents, lines });
const uncertain = async (): Promise<never> => { throw new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "Synthetic timeout.", true); };
const declined = async (): Promise<never> => { throw new SquareAdapterError("SQUARE_REQUEST_REJECTED", "Synthetic decline.", false, "CARD_DECLINED"); };
const ordersOf = (registrationId: string) => prisma.merchandiseOrder.findMany({ where: { registrationId }, orderBy: { createdAt: "asc" }, include: { cardPayments: true } });

async function cleanup() {
  const registrationIds = (await prisma.registration.findMany({ where: { eventId: { startsWith: `${P}_` } }, select: { id: true } })).map((row) => row.id);
  await prisma.messageOutbox.deleteMany({ where: { registrationId: { in: registrationIds } } });
  await prisma.squareWebhookEvent.deleteMany({ where: { providerEventId: { startsWith: `${P}_` } } });
  await prisma.event.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  await prisma.person.deleteMany({ where: { lastName: surname } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: userId }, { eventId: { startsWith: `${P}_` } }] } });
  await prisma.user.deleteMany({ where: { id: userId } });
}

async function main() {
  await cleanup();
  await prisma.user.create({ data: { id: userId, email: `${P}.actor@example.test`, displayName: "Merch Card Actor" } });
  const main = await makeEvent("main");
  const buyer = await register(main, "buyer");
  const other = await register(main, "other");
  const one = [{ variantId: main.variants.large, quantity: 1 }];

  // Off by default.
  assert((await getMerchandiseCardView(buyer, { configuration })).available === false, "nothing is offered until card payment is turned on");
  await refused(payForMerchandise(buyer, buy(one, 3000), options(fakeSquare())), "MERCHANDISE_UNAVAILABLE", "buying is refused while off");
  await setCatalogOnlinePayment(main.eventId, userId, true);
  const view = await getMerchandiseCardView(buyer, { configuration });
  assert(view.available && view.offer && view.orders.length === 0, "turned on, the registrant is offered merchandise");
  assert((await quoteMerchandisePurchase(buyer, one, { configuration })).totalCents === 3000, "the server quotes the cart");
  assert((await ordersOf(buyer.registrationId)).length === 0, "a quote holds and saves nothing");

  // A stale quote saves nothing.
  await refused(payForMerchandise(buyer, buy(one, 2500), options(fakeSquare())), "PRICE_CHANGED", "a stale total is refused");
  assert((await ordersOf(buyer.registrationId)).length === 0, "a stale quote holds nothing");

  // Pay-later registration buys merchandise; a double submit charges once.
  const square = fakeSquare();
  const request = buy(one, 3000);
  const [first, second] = await Promise.all([payForMerchandise(buyer, request, options(square)), payForMerchandise(buyer, request, options(square))]);
  assert(first.status === "SUCCEEDED" && second.status === "SUCCEEDED" && square.calls.length === 1, "a double submit charges once");
  assert((await payForMerchandise(buyer, request, options(square))).status === "SUCCEEDED" && square.calls.length === 1, "a replay after success charges nothing");
  let orders = await ordersOf(buyer.registrationId);
  assert(orders.length === 1 && orders[0]!.status === "PAID" && orders[0]!.totalCents === 3000 && orders[0]!.paymentMethod === "CARD_REFERENCE" && orders[0]!.receiptNumber === "M-0001", "one paid order with one receipt number");
  assert(squareConfirmationCodeCandidates({ note: square.calls[0]!.note }).length === 0, "the Square note names no confirmation code");

  // Duplicate and late webhooks change nothing; the registration is untouched.
  await webhook(square.calls[0]!, "COMPLETED", "w1");
  await webhook(square.calls[0]!, "COMPLETED", "w1");
  await webhook(square.calls[0]!, "PENDING", "w2");
  orders = await ordersOf(buyer.registrationId);
  assert(orders[0]!.receiptNumber === "M-0001" && orders[0]!.cardPayments[0]!.status === "SUCCEEDED" && !orders[0]!.cardPayments[0]!.needsReviewReason, "webhooks after the answer complete nothing twice");
  assert(await prisma.auditLog.count({ where: { eventId: main.eventId, action: "MERCHANDISE_ORDER_PAID_ONLINE" } }) === 1, "one paid audit entry");
  assert(await prisma.payment.count({ where: { eventId: main.eventId } }) === 0, "no registration payment row is made");
  assert(Number((await prisma.registration.findUniqueOrThrow({ where: { id: buyer.registrationId } })).totalAmount) === 100, "the registration total is unchanged");

  // Cross-registration: another registration's order id, or key, is refused.
  await refused(payForMerchandise(other, { action: "pay", idempotencyKey: randomUUID(), sourceId: "s", expectedTotalCents: 3000, orderId: orders[0]!.id }, options(square)), "ORDER_NOT_FOUND", "another registration's order is not found");
  await refused(payForMerchandise(other, request, options(square)), "PAYMENT_IDEMPOTENCY_CONFLICT", "another registration's payment key is refused");
  const otherView = await getMerchandiseCardView(other, { configuration });
  assert(otherView.available && otherView.orders.length === 0, "another registration sees none of these orders");

  // A declined card releases the last item.
  const last = [{ variantId: main.variants.last, quantity: 1 }];
  await refused(payForMerchandise(buyer, buy(last, 1000), { configuration, createPayment: declined }), "PAYMENT_DECLINED", "a decline is reported");
  orders = await ordersOf(buyer.registrationId);
  assert(orders[1]!.status === "CANCELLED" && orders[1]!.cardPayments[0]!.status === "FAILED", "a declined purchase is cancelled");

  // An unconfirmed request holds the item; a second buyer cannot take it.
  const lostKey = randomUUID();
  await refused(payForMerchandise(buyer, buy(last, 1000, lostKey), { configuration, createPayment: uncertain }), "PAYMENT_RESULT_UNCERTAIN", "a timeout is uncertain");
  await refused(payForMerchandise(buyer, buy(one, 3000), options(fakeSquare())), "PAYMENT_IN_PROGRESS", "one merchandise payment at a time");
  const soldOut = await payForMerchandise(other, buy(last, 1000), options(fakeSquare())).then(() => null, (error: unknown) => error as Error);
  assert(soldOut?.message.includes("sold out"), "a held item is sold out to others");
  orders = await ordersOf(buyer.registrationId);
  const held = orders.find((order) => order.status === "PENDING")!;
  await refused(applyMerchandiseOrderAction(main.eventId, held.id, userId, merchandiseOrderActionSchema.parse({ action: "MARK_PAID", method: "CASH", clientRequestId: randomUUID() })), "ORDER_NOT_ACTIONABLE", "staff cannot collect while a card payment is confirming");

  // After the hold, it is released; then a delayed success takes it back.
  const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
  await getMerchandiseCardView(buyer, { configuration, now: later });
  const released = await prisma.merchandiseOrder.findUniqueOrThrow({ where: { id: held.id }, include: { cardPayments: true } });
  assert(released.status === "CANCELLED" && released.cardPayments[0]!.status === "CANCELED", "an unconfirmed purchase is released after the hold");
  await webhook({ id: `${P}_delayed`, referenceId: released.cardPayments[0]!.id, amountCents: 1000 });
  const restored = await prisma.merchandiseOrder.findUniqueOrThrow({ where: { id: held.id }, include: { cardPayments: true } });
  assert(restored.status === "PAID" && !restored.cardPayments[0]!.needsReviewReason, "a delayed success restores the order while stock remains");

  // The same, but someone else bought it meanwhile: flagged for staff, never oversold.
  const second147 = await makeEvent("late");
  await setCatalogOnlinePayment(second147.eventId, userId, true);
  const slow = await register(second147, "slow");
  const fast = await register(second147, "fast");
  const lateLast = [{ variantId: second147.variants.last, quantity: 1 }];
  await refused(payForMerchandise(slow, buy(lateLast, 1000), { configuration, createPayment: uncertain }), "PAYMENT_RESULT_UNCERTAIN", "a timeout is uncertain");
  assert((await payForMerchandise(fast, buy(lateLast, 1000), options(fakeSquare(), later))).status === "SUCCEEDED", "the released item can be bought");
  const slowOrder = (await ordersOf(slow.registrationId))[0]!;
  await webhook({ id: `${P}_toolate`, referenceId: slowOrder.cardPayments[0]!.id, amountCents: 1000 });
  const flagged = await prisma.merchandiseOrder.findUniqueOrThrow({ where: { id: slowOrder.id }, include: { cardPayments: true } });
  assert(flagged.status === "CANCELLED" && flagged.cardPayments[0]!.needsReviewReason === "OUT_OF_STOCK", "a success for sold items is flagged");

  // Webhook before the direct answer; and a pay-later registration paying an order made with the registration.
  const ordered = await register(main, "ordered", one);
  const registrationOrder = (await ordersOf(ordered.registrationId))[0]!;
  const payOrder = (key: string = randomUUID()) => ({ action: "pay" as const, idempotencyKey: key, sourceId: "s", expectedTotalCents: 3000, orderId: registrationOrder.id });
  await refused(payForMerchandise(ordered, payOrder(), { configuration, createPayment: declined }), "PAYMENT_DECLINED", "a decline is reported");
  assert((await ordersOf(ordered.registrationId))[0]!.status === "PENDING", "a failed card never cancels an order made with the registration");
  const early = fakeSquare();
  const answered = await payForMerchandise(ordered, payOrder(), { configuration, createPayment: async (config, input) => {
    const result = await early.create(config, input);
    await webhook(early.calls[0]!);
    return result;
  } });
  const completed = (await ordersOf(ordered.registrationId))[0]!;
  assert(answered.status === "SUCCEEDED" && completed.status === "PAID" && !completed.cardPayments.some((payment) => payment.needsReviewReason), "a webhook that beats the answer completes the order once");
  await refused(payForMerchandise(ordered, payOrder(), options(early)), "ORDER_ALREADY_PAID", "a paid order cannot be paid again");

  await verifyFollowUps();

  // Closing sales turns card payment back off.
  await prisma.merchandiseCatalog.update({ where: { eventId: main.eventId }, data: { onlinePaymentEnabled: false } });
  assert((await getMerchandiseCardView(buyer, { configuration })).available === false, "off again hides everything");

  console.log("PASS: merchandise card payments verified.");
}

/** What Square's payment listing would report for these, as reconciliation reads it. */
async function reconcile(payments: Array<{ id: string; referenceId: string; amountCents: number }>) {
  const body = { payments: payments.map((payment) => ({ id: payment.id, status: "COMPLETED", amount_money: { amount: payment.amountCents, currency: "USD" }, reference_id: payment.referenceId, location_id: "SYNTHETIC_LOCATION", created_at: new Date().toISOString() })) };
  const report = await collectSquareReconciliationReport(prisma, configuration, { beginTime: new Date(Date.now() - 60_000).toISOString() }, async () => new Response(JSON.stringify(body), { status: 200 }));
  return new Map(report.findings.map((finding) => [finding.providerPaymentId, finding.code]));
}

async function verifyFollowUps() {
  const fixture = await makeEvent("more");
  const { eventId, variants } = fixture;
  await setCatalogOnlinePayment(eventId, userId, true);
  const large = [{ variantId: variants.large, quantity: 1 }];
  const last = [{ variantId: variants.last, quantity: 1 }];
  const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const orderWith = async (registrationId: string) => (await ordersOf(registrationId))[0]!;
  const hold = async (buyer: Awaited<ReturnType<typeof register>>, lines: typeof large, total: number) => {
    const key = randomUUID();
    await refused(payForMerchandise(buyer, buy(lines, total, key), { configuration, createPayment: uncertain }), "PAYMENT_RESULT_UNCERTAIN", "a timeout is uncertain");
    return key;
  };

  // Artwork of an item on sale, with its alt text and the sales cutoff.
  const cutoff = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await prisma.eventAsset.create({ data: { id: `${eventId}_art`, eventId, displayName: "shirt.png", contentType: "image/png", byteSize: 10, checksum: "synthetic", storageKey: `${eventId}/shirt.png` } });
  await prisma.merchandiseProduct.update({ where: { id: `${eventId}_p1` }, data: { artworkAssetId: `${eventId}_art`, artworkAltText: "Synthetic camp shirt" } });
  await prisma.merchandiseVariantAvailability.updateMany({ where: { variantId: variants.large }, data: { salesEndsAt: cutoff } });
  const lost = await register(fixture, "lost");
  const view = await getMerchandiseCardView(lost, { configuration });
  const product = view.available ? view.offer?.products[0] : undefined;
  assert(product?.image?.altText === "Synthetic camp shirt" && product.image.url.includes(`/assets/${eventId}_art`), "artwork and alt text are offered");
  assert(product.variants.find((variant) => variant.id === variants.large)?.salesEndsAt === cutoff.toISOString(), "the sales cutoff is offered");
  assert(await findPublishedEventAsset(fixture.slug, `${eventId}_art`), "the public route serves the artwork of an item on sale");

  // Square completed it, this site never heard: not "recorded", and replaying the webhook fixes it.
  await hold(lost, large, 3000);
  const lostPayment = { id: `${P}_lost`, referenceId: (await orderWith(lost.registrationId)).cardPayments[0]!.id, amountCents: 3000 };
  assert((await reconcile([lostPayment])).get(lostPayment.id) === "MERCHANDISE_APPLICABLE", "a lost webhook is actionable");
  await getMerchandiseCardView(lost, { configuration, now: later });
  assert((await reconcile([lostPayment])).get(lostPayment.id) === "MERCHANDISE_APPLICABLE", "still actionable after the local row was cancelled");
  await webhook(lostPayment);
  assert((await reconcile([lostPayment])).get(lostPayment.id) === "RECORDED", "recorded once applied");

  // A second Square payment for the same row is flagged only when it succeeds.
  const extra = { ...lostPayment, id: `${P}_extra` };
  await webhook(extra, "FAILED");
  assert(!(await orderWith(lost.registrationId)).cardPayments[0]!.needsReviewReason, "a failed second payment is not flagged");
  assert((await reconcile([extra])).get(extra.id) === "MERCHANDISE_SECOND_PAYMENT", "a second payment is not reported as recorded");
  await webhook(extra, "COMPLETED");
  assert((await orderWith(lost.registrationId)).cardPayments[0]!.needsReviewReason === "SECOND_PAYMENT", "a successful second payment is flagged");

  // Late success after release, when the buyer had bought again.
  const twice = await register(fixture, "twice");
  await hold(twice, large, 3000);
  const firstRow = (await orderWith(twice.registrationId)).cardPayments[0]!;
  assert((await payForMerchandise(twice, buy(large, 3000), options(fakeSquare(), later))).status === "SUCCEEDED", "buys again after the hold");
  await webhook({ id: `${P}_dup`, referenceId: firstRow.id, amountCents: 3000 });
  const firstAfter = await prisma.merchandiseCardPayment.findUniqueOrThrow({ where: { id: firstRow.id } });
  assert(firstAfter.status === "SUCCEEDED" && firstAfter.needsReviewReason === "POSSIBLE_DUPLICATE", "the late success is flagged as a possible duplicate");
  assert((await reconcile([{ id: `${P}_dup`, referenceId: firstRow.id, amountCents: 3000 }])).get(`${P}_dup`) === "MERCHANDISE_NEEDS_REVIEW", "a flagged payment is not reported as plain recorded");

  await verifyGivenUpRetries(fixture);

  // Switched off, or cancelled, before the retry: no charge is sent and the row waits for the webhook.
  for (const [tag, change, undo] of [
    ["switched", () => setCatalogOnlinePayment(eventId, userId, false), () => setCatalogOnlinePayment(eventId, userId, true)],
    ["cancelled", null, null],
  ] as const) {
    const buyer = await register(fixture, tag);
    const key = await hold(buyer, large, 3000);
    if (change) await change();
    else await prisma.registration.update({ where: { id: buyer.registrationId }, data: { status: "CANCELLED" } });
    const square = fakeSquare();
    const retried = await payForMerchandise(buyer, buy(large, 3000, key), options(square));
    assert(retried.status === "PENDING" && square.calls.length === 0, `${tag}: a retry sends no charge`);
    assert((await orderWith(buyer.registrationId)).cardPayments[0]!.status === "PROCESSING", `${tag}: the row is left for the webhook`);
    if (undo) await undo();
  }

  // An abandoned hold is given up by a new registration's order, and by the sweep.
  const age = (registrationId: string) => prisma.merchandiseCardPayment.updateMany({ where: { order: { registrationId } }, data: { lastRequestedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
  const abandoned = await register(fixture, "abandoned");
  await hold(abandoned, last, 1000);
  await age(abandoned.registrationId);
  const next = await register(fixture, "next", last);
  assert((await orderWith(next.registrationId)).status === "PENDING" && (await orderWith(abandoned.registrationId)).status === "CANCELLED", "a new registration takes an abandoned item");
  const swept = await register(fixture, "swept");
  await hold(swept, large, 3000);
  await age(swept.registrationId);
  await sweepStaleMerchandisePayments();
  assert((await orderWith(swept.registrationId)).status === "CANCELLED", "the sweep releases an abandoned hold");
}

/** A retry after the hold asks Square about the first request before anything is said, and never charges. */
async function verifyGivenUpRetries(fixture: Fixture) {
  const large = [{ variantId: fixture.variants.large, quantity: 1 }];
  const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const listing = (rows: (referenceId: string) => Array<Record<string, unknown>>, referenceId: string) => async () => ({
    payments: rows(referenceId) as never, cursor: null,
  });
  for (const tag of ["absent", "unreachable", "taken"] as const) {
    const buyer = await register(fixture, tag);
    const key = randomUUID();
    await refused(payForMerchandise(buyer, buy(large, 3000, key), { configuration, createPayment: uncertain }), "PAYMENT_RESULT_UNCERTAIN", "a timeout is uncertain");
    const row = (await ordersOf(buyer.registrationId))[0]!.cardPayments[0]!;
    const square = fakeSquare();
    const retry = (listPayments: NonNullable<Parameters<typeof payForMerchandise>[2]>["listPayments"]) => payForMerchandise(buyer, buy(large, 3000, key), { ...options(square, later), listPayments });
    if (tag === "absent") {
      await refused(retry(listing(() => [], row.id)), "PAYMENT_NOT_CONFIRMED", "a payment Square does not show is not invited again");
      assert((await ordersOf(buyer.registrationId))[0]!.status === "CANCELLED", "the release is kept");
    } else if (tag === "unreachable") {
      await refused(retry(async () => { throw new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "Synthetic timeout.", true); }), "PAYMENT_RESULT_UNCERTAIN", "an unanswered lookup stays uncertain");
    } else {
      const result = await retry(listing((referenceId) => [{ id: `${P}_found`, referenceId, status: "COMPLETED", amountCents: 3000, currency: "USD" }], row.id));
      assert(result.status === "SUCCEEDED", "a payment Square holds is reported");
      assert((await ordersOf(buyer.registrationId))[0]!.status === "PAID", "and recorded on the order");
    }
    assert(square.calls.length === 0, `${tag}: no charge is sent`);
  }
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(async () => { await cleanup(); await prisma.$disconnect(); });
