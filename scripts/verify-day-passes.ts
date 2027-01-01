/**
 * Real-database check of optional day passes (#1706): off until the module is switched on (and that switch is audited),
 * no sale until staff set a hold time and a pass, a price and quantity only ever typed by staff, stock enforced in a
 * transaction (many buyers racing for the last passes leave exactly the limit), an unpaid hold that lapses by time and
 * frees its passes, a retry that replays and a reused key that is refused, one winner for two staff marking an order
 * paid, a paid order that cannot be cancelled here, a limit that cannot drop below what is sold, a day that cannot move
 * once ordered, a closed event that takes no payment, an order id from another event, no buyer details in the audit
 * trail, and the database refusing a zero price. Synthetic data only.
 */
import { loadEnvConfig } from "@next/env";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { assertLocalDatabase } from "./support/local-only-guard";
import { fillBlankSyntheticEnv } from "./support/synthetic-env";
import { futureEventWindow } from "./support/fixture-dates";
import { disableModule, enableModule } from "@/modules/event-modules/service";
import { applyDayPassOrderAction, createDayPassOrder, createDayPassType, DayPassError, getDayPassDashboard, getDayPassMoneySummary, getPublicDayPasses, saveDayPassSettings, updateDayPassType } from "@/modules/day-passes/repository";
import { deleteExpiredDayPassBuyerDetails } from "@/modules/day-passes/retention";
import { consumeRateLimitRule, peekRateLimitRule } from "@/modules/rate-limit/repository";
import { dayPassBudgets, reserveDayPassPlacedOrder } from "@/modules/rate-limit/service";
import type { DayPassOrderActionInput } from "@/modules/day-passes/domain";
import { todayInZone } from "@/modules/day-passes/domain";

loadEnvConfig(process.cwd());
assertLocalDatabase(process.env, "run this verification");
fillBlankSyntheticEnv("SECRET_ENCRYPTION_KEY", "verify-day-passes-synthetic-key-not-a-secret");

const prisma = new PrismaClient();
const P = `daypass1706_${randomUUID().slice(0, 8)}`;
const userId = `${P}_user`;
const admin = { id: userId, globalRole: "SYSTEM_ADMIN" as const };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${message}`);
}
async function caught(promise: Promise<unknown>) {
  return promise.then(() => null, (error: unknown) => error);
}
function isCode(error: unknown, code: string) {
  return error instanceof DayPassError && error.code === code;
}

const window = futureEventWindow(45, 2);
async function makeEvent(name: string) {
  const eventId = `${P}_${name}`;
  const slug = `${eventId}-slug`;
  await prisma.event.create({ data: { id: eventId, slug, name: `Day passes ${name}`, ...window, timezone: "America/Chicago", location: "Synthetic venue", capacity: 100, isPublished: true } });
  return { eventId, slug };
}

/** A day the event is held (offset 0 to 2 from its first day), in the event's zone. */
function eventDay(offset: number) {
  const date = new Date(`${todayInZone(window.startsAt, "America/Chicago")}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/** A date in the event's zone, `days` from today. */
function day(days: number) {
  const today = todayInZone(new Date(), "America/Chicago");
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function cleanup() {
  // The foreign keys refuse removing an event that has orders, so the check removes its own rows first.
  const scope = { eventId: { startsWith: `${P}_` } };
  await prisma.dayPassOrderLine.deleteMany({ where: scope });
  await prisma.dayPassOrder.deleteMany({ where: scope });
  await prisma.dayPassType.deleteMany({ where: scope });
  await prisma.dayPassSettings.deleteMany({ where: scope });
  await prisma.event.deleteMany({ where: { id: { startsWith: `${P}_` } } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ actorUserId: userId }, { eventId: { startsWith: `${P}_` } }] } });
  await prisma.user.deleteMany({ where: { id: userId } });
}

const buyer = (tag: string) => ({ buyerName: `Buyer ${tag}`, buyerEmail: `${P}.${tag}@example.test` });
const order = (slug: string, typeId: string, quantity: number, tag: string, now?: Date, clientRequestId = randomUUID()) =>
  createDayPassOrder(slug, { clientRequestId, ...buyer(tag), items: [{ typeId, quantity }] }, now);
type ActInput = DayPassOrderActionInput extends infer U ? (U extends unknown ? Omit<U, "clientRequestId"> & { clientRequestId?: string } : never) : never;
const act = (eventId: string, orderId: string, input: ActInput, now?: Date) =>
  applyDayPassOrderAction(eventId, orderId, userId, { clientRequestId: randomUUID(), ...input } as DayPassOrderActionInput, now);
