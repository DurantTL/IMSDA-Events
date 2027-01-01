/**
 * Real-database check of merchandise on an individual public registration (#146): a catalog that is off or not approved
 * offers nothing, an approved one is offered with sold-out sizes marked and no stock counts, merchandise becomes its own
 * PENDING order linked to the registration (no fee, no tax, not in the registration total), a replayed submission
 * returns the same order, a sold-out size refuses the whole submission, a waitlisted registration orders nothing, two
 * registrations racing for the last tracked item leave exactly one order, and the staff list is scoped to its event.
 * Staff actions (#148): mark paid (cash, check, Square reference), comp and cancel, sequential receipt numbers that
 * stay unique under a race, a retry that changes nothing twice, one winner for two clicks at once, a paid order that
 * cannot be cancelled, a comped order that counts for pickup, and an order id from another event.
 * Synthetic data only.
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { PrismaClient, RegistrationFormStatus } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";
import { futureEventWindow } from "./support/fixture-dates";
import { registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { getPublicRegistrationExperience, PublicRegistrationError, submitPublicRegistration } from "@/modules/forms/public-repository";
import type { PublicRegistrationInput } from "@/modules/forms/public-domain";
import { listMerchandiseOrders } from "@/modules/merchandise/order-list";
import { applyMerchandiseOrderAction, changeMerchandiseOrderSize, MerchandiseOrderActionError } from "@/modules/merchandise/order-actions";
import { merchandiseOrderActionSchema, merchandiseSizeChangeSchema } from "@/modules/merchandise/order-actions-domain";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-registration-merchandise-synthetic-key-not-a-secret");

const prisma = new PrismaClient();
const P = `merch146_${randomUUID().slice(0, 8)}`;
const userId = `${P}_user`;
const surname = `Merch${P}`;
const formSlug = `${P}-form`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}
async function caught(promise: Promise<unknown>) {
  return promise.then(() => null, (error: unknown) => error);
}

const definition = registrationFormDefinitionSchema.parse({
  title: "Merchandise verification", description: "Synthetic.", confirmationMessage: "Received.",
  sections: [{ id: "contact", title: "Contact", description: "", fields: [
    { id: "f_first", key: "first_name", label: "First name", helpText: "", type: "TEXT", scope: "REGISTRATION", required: true, options: [] },
    { id: "f_last", key: "last_name", label: "Last name", helpText: "", type: "TEXT", scope: "REGISTRATION", required: true, options: [] },
    { id: "f_email", key: "email", label: "Email", helpText: "", type: "EMAIL", scope: "REGISTRATION", required: true, options: [] },
    { id: "f_type", key: "registration_type", label: "Registration type", helpText: "", type: "SELECT", scope: "REGISTRATION", required: true, options: ["Adult", "Youth"], choicePricesCents: { Adult: 10000, Youth: 5000 } },
  ] }],
});

type Fixture = { eventId: string; slug: string; versionId: string; variants: { medium: string; large: string; cap: string } };

async function makeEvent(name: string, options: { capacity?: number; waitlist?: boolean; catalog?: "APPROVED" | "DRAFT" | "NONE" } = {}): Promise<Fixture> {
  const eventId = `${P}_${name}`;
  const slug = `${eventId}-slug`;
  await prisma.event.create({ data: { id: eventId, slug, name: `Merch ${name}`, ...futureEventWindow(), timezone: "America/Chicago", location: "Synthetic venue", capacity: options.capacity ?? 100, waitlistEnabled: options.waitlist ?? false, isPublished: true } });
  const versionId = `${eventId}_v1`;
  await prisma.registrationForm.create({ data: { id: `${eventId}_form`, eventId, createdByUserId: userId, name: definition.title, slug: formSlug, status: RegistrationFormStatus.PUBLISHED,
    versions: { create: { id: versionId, createdByUserId: userId, versionNumber: 1, status: RegistrationFormStatus.PUBLISHED, publishedAt: new Date(), definition } } } });
  const variants = { medium: `${eventId}_vm`, large: `${eventId}_vl`, cap: `${eventId}_vc` };
  const catalogStatus = options.catalog ?? "APPROVED";
  if (catalogStatus !== "NONE") {
    // A human approves a catalog; this script writes the status directly the way a human would.
    await prisma.merchandiseCatalog.create({ data: { eventId, isEnabled: true, status: catalogStatus } });
    const avail = (priceCents: number, tracked: number | null) => ({ create: { versionNumber: 1, priceCents, taxTreatment: "TAXABLE" as const, feePolicy: "PASSED_TO_BUYER" as const, inventoryPolicy: tracked === null ? "UNLIMITED" as const : "TRACKED" as const, inventoryQuantity: tracked, createdByUserId: userId, maxQuantity: 5 } });
    await prisma.merchandiseProduct.create({ data: { id: `${eventId}_p1`, eventId, name: "Camp Shirt", description: "Synthetic shirt", position: 0, variants: { create: [
      { id: variants.medium, label: "Medium", position: 0, availability: avail(2500, 1) },
      { id: variants.large, label: "Large", position: 1, availability: avail(3000, null) },
    ] } } });
    await prisma.merchandiseProduct.create({ data: { id: `${eventId}_p2`, eventId, name: "Camp Mug", position: 1, variants: { create: [
      { id: variants.cap, label: "One size", position: 0, availability: avail(1000, 1) },
    ] } } });
  }
  return { eventId, slug, versionId, variants };
}

const emailFor = (tag: string) => `${P}.${tag}@example.test`;
function input(fixture: Fixture, tag: string, merchandise?: Array<{ variantId: string; quantity: number; shownUnitPriceCents?: number }>, idempotencyKey = randomUUID()): PublicRegistrationInput {
  return { versionId: fixture.versionId, idempotencyKey, responses: { first_name: tag, last_name: surname, email: emailFor(tag), registration_type: "Adult" }, website: "", ...(merchandise ? { merchandise } : {}) } as PublicRegistrationInput;
}

async function cleanup() {
  const registrationIds = (await prisma.registration.findMany({ where: { eventId: { startsWith: `${P}_` } }, select: { id: true } })).map((row) => row.id);
  await prisma.messageOutbox.deleteMany({ where: { registrationId: { in: registrationIds } } });
  await prisma.event.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  await prisma.person.deleteMany({ where: { lastName: surname } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: userId }, { eventId: { startsWith: `${P}_` } }] } });
  await prisma.user.deleteMany({ where: { id: userId } });
}

async function main() {
  await cleanup();
  await prisma.user.create({ data: { id: userId, email: `${P}.actor@example.test`, displayName: "Merch Verification Actor" } });

  // Off by default: no catalog, and a catalog that is not approved, offer nothing.
  const none = await makeEvent("none", { catalog: "NONE" });
  assert((await getPublicRegistrationExperience(none.slug, formSlug))?.merchandise === null, "an event with no catalog offers no merchandise");
  const draft = await makeEvent("draft", { catalog: "DRAFT" });
  assert((await getPublicRegistrationExperience(draft.slug, formSlug))?.merchandise === null, "a draft catalog offers no merchandise");
  const refusedDraft = await caught(submitPublicRegistration(draft.slug, formSlug, input(draft, "draft", [{ variantId: draft.variants.large, quantity: 1 }])));
  assert(refusedDraft instanceof PublicRegistrationError && refusedDraft.issues[0]?.key === "merchandise", "merchandise from a draft catalog is refused");
  assert(await prisma.registration.count({ where: { eventId: draft.eventId } }) === 0, "a refused merchandise order leaves no registration");

  // An approved catalog is offered, with no stock counts.
  const main = await makeEvent("main");
  const offer = (await getPublicRegistrationExperience(main.slug, formSlug))?.merchandise;
  assert(offer && offer.products.length === 2, "an approved catalog is offered");
  assert(!JSON.stringify(offer).toLowerCase().includes("inventory"), "the offer carries no stock counts");

  // A registration without merchandise is unchanged and has no order.
  const plain = await submitPublicRegistration(main.slug, formSlug, input(main, "plain"));
  assert(plain.totalCents === 10000 && !plain.merchandise, "a plain registration has no merchandise");
  assert(await prisma.merchandiseOrder.count({ where: { eventId: main.eventId } }) === 0, "a plain registration makes no order");

  // With merchandise: a separate pending order, not part of the registration total.
  const key = randomUUID();
  const lines = [{ variantId: main.variants.medium, quantity: 1 }, { variantId: main.variants.large, quantity: 2 }];
  const withMerch = await submitPublicRegistration(main.slug, formSlug, input(main, "buyer", lines, key));
  assert(withMerch.totalCents === 10000, "the registration total is unchanged by merchandise");
  assert(withMerch.merchandise?.totalCents === 8500 && withMerch.merchandise.lines.length === 2, "the confirmation shows the merchandise order");
  const registration = await prisma.registration.findFirstOrThrow({ where: { eventId: main.eventId, confirmationCode: withMerch.confirmationCode } });
  assert(Number(registration.totalAmount) === 100, "the stored registration total is unchanged by merchandise");
  const order = await prisma.merchandiseOrder.findFirstOrThrow({ where: { registrationId: registration.id }, include: { lines: true } });
  assert(order.status === "PENDING" && order.paymentMethod === null, "the order is pending and unpaid");
  assert(order.clientRequestId === `registration:${registration.id}`, "the order carries the registration request id");
  assert(order.subtotalCents === 8500 && order.feeCents === 0 && order.taxCents === 0 && order.totalCents === 8500, "the order has no fee and no tax");
  assert(order.lines.length === 2 && order.lines.every((line) => line.eventId === main.eventId && line.availabilityId), "the order lines are snapshots of persisted terms");
  assert(JSON.stringify(order.purchaserSnapshot).includes(withMerch.confirmationCode), "the purchaser snapshot carries the confirmation code");

  // A replay returns the same order and makes no second one.
  const replay = await submitPublicRegistration(main.slug, formSlug, input(main, "buyer", lines, key));
  assert(replay.confirmationCode === withMerch.confirmationCode && replay.merchandise?.totalCents === 8500, "a replay shows the same merchandise order");
  assert(await prisma.merchandiseOrder.count({ where: { registrationId: registration.id } }) === 1, "a replay makes no second order");
  assert(await caught(submitPublicRegistration(main.slug, formSlug, input(main, "buyer", [{ variantId: main.variants.large, quantity: 1 }], key))) instanceof PublicRegistrationError, "the same key with different merchandise is a conflict");

  // The last medium shirt is gone: marked sold out, and a new order for it is refused whole.
  const after = (await getPublicRegistrationExperience(main.slug, formSlug))?.merchandise;
  assert(after?.products[0]?.variants.find((v) => v.label === "Medium")?.soldOut === true, "a sold-out size is marked");
  const soldOut = await caught(submitPublicRegistration(main.slug, formSlug, input(main, "toolate", [{ variantId: main.variants.medium, quantity: 1 }])));
  assert(soldOut instanceof PublicRegistrationError && soldOut.code === "INVALID_SUBMISSION" && soldOut.issues[0]?.key === "merchandise" && soldOut.message.includes("sold out"), "a sold-out size is refused plainly");
  assert(await prisma.registration.count({ where: { eventId: main.eventId, accountHolderPerson: { normalizedEmail: emailFor("toolate") } } }) === 0, "a refused submission leaves no registration");
  const unknown = await caught(submitPublicRegistration(main.slug, formSlug, input(main, "unknown", [{ variantId: "not-a-variant", quantity: 1 }])));
  assert(unknown instanceof PublicRegistrationError && unknown.issues[0]?.key === "merchandise", "an unknown variant is refused");

  // Two registrations racing for the last tracked mug: exactly one order.
  const race = await Promise.all(["racer1", "racer2"].map((tag) => caught(submitPublicRegistration(main.slug, formSlug, input(main, tag, [{ variantId: main.variants.cap, quantity: 1 }])))));
  assert(race.filter((result) => result === null).length === 1 && race.filter((result) => result instanceof PublicRegistrationError).length === 1, `exactly one racer wins the last mug (${race.map((r) => (r ? String((r as Error).message) : "ok")).join(" | ")})`);
  assert(await prisma.merchandiseOrderLine.count({ where: { variantId: main.variants.cap } }) === 1, "one order line exists for the last mug");

  // A cancelled order frees its stock.
  await prisma.merchandiseOrder.updateMany({ where: { registrationId: registration.id }, data: { status: "CANCELLED" } });
  assert((await getPublicRegistrationExperience(main.slug, formSlug))?.merchandise?.products[0]?.variants.find((v) => v.label === "Medium")?.soldOut === false, "a cancelled order frees its stock");

  // A cancelled registration's pending order no longer holds stock, but stays on the staff list, marked and not counted.
  await prisma.merchandiseOrder.updateMany({ where: { registrationId: registration.id }, data: { status: "PENDING" } });
  assert((await getPublicRegistrationExperience(main.slug, formSlug))?.merchandise?.products[0]?.variants.find((v) => v.label === "Medium")?.soldOut === true, "a pending order holds the last medium again");
  await prisma.registration.update({ where: { id: registration.id }, data: { status: "CANCELLED" } });
  assert((await getPublicRegistrationExperience(main.slug, formSlug))?.merchandise?.products[0]?.variants.find((v) => v.label === "Medium")?.soldOut === false, "a cancelled registration releases its order's stock");
  const cancelledList = await listMerchandiseOrders(main.eventId);
  assert(cancelledList.orders.some((o) => o.id === order.id && !o.registrationActive), "the order stays listed, marked as having a cancelled registration");
  assert(!cancelledList.totals.some((row) => row.variantLabel === "Large" && row.quantity >= 2), "its units are left out of the totals");
  const stale = await caught(submitPublicRegistration(main.slug, formSlug, input(main, "stale", [{ variantId: main.variants.large, quantity: 1, shownUnitPriceCents: 100 }])));
  assert(stale instanceof PublicRegistrationError && stale.message.includes("price of Camp Shirt Large changed to $30.00") && stale.issues[0]?.merchandise?.currentUnitPriceCents === 3000 && stale.issues[0].merchandise.variantId === main.variants.large, "a stale shown price is refused");
  assert((await caught(submitPublicRegistration(main.slug, formSlug, input(main, "toomany", [{ variantId: main.variants.large, quantity: 6 }])))) instanceof PublicRegistrationError, "a quantity over the maximum is refused");

  // A waitlisted registration orders nothing, and says so.
  const waitEvent = await makeEvent("wait", { capacity: 1, waitlist: true });
  await submitPublicRegistration(waitEvent.slug, formSlug, input(waitEvent, "first"));
  const waitlisted = await submitPublicRegistration(waitEvent.slug, formSlug, input(waitEvent, "second", [{ variantId: waitEvent.variants.large, quantity: 1 }]));
  assert(waitlisted.registrationStatus === "WAITLISTED" && !waitlisted.merchandise && waitlisted.message.includes("merchandise was not ordered"), "a waitlisted registration orders no merchandise and says so");
  assert(await prisma.merchandiseOrder.count({ where: { eventId: waitEvent.eventId } }) === 0, "a waitlisted registration makes no order");

  // The staff list is scoped to its event.
  const list = await listMerchandiseOrders(main.eventId);
  assert(list.orders.length === 2 && list.orders.every((o) => o.confirmationCode), "the staff list shows this event's orders");
  assert(list.totals.every((row) => row.variantLabel !== "Medium"), "a cancelled registration's order is left out of the totals");
  assert((await listMerchandiseOrders(waitEvent.eventId)).orders.length === 0, "another event's list is separate");

  // Staff actions (#148).
  const act = (eventId: string, orderId: string, body: Record<string, unknown>) => applyMerchandiseOrderAction(eventId, orderId, userId, merchandiseOrderActionSchema.parse({ clientRequestId: randomUUID(), ...body }));
  const staffOrder = (eventId: string, tag: string, variantId: string, quantity = 1) => prisma.merchandiseOrder.create({ data: {
    eventId, clientRequestId: `staff:${P}:${tag}`, requestFingerprint: tag, purchaserSnapshot: { name: `Staff ${tag}` }, status: "PENDING", subtotalCents: 3000 * quantity, totalCents: 3000 * quantity,
    lines: { create: [{ eventId, productId: `${eventId}_p1`, productNameSnapshot: "Camp Shirt", variantId, variantLabelSnapshot: "Large", unitPriceCentsSnapshot: 3000, quantity, taxTreatmentSnapshot: "TAXABLE", feePolicySnapshot: "PASSED_TO_BUYER", lineTotalCents: 3000 * quantity }] },
  } });
  await prisma.registration.update({ where: { id: registration.id }, data: { status: "CONFIRMED" } });
  const payKey = randomUUID();
  const paid = await act(main.eventId, order.id, { action: "MARK_PAID", method: "CHECK", reference: "1042", clientRequestId: payKey });
  assert(paid.order.status === "PAID" && paid.order.receiptNumber === "M-0001" && paid.order.paymentReference === "1042", "mark paid records the check and the first receipt number");
  const paidRow = await prisma.merchandiseOrder.findUniqueOrThrow({ where: { id: order.id } });
  assert(paidRow.paidAt !== null && paidRow.paymentMethod === "CHECK", "mark paid stores the method and time");
  const receipts = await prisma.messageOutbox.findMany({ where: { registrationId: registration.id, templateKey: "MERCHANDISE_RECEIPT" } });
  assert(receipts.length === 1 && receipts[0]!.bodyTextSnapshot.includes("M-0001") && !receipts[0]!.bodyTextSnapshot.toLowerCase().includes("balance"), "one receipt email is queued, with no registration balance");
  const retried = await act(main.eventId, order.id, { action: "MARK_PAID", method: "CHECK", reference: "1042", clientRequestId: payKey });
  assert(retried.replayed && await prisma.merchandiseOrderStatusChange.count({ where: { orderId: order.id } }) === 1, "a retry with the same id changes nothing twice");
  assert(await prisma.messageOutbox.count({ where: { registrationId: registration.id, templateKey: "MERCHANDISE_RECEIPT" } }) === 1, "a retry queues no second email");
  assert(await prisma.auditLog.count({ where: { eventId: main.eventId, entityId: order.id, action: "MERCHANDISE_ORDER_MARKED_PAID" } }) === 1, "one audit entry is written");
  const conflict = await caught(act(main.eventId, order.id, { action: "COMP", reason: "Same id, other action", clientRequestId: payKey }));
  assert(conflict instanceof MerchandiseOrderActionError && conflict.code === "IDEMPOTENCY_CONFLICT", "the same id for another action is a conflict");
  const noRefund = await caught(act(main.eventId, order.id, { action: "CANCEL", reason: "Changed their mind" }));
  assert(noRefund instanceof MerchandiseOrderActionError && noRefund.code === "PAID_ORDER_NEEDS_REFUND" && noRefund.status === 409, "a paid order cannot be cancelled here");
  assert(await prisma.merchandiseOrder.findUniqueOrThrow({ where: { id: order.id } }).then((row) => row.status) === "PAID", "the refused cancel leaves the order paid");

  const [racerA, racerB] = await Promise.all([staffOrder(main.eventId, "a", main.variants.large), staffOrder(main.eventId, "b", main.variants.large)]);
  const numbered = await Promise.all([act(main.eventId, racerA.id, { action: "MARK_PAID", method: "CASH" }), act(main.eventId, racerB.id, { action: "COMP", reason: "Volunteer shirt" })]);
  assert(new Set(numbered.map((row) => row.order.receiptNumber)).size === 2 && numbered.every((row) => /^M-000[23]$/.test(row.order.receiptNumber ?? "")), "two receipts at once get different sequential numbers");

  const doubleClick = await staffOrder(main.eventId, "c", main.variants.large);
  const clicks = await Promise.all([1, 2].map((n) => caught(act(main.eventId, doubleClick.id, { action: "MARK_PAID", method: "CARD_REFERENCE", reference: `SQ-${n}` }))));
  assert(clicks.filter((result) => result === null).length === 1 && clicks.filter((result) => result instanceof MerchandiseOrderActionError).length === 1, "two staff clicking at once change the order once");
  assert(await prisma.merchandiseOrderStatusChange.count({ where: { orderId: doubleClick.id } }) === 1, "only the winner writes a status change");
  assert(await prisma.merchandiseOrder.findUniqueOrThrow({ where: { id: doubleClick.id } }).then((row) => row.paymentMethod === "CARD_REFERENCE" && /^SQ-[12]$/.test(row.paymentReference ?? "")), "a Square card payment is recorded as a reference only");

  const compedOrder = await staffOrder(main.eventId, "d", main.variants.cap);
  await act(main.eventId, compedOrder.id, { action: "COMP", reason: "Speaker gift" });
  assert((await listMerchandiseOrders(main.eventId)).totals.some((row) => row.variantLabel === "One size" && row.quantity >= 1), "a comped order counts for pickup");
  const orderEmails = () => prisma.messageOutbox.findMany({ where: { eventId: main.eventId, templateKey: "MERCHANDISE_ORDER_CANCELLED" } });
  assert((await orderEmails()).length === 0, "no cancellation email before a flagged cancel");
  await prisma.merchandiseOrder.update({ where: { id: compedOrder.id }, data: { purchaserSnapshot: { name: "Staff d", email: "buyer-d@example.test" } } });
  const giftKey = randomUUID();
  await act(main.eventId, compedOrder.id, { action: "CANCEL", reason: "Gift withdrawn", emailReason: true, clientRequestId: giftKey });
  await act(main.eventId, compedOrder.id, { action: "CANCEL", reason: "Gift withdrawn", emailReason: true, clientRequestId: giftKey });
  const cancelled = await orderEmails();
  assert(cancelled.length === 1 && cancelled[0]!.bodyTextSnapshot.includes("Gift withdrawn") && cancelled[0]!.bodyTextSnapshot.includes("1 x "), "cancelling emails what was cancelled and why, once");
  assert(await prisma.merchandiseOrder.findUniqueOrThrow({ where: { id: compedOrder.id } }).then((row) => row.status) === "CANCELLED", "a comped order can be cancelled");
  assert(await prisma.merchandiseOrderStatusChange.findFirst({ where: { orderId: compedOrder.id, action: "CANCEL" } }).then((row) => row?.fromStatus === "COMPED" && row.reason === "Gift withdrawn"), "undoing a comp keeps its reason");

  // Size change (#148): an unpaid order's line moves to another size at the same price; history, audit and stock follow.
  await prisma.merchandiseProductVariant.create({ data: { id: `${main.eventId}_vxl`, productId: `${main.eventId}_p1`, label: "X-Large", position: 2, availability: { create: { versionNumber: 1, priceCents: 3000, taxTreatment: "TAXABLE", feePolicy: "PASSED_TO_BUYER", inventoryPolicy: "TRACKED", inventoryQuantity: 1, createdByUserId: userId, maxQuantity: 5 } } } });
  const xl = `${main.eventId}_vxl`;
  const sizeBody = (orderRow: { id: string; lines: Array<{ id: string }> }, variantId: string, clientRequestId: string = randomUUID()) => ({ orderId: orderRow.id, input: merchandiseSizeChangeSchema.parse({ clientRequestId, lineId: orderRow.lines[0]!.id, variantId, reason: "Asked for a bigger size" }) });
  const resize = (orderRow: { id: string; lines: Array<{ id: string }> }, variantId: string, clientRequestId?: string) => { const { orderId, input } = sizeBody(orderRow, variantId, clientRequestId); return changeMerchandiseOrderSize(main.eventId, orderId, userId, input); };
  const withLines = (id: string) => prisma.merchandiseOrder.findUniqueOrThrow({ where: { id }, include: { lines: true } });
  const sizeA = await withLines((await staffOrder(main.eventId, "sa", main.variants.large)).id);
  const sizeKey = randomUUID();
  const moved = await resize(sizeA, xl, sizeKey);
  assert(!moved.replayed && moved.line.variantLabel === "X-Large", "a size change moves the line");
  const movedLine = await prisma.merchandiseOrderLine.findUniqueOrThrow({ where: { id: sizeA.lines[0]!.id } });
  assert(movedLine.variantId === xl && movedLine.variantLabelSnapshot === "X-Large" && movedLine.lineTotalCents === 3000, "the line has the new size and the same price");
  const sizeHistory = await prisma.merchandiseOrderStatusChange.findMany({ where: { orderId: sizeA.id } });
  assert(sizeHistory.length === 1 && sizeHistory[0]!.action === "CHANGE_SIZE" && sizeHistory[0]!.actorUserId === userId && sizeHistory[0]!.fromStatus === "PENDING" && sizeHistory[0]!.toStatus === "PENDING" && sizeHistory[0]!.toVariantId === xl && sizeHistory[0]!.fromVariantId === main.variants.large && sizeHistory[0]!.reason?.includes("Asked for a bigger size") === true, "the size change is in the order history with who, what and why");
  const sizeAudit = await prisma.auditLog.findMany({ where: { eventId: main.eventId, entityId: sizeA.id, action: "MERCHANDISE_ORDER_SIZE_CHANGED" } });
  assert(sizeAudit.length === 1 && !JSON.stringify(sizeAudit[0]).includes("bigger size"), "one audit entry, with no free text");
  const sizeRetry = await resize(sizeA, xl, sizeKey);
  assert(sizeRetry.replayed && await prisma.merchandiseOrderStatusChange.count({ where: { orderId: sizeA.id } }) === 1 && await prisma.auditLog.count({ where: { eventId: main.eventId, entityId: sizeA.id, action: "MERCHANDISE_ORDER_SIZE_CHANGED" } }) === 1, "a retry of the size change changes nothing twice");
  const sizeConflict = await caught(resize(sizeA, main.variants.medium, sizeKey));
  assert(sizeConflict instanceof MerchandiseOrderActionError && sizeConflict.code === "IDEMPOTENCY_CONFLICT", "the same id for another size is a conflict");
  const sizeB = await withLines((await staffOrder(main.eventId, "sb", main.variants.large)).id);
  const xlSoldOut = await caught(resize(sizeB, xl));
  assert(xlSoldOut instanceof MerchandiseOrderActionError && xlSoldOut.code === "SIZE_SOLD_OUT", "a tracked size with no stock left is refused");
  const otherPrice = await caught(resize(sizeB, main.variants.medium));
  assert(otherPrice instanceof MerchandiseOrderActionError && otherPrice.code === "SIZE_PRICE_DIFFERS", "a size on other price terms is refused");
  await act(main.eventId, sizeA.id, { action: "CANCEL", reason: "Not needed" });
  assert((await resize(sizeB, xl)).line.variantLabel === "X-Large", "cancelling the first order frees the size for the next one");
  const paidSize = await caught(resize(await withLines(order.id), xl));
  assert(paidSize instanceof MerchandiseOrderActionError && paidSize.code === "PAID_ORDER_NEEDS_EXCHANGE", "a paid order's size cannot be changed");
  assert(await prisma.merchandiseOrderLine.findFirstOrThrow({ where: { orderId: order.id, variantId: main.variants.large } }).then((row) => row.variantLabelSnapshot === "Large"), "the paid order keeps its line as sold");

  const wrongEvent = await caught(act(waitEvent.eventId, racerA.id, { action: "CANCEL", reason: "Wrong event" }));
  assert(wrongEvent instanceof MerchandiseOrderActionError && wrongEvent.status === 404, "an order id from another event is not found");

  await prisma.event.update({ where: { id: main.eventId }, data: { lifecycleState: "CLOSED" } });
  const closed = await caught(act(main.eventId, racerA.id, { action: "COMP", reason: "Too late" }));
  assert((closed as { code?: string } | null)?.code === "EVENT_CLOSED", "a closed event takes no merchandise payment or comp");
  await prisma.event.update({ where: { id: main.eventId }, data: { lifecycleState: "PUBLISHED" } });

  console.log("Registration merchandise verification passed.");
}

main()
  .finally(cleanup)
  .then(async () => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exitCode = 1;
  });