const orderId = async (eventId: string, code: string) => (await prisma.dayPassOrder.findFirstOrThrow({ where: { eventId, confirmationCode: code } })).id;

async function main() {
  await cleanup();
  await prisma.user.create({ data: { id: userId, email: `${P}.actor@example.test`, displayName: "Day Pass Verification Actor" } });
  const main = await makeEvent("main");
  const other = await makeEvent("other");

  // Off by default: nothing public, nothing for staff, nothing sold.
  assert((await getPublicDayPasses(main.slug)) === null, "the public page is a 404 while the module is off");
  assert((await getDayPassDashboard(main.eventId)).enabled === false, "staff see the module as off");
  assert(isCode(await caught(createDayPassType(main.eventId, userId, { name: "Sat", validOn: eventDay(0), priceCents: 1000, quantityLimit: 5, unpaidHoldLimit: 5 })), "MODULE_OFF"), "staff cannot define a pass while the module is off");

  // Switching it on is audited, and only by the existing system-administrator path.
  await enableModule(admin, main.eventId, "day-passes");
  assert((await prisma.auditLog.count({ where: { eventId: main.eventId, action: "EVENT_MODULE_ENABLED", entityId: "day-passes" } })) === 1, "switching the module on is audited");
  assert((await prisma.dayPassType.count({ where: { eventId: main.eventId } })) === 0 && (await prisma.dayPassSettings.count({ where: { eventId: main.eventId } })) === 0, "switching it on seeds no pass, price, quantity or hold time");

  // On, but nothing is on sale until a hold time and a pass exist.
  const closed = await getPublicDayPasses(main.slug);
  assert(closed && closed.open === false && closed.types.length === 0, "no hold time and no pass: not on sale");
  const type = await createDayPassType(main.eventId, userId, { name: "Saturday pass", validOn: eventDay(0), priceCents: 1500, quantityLimit: 3, unpaidHoldLimit: 3 });
  assert(isCode(await caught(createDayPassType(main.eventId, userId, { name: "Saturday pass", validOn: eventDay(0), priceCents: 1500, quantityLimit: 3, unpaidHoldLimit: 3 })), "DUPLICATE_TYPE"), "the same name and day cannot be added twice");
  const noHold = await caught(order(main.slug, type.id, 1, "nohold"));
  assert(isCode(noHold, "SALES_CLOSED"), "with no hold time set an order is refused");

  // Even with a hold time, no order limit means no sale.
  await saveDayPassSettings(main.eventId, userId, { holdMinutes: 30, maxUnpaidPerEmail: 4 });
  await prisma.dayPassSettings.update({ where: { eventId: main.eventId }, data: { maxUnpaidPerEmail: null } });
  assert((await getPublicDayPasses(main.slug))?.open === false, "with no order limit set the page is not on sale");
  assert(isCode(await caught(order(main.slug, type.id, 1, "nolimit")), "SALES_CLOSED"), "and an order is refused");
  await saveDayPassSettings(main.eventId, userId, { holdMinutes: 30, maxUnpaidPerEmail: 4 });
  const open = await getPublicDayPasses(main.slug);
  assert(open?.open === true && open.types[0]?.remaining === 3 && open.types[0].priceCents === 1500, "with a hold time and a pass the page shows the pass and what is left");

  // A basic order, held, with a code and no names of attendees.
  const first = await order(main.slug, type.id, 1, "first");
  assert(first.confirmationCode.startsWith("DP-") && first.totalCents === 1500 && first.replayed === false, "an order is placed unpaid with a code and the total");
  assert((await getPublicDayPasses(main.slug))?.types[0]?.remaining === 2, "an unpaid order holds its pass");

  // Replay and reuse of a key.
  const key = randomUUID();
  const a = await order(main.slug, type.id, 1, "replay", undefined, key);
  const b = await order(main.slug, type.id, 1, "replay", undefined, key);
  assert(b.replayed && b.confirmationCode === a.confirmationCode, "the same submission retried returns the same order");
  assert((await prisma.dayPassOrder.count({ where: { eventId: main.eventId, clientRequestId: key } })) === 1, "a retry writes nothing new");
  assert(isCode(await caught(order(main.slug, type.id, 2, "replay", undefined, key)), "IDEMPOTENCY_CONFLICT"), "a key reused for a different basket is refused");
  const sameAtOnce = randomUUID();
  const parallel = await Promise.allSettled([1, 2, 3, 4].map(() => order(main.slug, type.id, 0 + 1, "twin", undefined, sameAtOnce)));
  assert((await prisma.dayPassOrder.count({ where: { eventId: main.eventId, clientRequestId: sameAtOnce } })) <= 1, "the same submission arriving four times at once writes at most one order");
  assert(parallel.some((result) => result.status === "fulfilled"), "and at least one of them is answered");

  // Cancel frees; a paid order cannot be cancelled here. (Used so far: first, replay, twin = 3 of 3.)
  const soldOutNow = await caught(order(main.slug, type.id, 1, "extra"));
  assert(isCode(soldOutNow, "SOLD_OUT"), "the limit is enforced");
  const firstId = await orderId(main.eventId, first.confirmationCode);
  await act(main.eventId, firstId, { action: "CANCEL", reason: "Buyer changed plans" });
  assert((await getPublicDayPasses(main.slug))?.types[0]?.remaining === 1, "cancelling an unpaid order frees its pass");
  const paidTwin = await prisma.dayPassOrder.findFirstOrThrow({ where: { eventId: main.eventId, clientRequestId: sameAtOnce } });
  await act(main.eventId, paidTwin.id, { action: "MARK_PAID", method: "CASH" });
  const cancelPaid = await caught(act(main.eventId, paidTwin.id, { action: "CANCEL", reason: "Too late" }));
  assert(isCode(cancelPaid, "PAID_ORDER_NEEDS_REFUND"), "a paid order cannot be cancelled here");

  // Many buyers for what is left: exactly the stock sells, never more.
  const race = await makeRaceType(main.eventId, "Race pass", 4);
  const racers = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => order(main.slug, race, 1, `race${index}`)));
  const won = racers.filter((result) => result.status === "fulfilled").length;
  const lost = racers.filter((result) => result.status === "rejected" && isCode(result.reason, "SOLD_OUT")).length;
  assert(won === 4 && lost === 8, `twelve buyers racing for four passes leave exactly four orders (won ${won}, sold out ${lost})`);
  const heldRows = await prisma.dayPassOrderLine.aggregate({ where: { typeId: race }, _sum: { quantity: true } });
  assert(heldRows._sum.quantity === 4, "the stored lines add up to the limit");
  // Bigger baskets racing for a few left: never over the limit.
  const bulk = await makeRaceType(main.eventId, "Bulk pass", 5);
  const bulkResults = await Promise.allSettled(Array.from({ length: 6 }, (_, index) => order(main.slug, bulk, 2, `bulk${index}`)));
  assert(bulkResults.filter((result) => result.status === "fulfilled").length === 2, "baskets of two racing for five passes sell two baskets");
  const bulkSum = await prisma.dayPassOrderLine.aggregate({ where: { typeId: bulk }, _sum: { quantity: true } });
  assert((bulkSum._sum.quantity ?? 0) <= 5, "never more than the limit");

  // A lapsed hold frees the passes without any job.
  const lapse = await makeRaceType(main.eventId, "Lapse pass", 1);
  const longAgo = new Date(Date.now() - 31 * 60_000);
  const held = await order(main.slug, lapse, 1, "lapsed", longAgo);
  assert((await getPublicDayPasses(main.slug))?.types.find((entry) => entry.id === lapse)?.remaining === 1, "an unpaid order past its hold no longer holds the pass");
  const taker = await order(main.slug, lapse, 1, "taker");
  assert(taker.replayed === false, "someone else can buy the pass whose hold lapsed");
  const lateId = await orderId(main.eventId, held.confirmationCode);
  const stockGone = await caught(act(main.eventId, lateId, { action: "MARK_PAID", method: "CASH" }));
  assert(isCode(stockGone, "STOCK_GONE"), "marking a lapsed order paid is refused when its pass was taken");
  assert((await prisma.dayPassOrder.findUniqueOrThrow({ where: { id: lateId } })).status === "PENDING", "and the order is unchanged");
  await act(main.eventId, await orderId(main.eventId, taker.confirmationCode), { action: "CANCEL", reason: "Test" });
  await act(main.eventId, lateId, { action: "MARK_PAID", method: "CASH" });
  assert((await prisma.dayPassOrder.findUniqueOrThrow({ where: { id: lateId } })).status === "PAID", "a lapsed order is marked paid when its passes are still free");

  // Two staff marking one order paid at once: one winner; the same submission twice is replayed.
  const dup = await order(main.slug, await makeRaceType(main.eventId, "Pay pass", 3), 1, "dup");
  const dupId = await orderId(main.eventId, dup.confirmationCode);
  const results = await Promise.allSettled([act(main.eventId, dupId, { action: "MARK_PAID", method: "CASH" }), act(main.eventId, dupId, { action: "MARK_PAID", method: "CHECK", reference: "1042" })]);
  assert(results.filter((result) => result.status === "fulfilled").length === 1, "two staff marking one order paid at once: one winner");
  const loser = results.find((result) => result.status === "rejected");
  assert(loser?.status === "rejected" && isCode(loser.reason, "ORDER_NOT_ACTIONABLE"), "the other is told the order already changed");
  const submission = randomUUID();
  const retryOrder = await order(main.slug, await makeRaceType(main.eventId, "Retry pass", 2), 1, "retry");
  const retryId = await orderId(main.eventId, retryOrder.confirmationCode);
  const once = await act(main.eventId, retryId, { action: "MARK_PAID", method: "CASH", clientRequestId: submission });
  const twice = await act(main.eventId, retryId, { action: "MARK_PAID", method: "CASH", clientRequestId: submission });
  assert(once.replayed === false && twice.replayed === true, "the same submission retried returns the stored result");
  assert((await prisma.auditLog.count({ where: { eventId: main.eventId, entityId: retryId, action: "DAY_PASS_ORDER_MARKED_PAID" } })) === 1, "and writes one audit entry");

  // Editing: price for later orders only, limit not below sold, day locked once ordered.
  const priced = await makeRaceType(main.eventId, "Priced pass", 10);
  const before = await order(main.slug, priced, 2, "before");
  await updateDayPassType(main.eventId, priced, userId, { priceCents: 2500 });
  const after = await order(main.slug, priced, 1, "after");
  assert(before.totalCents === 2 * 1500 && after.totalCents === 2500, "a new price applies to later orders only");
  const beforeId = await orderId(main.eventId, before.confirmationCode);
  assert((await prisma.dayPassOrderLine.findFirstOrThrow({ where: { orderId: beforeId } })).unitPriceCentsSnapshot === 1500, "an earlier order keeps the price it was sold at");
  assert(isCode(await caught(updateDayPassType(main.eventId, priced, userId, { quantityLimit: 2, unpaidHoldLimit: 2 })), "LIMIT_BELOW_SOLD"), "the limit cannot drop below what is held");
  await updateDayPassType(main.eventId, priced, userId, { quantityLimit: 3, unpaidHoldLimit: 3 });
  assert(isCode(await caught(updateDayPassType(main.eventId, priced, userId, { validOn: eventDay(1) })), "DATE_LOCKED"), "the day cannot move once the pass has orders");
  await updateDayPassType(main.eventId, priced, userId, { isActive: false });
  assert(isCode(await caught(order(main.slug, priced, 1, "off")), "TYPE_NOT_AVAILABLE"), "a pass that is switched off cannot be bought");
  const yesterday = await prisma.dayPassType.create({ data: { eventId: main.eventId, name: "Yesterday", validOn: new Date(`${day(-1)}T00:00:00.000Z`), priceCents: 500, quantityLimit: 5, unpaidHoldLimit: 5 } });
  assert(isCode(await caught(order(main.slug, yesterday.id, 1, "past")), "TYPE_NOT_AVAILABLE"), "a pass for a day that has passed cannot be bought");

  // Order limits: per buyer email (counted across passes, under the buyer lock) and per type for unpaid holds.
  const buyerLimit = { a: await makeRaceType(main.eventId, "Limit A", 20, 20, 1), b: await makeRaceType(main.eventId, "Limit B", 20, 20, 1) };
  const sameBuyer = (typeId: string, quantity: number, tag: string) => createDayPassOrder(main.slug, { clientRequestId: randomUUID(), ...buyer(tag), items: [{ typeId, quantity }] });
  await sameBuyer(buyerLimit.a, 3, "same");
  assert(isCode(await caught(sameBuyer(buyerLimit.b, 2, "same")), "ORDER_LIMIT"), "a buyer over the unpaid order limit across passes is refused");
  await sameBuyer(buyerLimit.b, 1, "same");
  const bothAtOnce = await Promise.allSettled([sameBuyer(buyerLimit.a, 3, "twoat"), sameBuyer(buyerLimit.b, 3, "twoat")]);
  assert(bothAtOnce.filter((result) => result.status === "fulfilled").length === 1, "two orders by one buyer for different passes at once: only one fits under the limit");
  const holdCapped = await makeRaceType(main.eventId, "Hold capped", 10, 2, 1);
  await order(main.slug, holdCapped, 2, "capa");
  assert(isCode(await caught(order(main.slug, holdCapped, 1, "capb")), "ORDER_LIMIT"), "unpaid holds on a pass stop at its unpaid hold limit though stock remains");
  assert((await getPublicDayPasses(main.slug))?.types.find((entry) => entry.id === holdCapped)?.remaining === 0, "and the page shows none available");
  assert((await caught(createDayPassType(main.eventId, userId, { name: "Bad cap", validOn: eventDay(1), priceCents: 100, quantityLimit: 2, unpaidHoldLimit: 3 }))) !== null, "the database refuses an unpaid hold limit above the quantity limit");
  assert(isCode(await caught(updateDayPassType(main.eventId, holdCapped, userId, { unpaidHoldLimit: 11 })), "UNPAID_LIMIT_ABOVE_QUANTITY"), "nor can it be edited above the quantity limit");
  assert(isCode(await caught(createDayPassType(main.eventId, userId, { name: "Outside", validOn: eventDay(30), priceCents: 100, quantityLimit: 2, unpaidHoldLimit: 2 })), "DATE_OUTSIDE_EVENT"), "a pass day outside the event's dates is refused");

  // Clearing buyer details: never-paid orders only.
  const clearable = await order(main.slug, await makeRaceType(main.eventId, "Clear pass", 5), 1, "clear");
  const clearableId = await orderId(main.eventId, clearable.confirmationCode);
  assert(isCode(await caught(act(main.eventId, clearableId, { action: "CLEAR_BUYER" })), "CANNOT_CLEAR"), "buyer details can't be cleared while the order still holds passes");
  const cancelEmails = () => prisma.messageOutbox.findMany({ where: { eventId: main.eventId, templateKey: "DAY_PASS_ORDER_CANCELLED" } });
  assert((await cancelEmails()).length === 0, "a cancellation without the page's flag emails nothing");
  const cancelKey = randomUUID();
  await act(main.eventId, clearableId, { action: "CANCEL", reason: "Duplicate order", emailReason: true, clientRequestId: cancelKey });
  await act(main.eventId, clearableId, { action: "CANCEL", reason: "Duplicate order", emailReason: true, clientRequestId: cancelKey });
  const queued = await cancelEmails();
  assert(queued.length === 1 && queued[0]!.bodyTextSnapshot.includes("Duplicate order"), "cancelling with the flag queues one email with the reason, once");
  // A staff retry of a failed email is a second row linked to the first; it holds the same details.
  const sentOnce = queued[0]!;
  await prisma.messageOutbox.create({ data: {
    eventId: sentOnce.eventId, templateKey: sentOnce.templateKey, recipientKind: sentOnce.recipientKind, recipientEmail: sentOnce.recipientEmail, recipientName: sentOnce.recipientName,
    senderNameSnapshot: sentOnce.senderNameSnapshot, subjectSnapshot: sentOnce.subjectSnapshot, bodyTextSnapshot: sentOnce.bodyTextSnapshot,
    idempotencyKey: `retry-${cancelKey}`, correlationId: randomUUID(), retryOfMessageId: sentOnce.id,
  } });
  await act(main.eventId, clearableId, { action: "CLEAR_BUYER" });
  assert((await prisma.messageOutbox.count({ where: { eventId: main.eventId, recipientEmail: queued[0]!.recipientEmail } })) === 0, "a retried copy is deleted too");
  assert((await cancelEmails()).length === 0, "clearing the buyer also deletes the cancellation email holding their details");
  const cleared = await prisma.dayPassOrder.findUniqueOrThrow({ where: { id: clearableId } });
  assert(cleared.buyerName === null && cleared.buyerEmail === null && cleared.buyerClearedAt !== null && cleared.status === "CANCELLED" && cleared.totalCents > 0, "a cancelled order loses the buyer's name and email and keeps everything else");
  assert(cleared.requestFingerprint.startsWith("cleared:") && !cleared.requestFingerprint.includes(P), "and the stored fingerprint no longer derives from the buyer's details");
  assert(isCode(await caught(act(main.eventId, paidTwin.id, { action: "CLEAR_BUYER" })), "CANNOT_CLEAR"), "a paid order's buyer details are never cleared");
  const lapsedClear = await order(main.slug, await makeRaceType(main.eventId, "Lapsed clear", 5), 1, "lapsedclear", new Date(Date.now() - 31 * 60_000));
  const lapsedClearId = await orderId(main.eventId, lapsedClear.confirmationCode);
  await act(main.eventId, lapsedClearId, { action: "CLEAR_BUYER" });
  const lapsedRow = await prisma.dayPassOrder.findUniqueOrThrow({ where: { id: lapsedClearId } });
  assert(lapsedRow.status === "CANCELLED" && lapsedRow.buyerEmail === null, "a lapsed order is closed and cleared in one step, so it can't be paid later");
  assert(isCode(await caught(act(main.eventId, lapsedClearId, { action: "MARK_PAID", method: "CASH" })), "ORDER_NOT_ACTIONABLE"), "and a cleared order can't be paid");
  assert((await prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(`SELECT true AS ok FROM "DayPassOrder" WHERE "id" = '${paidTwin.id}' AND "buyerClearedAt" IS NULL`)).length === 1, "the paid order still has its details");
  assert(cleared.cancelReason === null, "a typed cancel reason is removed when details are cleared");


  // An event with day pass orders can't be deleted, even around the application.
  const deleteAround = await caught(prisma.event.delete({ where: { id: main.eventId } }));
  assert(deleteAround !== null, "the foreign keys refuse deleting an event that has day pass orders");
  const money = await getDayPassMoneySummary(main.eventId);
  assert(money !== null && money.paidOrders >= 3 && money.paidCents > 0 && money.unpaidHeldOrders > 0, "the money summary counts paid and unpaid-held orders apart from registrations");
  const forced = await caught(disableModule(admin, main.eventId, "day-passes"));
  assert(forced !== null, "the module can't be switched off while the event has orders");

  // Switching the module off while an order is being placed: either the order lands (and the module then stays on) or the module goes off first.
  const racing = await makeEvent("racing");
  await enableModule(admin, racing.eventId, "day-passes");
  await saveDayPassSettings(racing.eventId, userId, { holdMinutes: 30, maxUnpaidPerEmail: 4 });
  const racingType = await makeRaceType(racing.eventId, "Racing pass", 5);
  const [placedRace, offRace] = await Promise.allSettled([order(racing.slug, racingType, 1, "offrace"), disableModule(admin, racing.eventId, "day-passes")]);
  const racingOrders = await prisma.dayPassOrder.count({ where: { eventId: racing.eventId } });
  const racingModule = await prisma.eventModule.count({ where: { eventId: racing.eventId, moduleKey: "day-passes" } });
  assert(!(racingOrders === 1 && racingModule === 0), "an order and a switched-off module never end up together");
  assert((placedRace.status === "fulfilled") === (racingOrders === 1) && (offRace.status === "fulfilled") === (racingModule === 0), "each side is told what happened");

  // The placed-order rate limit is read without being charged, then charged once per placed order.
  const bucket = { policy: "public.day-passes.verify", subjectHash: "a".repeat(63) + P.length.toString(16).slice(-1), limit: 2, windowSeconds: 900 };
  assert((await peekRateLimitRule(bucket)).count === 0 && (await peekRateLimitRule(bucket)).count === 0, "reading the placed-order count charges nothing");
  await consumeRateLimitRule(bucket);
  assert((await peekRateLimitRule(bucket)).allowed === true, "one placed order of two is still allowed");
  await consumeRateLimitRule(bucket);
  const full = await peekRateLimitRule(bucket);
  assert(full.allowed === false && full.resetAfterSeconds >= 1 && full.resetAfterSeconds <= 900, "at the limit the read refuses and says how long to wait");
  await prisma.rateLimitBucket.deleteMany({ where: { policy: bucket.policy } });

  // Slots are reserved atomically: simultaneous requests from one source get exactly the budget, and a given-back slot can be used again.
  const source = new Request("https://events.example.test/api", { method: "POST", headers: { "x-forwarded-for": "203.0.113.77", "cf-connecting-ip": "203.0.113.77" } });
  const slug = `${P}-limit-event`;
  await prisma.rateLimitBucket.deleteMany({ where: { policy: { startsWith: "public.day-passes.placed" } } });
  const reservations = await Promise.all(Array.from({ length: 20 }, () => reserveDayPassPlacedOrder(source, slug)));
  const granted = reservations.filter((entry) => entry.outcome.allowed);
  assert(granted.length === dayPassBudgets.placedClientEvent, `twenty simultaneous requests reserve exactly the per-event budget (got ${granted.length})`);
  const waitSeconds = Math.max(...reservations.filter((entry) => !entry.outcome.allowed).flatMap((entry) => entry.outcome.decisions.filter((decision) => !decision.allowed).map((decision) => decision.resetAfterSeconds)));
  assert(waitSeconds >= 1 && waitSeconds <= dayPassBudgets.windowSeconds, "a refusal carries how long to wait");
  assert((await reserveDayPassPlacedOrder(source, slug)).outcome.allowed === false, "refusals were given back, so they don't use more of the budget, and the budget is still full");
  await granted[0]!.release();
  await granted[0]!.release();
  const again = await reserveDayPassPlacedOrder(source, slug);
  assert(again.outcome.allowed === true, "a given-back slot can be reserved again, and giving it back twice returns it once");
  assert((await reserveDayPassPlacedOrder(source, slug)).outcome.allowed === false, "and only once");
  await prisma.rateLimitBucket.deleteMany({ where: { policy: { startsWith: "public.day-passes.placed" } } });

  // Event scoping.
  const crossEvent = await caught(act(other.eventId, dupId, { action: "CANCEL", reason: "Wrong event" }));
  assert(isCode(crossEvent, "MODULE_OFF"), "an event without the module takes no day pass action");
  await enableModule(admin, other.eventId, "day-passes");
  const crossEvent2 = await caught(act(other.eventId, dupId, { action: "CANCEL", reason: "Wrong event" }));
  assert(isCode(crossEvent2, "ORDER_NOT_FOUND"), "with the module on, an order id from another event is still not found");
  assert((await getDayPassDashboard(other.eventId)).orders.total === 0, "the other event's staff list holds none of this event's orders");
  const foreignType = await caught(createDayPassOrder(other.slug, { clientRequestId: randomUUID(), ...buyer("foreign"), items: [{ typeId: type.id, quantity: 1 }] }));
  assert(foreignType instanceof Error, "a pass of another event cannot be bought through this event");

  // Closed events take no payment.
  const closing = await order(main.slug, await makeRaceType(main.eventId, "Closing pass", 2), 1, "closing");
  await prisma.event.update({ where: { id: main.eventId }, data: { lifecycleState: "CLOSED" } });
  const closedPay = await caught(act(main.eventId, await orderId(main.eventId, closing.confirmationCode), { action: "MARK_PAID", method: "CASH" }));
  assert((closedPay as { code?: string } | null)?.code === "EVENT_CLOSED", "a closed event takes no payment");
  const closedBuy = await caught(order(main.slug, type.id, 1, "closedbuy"));
  assert((closedBuy as { code?: string } | null)?.code === "EVENT_CLOSED", "and sells no new passes");
  await prisma.event.update({ where: { id: main.eventId }, data: { lifecycleState: "PUBLISHED" } });

  // The audit trail has no buyer details.
  const audits = await prisma.auditLog.findMany({ where: { eventId: main.eventId, action: { startsWith: "DAY_PASS_" } } });
  assert(audits.length > 10, "placing, paying, cancelling and editing are audited");
  assert(audits.every((row) => !JSON.stringify(row).includes("example.test") && !JSON.stringify(row).includes("Buyer ")), "no buyer name or email is in the audit trail");

  // The database refuses what the application never writes.
  const zeroPrice = await caught(prisma.$executeRawUnsafe(`INSERT INTO "DayPassType" ("id","eventId","name","validOn","priceCents","quantityLimit","unpaidHoldLimit","updatedAt") VALUES ('${P}_zero','${main.eventId}','Free','2030-01-01',0,5,5,now())`));
  assert(zeroPrice !== null, "the database refuses a zero price");
  const staffSeen = await getDayPassDashboard(main.eventId);
  assert(staffSeen.enabled && staffSeen.holdMinutes === 30 && staffSeen.orders.total > 5 && staffSeen.orders.items.length <= 25, "the staff dashboard lists the orders");

  // Retention (last, because the sweep reaches every event in the database): 90 days after the event ends, every order (paid ones too) loses buyer details; money fields and status stay.
  const retained = await makeEvent("retention");
  await enableModule(admin, retained.eventId, "day-passes");
  await saveDayPassSettings(retained.eventId, userId, { holdMinutes: 30, maxUnpaidPerEmail: 4 });
  const retainedType = await makeRaceType(retained.eventId, "Retention pass", 10);
  const keep = async (tag: string, paid: boolean, cancel = false) => {
    const placed = await order(retained.slug, retainedType, 1, tag);
    const id = await orderId(retained.eventId, placed.confirmationCode);
    if (paid) await act(retained.eventId, id, { action: "MARK_PAID", method: "CHECK", reference: "1001" });
    if (cancel) await act(retained.eventId, id, { action: "CANCEL", reason: `Typed reason ${tag}`, emailReason: true });
    return id;
  };
  const retainedPaid = await keep("ret-paid", true);
  const retainedCancelled = await keep("ret-cancel", false, true);
  const retainedPending = await keep("ret-pending", false);
  const beforeMoney = await getDayPassMoneySummary(retained.eventId);
  const rowsBefore = await prisma.dayPassOrder.findMany({ where: { eventId: retained.eventId }, orderBy: { id: "asc" } });
  const inside = new Date(window.endsAt.getTime() + 89 * 86_400_000);
  const outside = new Date(window.endsAt.getTime() + 91 * 86_400_000);
  await deleteExpiredDayPassBuyerDetails(inside);
  assert((await prisma.dayPassOrder.count({ where: { eventId: retained.eventId, buyerEmail: null } })) === 0, "89 days after the event ends nothing is deleted yet");
  // An event with no end time is stored at noon UTC on its last day: that whole 90th calendar day is still inside.
  await prisma.event.update({ where: { id: retained.eventId }, data: { endsAt: new Date(`${todayInZone(window.endsAt, "America/Chicago")}T12:00:00.000Z`) } });
  const lastInsideDay = new Date(`${todayInZone(window.endsAt, "America/Chicago")}T23:00:00.000Z`);
  lastInsideDay.setUTCDate(lastInsideDay.getUTCDate() + 90);
  await deleteExpiredDayPassBuyerDetails(lastInsideDay);
  assert((await prisma.dayPassOrder.count({ where: { eventId: retained.eventId, buyerEmail: null } })) === 0, "on the 90th calendar day after the last day nothing is deleted");
  // An order with a pass dated on or after the cutoff day is left, even though the event's end is past it.
  const lateLine = await prisma.dayPassOrderLine.findFirstOrThrow({ where: { orderId: retainedPending } });
  await prisma.dayPassOrderLine.update({ where: { id: lateLine.id }, data: { validOnSnapshot: new Date(outside.getTime() - 30 * 86_400_000) } });
  const partial = await deleteExpiredDayPassBuyerDetails(outside);
  assert((await prisma.dayPassOrder.findUniqueOrThrow({ where: { id: retainedPending } })).buyerEmail !== null, "an order with a recent pass date keeps its details");
  assert(partial.deleted >= 2, "the other orders are still deleted");
  await prisma.dayPassOrderLine.update({ where: { id: lateLine.id }, data: { validOnSnapshot: lateLine.validOnSnapshot } });
  const swept = await deleteExpiredDayPassBuyerDetails(outside);
  assert(swept.deleted >= 1 && swept.events >= 1, "91 days after, orders are deleted");
  assert((await prisma.messageOutbox.count({ where: { eventId: retained.eventId, templateKey: "DAY_PASS_ORDER_CANCELLED" } })) === 0, "and so is the cancellation email holding those details");
  const rowsAfter = await prisma.dayPassOrder.findMany({ where: { eventId: retained.eventId }, orderBy: { id: "asc" } });
  for (const [index, row] of rowsAfter.entries()) {
    const was = rowsBefore[index]!;
    assert(row.buyerName === null && row.buyerEmail === null && row.cancelReason === null && row.buyerClearedAt !== null && row.requestFingerprint.startsWith("cleared:"), "buyer details, typed reason and derived fingerprint are removed");
    assert(row.status === was.status && row.totalCents === was.totalCents && row.confirmationCode === was.confirmationCode && row.paymentMethod === was.paymentMethod && row.paymentReference === was.paymentReference && row.paidAt?.getTime() === was.paidAt?.getTime(), "status, amount, code and payment record are unchanged");
  }
  assert(rowsAfter.some((row) => row.id === retainedPaid && row.status === "PAID") && rowsAfter.some((row) => row.id === retainedCancelled && row.status === "CANCELLED") && rowsAfter.some((row) => row.id === retainedPending), "paid, cancelled and unpaid orders are all covered");
  const afterMoney = await getDayPassMoneySummary(retained.eventId);
  assert(JSON.stringify(afterMoney) === JSON.stringify(beforeMoney), "the money summary is the same after deletion");
  const retentionAudit = await prisma.auditLog.findMany({ where: { eventId: retained.eventId, action: "DAY_PASS_BUYER_DETAILS_EXPIRED" } });
  const auditCounts = retentionAudit.map((entry) => (entry.metadata as { count: number }).count).sort();
  assert(JSON.stringify(auditCounts) === JSON.stringify([1, 2]) && !JSON.stringify(retentionAudit).includes("example.test"), "one audit entry per batch, with a count only");
  const concurrent = await Promise.all([deleteExpiredDayPassBuyerDetails(outside), deleteExpiredDayPassBuyerDetails(outside)]);
  assert(concurrent.every((entry) => entry.deleted === 0), "runs after the first find nothing left");
  assert((await prisma.auditLog.count({ where: { eventId: retained.eventId, action: "DAY_PASS_BUYER_DETAILS_EXPIRED" } })) === 2, "and add no audit entries");
  assert(isCode(await caught(act(retained.eventId, retainedPending, { action: "MARK_PAID", method: "CASH" })), "ORDER_NOT_ACTIONABLE"), "a deleted order can't be changed by staff");

  console.log("Day passes verification passed.");
}

async function makeRaceType(eventId: string, name: string, quantityLimit: number, unpaidHoldLimit = quantityLimit, offset = 0) {
  return (await createDayPassType(eventId, userId, { name, validOn: eventDay(offset), priceCents: 1500, quantityLimit, unpaidHoldLimit })).id;
}

main()
  .finally(cleanup)
  .then(async () => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exitCode = 1;
  });
