import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { deliverEventDecisionEmail, queueEventDecisionEmail, removeDayPassCancelEmails } from "@/modules/communications/decision-emails";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { generateConfirmationCode, orderFingerprint } from "@/modules/day-passes/codes";
import { assertEventOpenForMoney } from "@/modules/events/money-lock";
import {
  canClearBuyer,
  DAY_PASSES_MODULE_KEY,
  dayPassPaymentLine,
  dayWithinEvent,
  displayStatus,
  holdExpiresAt,
  isDayPassOnSale,
  planDayPassOrderAction,
  remainingPasses,
  todayInZone,
  type DayPassDisplayStatus,
  type DayPassOrderActionInput,
  type DayPassOrderStatusValue,
  type DayPassPublicOrderInput,
  type DayPassSettingsInput,
  type DayPassTypeCreateInput,
  type DayPassTypeUpdateInput,
} from "@/modules/day-passes/domain";

export type DayPassErrorCode =
  | "MODULE_OFF" | "EVENT_NOT_FOUND" | "SALES_CLOSED" | "TYPE_NOT_AVAILABLE" | "SOLD_OUT" | "IDEMPOTENCY_CONFLICT"
  | "ORDER_NOT_FOUND" | "ORDER_NOT_ACTIONABLE" | "PAID_ORDER_NEEDS_REFUND" | "STOCK_GONE"
  | "TYPE_NOT_FOUND" | "DUPLICATE_TYPE" | "LIMIT_BELOW_SOLD" | "DATE_LOCKED" | "ORDER_LIMIT" | "DATE_OUTSIDE_EVENT" | "UNPAID_LIMIT_ABOVE_QUANTITY" | "CANNOT_CLEAR";

export class DayPassError extends Error {
  constructor(public readonly code: DayPassErrorCode, message: string, public readonly status: 404 | 409) {
    super(message);
    this.name = "DayPassError";
  }
}

type Client = Prisma.TransactionClient;

const dayString = (date: Date) => date.toISOString().slice(0, 10);
const dayDate = (value: string) => new Date(`${value}T00:00:00.000Z`);

/**
 * The module must be on. The row is locked FOR SHARE until the transaction ends, so switching the module off (which locks
 * it FOR UPDATE and then looks for orders) cannot slip in between this check and the order being written.
 */
async function requireModuleOn(client: Client, eventId: string) {
  const rows = await client.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "EventModule" WHERE "eventId" = ${eventId} AND "moduleKey" = ${DAY_PASSES_MODULE_KEY} FOR SHARE
  `);
  if (rows.length === 0) throw new DayPassError("MODULE_OFF", "Day passes are not turned on for this event.", 404);
}

/**
 * Units held per pass type: every line of a paid order, plus the lines of an unpaid order whose hold has not lapsed
 * (`total`), and how many of those are unpaid (`unpaid`). This is the only stock count; there is no stored counter to
 * drift. Callers that sell lock the type rows first.
 */
type Held = { total: number; unpaid: number };
async function heldByType(client: Pick<Client, "$queryRaw">, typeIds: readonly string[], now: Date, excludeOrderId: string | null = null) {
  const held = new Map<string, Held>();
  if (typeIds.length === 0) return held;
  const rows = await client.$queryRaw<Array<{ typeId: string; total: number; unpaid: number }>>(Prisma.sql`
    SELECT l."typeId" AS "typeId", COALESCE(SUM(l."quantity"), 0)::int AS "total",
           COALESCE(SUM(l."quantity") FILTER (WHERE o."status" = 'PENDING'), 0)::int AS "unpaid"
    FROM "DayPassOrderLine" l
    JOIN "DayPassOrder" o ON o."id" = l."orderId"
    WHERE l."typeId" IN (${Prisma.join([...typeIds])})
      AND (o."status" = 'PAID' OR (o."status" = 'PENDING' AND o."holdExpiresAt" > ${now}))
      AND (${excludeOrderId}::text IS NULL OR o."id" <> ${excludeOrderId})
    GROUP BY l."typeId"`);
  for (const row of rows) held.set(row.typeId, { total: row.total, unpaid: row.unpaid });
  return held;
}
const heldTotal = (held: Map<string, Held>, id: string) => held.get(id)?.total ?? 0;
/** Passes a buyer can still take now: stock left, and room under the unpaid hold limit. */
const availableNow = (type: { quantityLimit: number; unpaidHoldLimit: number }, held: Held | undefined) =>
  Math.min(remainingPasses(type.quantityLimit, held?.total ?? 0), remainingPasses(type.unpaidHoldLimit, held?.unpaid ?? 0));

/** Row locks on the pass types, in id order so two sales cannot deadlock. A sale, a payment and a limit edit queue here. */
async function lockTypes(tx: Client, eventId: string, typeIds: readonly string[]) {
  if (typeIds.length === 0) return;
  const ids = [...new Set(typeIds)].sort();
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "DayPassType" WHERE "eventId" = ${eventId} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`);
}

// ---------------------------------------------------------------------------------------------------------------
// Public side

export type PublicDayPassType = { id: string; name: string; validOn: string; priceCents: number; remaining: number };
export type PublicDayPasses = {
  event: { name: string; slug: string; timeZone: string };
  /** False when staff have not finished setting up (hold time, order limit, a pass): the page says passes are not on sale yet. */
  open: boolean;
  types: PublicDayPassType[];
};

/** What the public page shows, or null (a 404) when the event is not public or the module is off. Reads only; sells nothing. */
export async function getPublicDayPasses(eventSlug: string, now: Date = new Date()): Promise<PublicDayPasses | null> {
  const prisma = getPrisma();
  const event = await prisma.event.findFirst({
    where: { slug: eventSlug, isPublished: true, archivedAt: null, isBillingContainer: false },
    select: { id: true, name: true, slug: true, timezone: true, dayPassSettings: { select: { holdMinutes: true, maxUnpaidPerEmail: true } }, modules: { where: { moduleKey: DAY_PASSES_MODULE_KEY }, select: { id: true } } },
  });
  if (!event || event.modules.length === 0) return null;
  const ready = event.dayPassSettings !== null && event.dayPassSettings.maxUnpaidPerEmail !== null;
  const today = todayInZone(now, event.timezone);
  const types = ready
    ? (await prisma.dayPassType.findMany({ where: { eventId: event.id, isActive: true, validOn: { gte: dayDate(today) } }, orderBy: [{ validOn: "asc" }, { name: "asc" }], select: { id: true, name: true, validOn: true, priceCents: true, quantityLimit: true, unpaidHoldLimit: true } }))
    : [];
  const held = await heldByType(prisma, types.map((type) => type.id), now);
  const listed = types.map((type) => ({ id: type.id, name: type.name, validOn: dayString(type.validOn), priceCents: type.priceCents, remaining: availableNow(type, held.get(type.id)) }));
  return { event: { name: event.name, slug: event.slug, timeZone: event.timezone }, open: ready && listed.length > 0, types: listed };
}

export type DayPassConfirmation = {
  replayed: boolean;
  confirmationCode: string;
  totalCents: number;
  holdExpiresAt: string;
  holdMinutes: number | null;
  timeZone: string;
  lines: Array<{ name: string; validOn: string; quantity: number; unitPriceCents: number; lineTotalCents: number }>;
};

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * Places an unpaid order for the public buyer. One transaction: the pass types are locked, the units held are counted
 * (paid orders plus unpaid orders whose hold has not lapsed), and the order is written only when every line fits the
 * stock, the type's unpaid hold limit and the buyer's order limit. Two buyers for the last pass cannot both succeed. A
 * retry with the same `clientRequestId` and the same basket returns the stored order; a reused key with a different basket
 * is refused. It never takes money and never calls Square. The time is read after the locks are held, so a wait for a lock
 * cannot make a hold look longer than it is (`now` is for tests).
 */
export async function createDayPassOrder(eventSlug: string, input: DayPassPublicOrderInput, now?: Date): Promise<DayPassConfirmation> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await placeOrder(eventSlug, input, now);
    } catch (error) {
      // A duplicate code, or the same submission arriving twice at once: the next attempt replays or picks a new code.
      if (!isUniqueViolation(error)) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

/** Whether this submission key already has an order for the event, so a retry can be answered without using up a limit. */
export async function dayPassOrderExists(eventSlug: string, clientRequestId: string) {
  const row = await getPrisma().dayPassOrder.findFirst({ where: { clientRequestId, event: { slug: eventSlug } }, select: { id: true } });
  return row !== null;
}

async function placeOrder(eventSlug: string, input: DayPassPublicOrderInput, fixedNow: Date | undefined): Promise<DayPassConfirmation> {
  return getPrisma().$transaction(async (tx) => {
    const event = await tx.event.findFirst({
      where: { slug: eventSlug, isPublished: true, archivedAt: null, isBillingContainer: false },
      select: { id: true, timezone: true, dayPassSettings: { select: { holdMinutes: true, maxUnpaidPerEmail: true } } },
    });
    if (!event) throw new DayPassError("EVENT_NOT_FOUND", "That event was not found.", 404);
    await requireModuleOn(tx, event.id);
    const fingerprint = orderFingerprint(input);

    const existing = await tx.dayPassOrder.findUnique({
      where: { eventId_clientRequestId: { eventId: event.id, clientRequestId: input.clientRequestId } },
      include: { lines: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    });
    if (existing) {
      if (existing.requestFingerprint !== fingerprint) throw new DayPassError("IDEMPOTENCY_CONFLICT", "That request was already used for a different order. Reload the page and try again.", 409);
      return confirmation(existing, event.dayPassSettings?.holdMinutes ?? null, event.timezone, true);
    }

    const settings = event.dayPassSettings;
    if (!settings || settings.maxUnpaidPerEmail === null) throw new DayPassError("SALES_CLOSED", "Day passes are not on sale yet.", 409);
    await assertEventOpenForMoney(tx, event.id, "attendee");

    // The same buyer's orders queue on one lock, so two orders in different passes cannot both pass the buyer check.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`daypass-buyer:${event.id}:${input.buyerEmail}`}))`;
    await lockTypes(tx, event.id, input.items.map((item) => item.typeId));
    const now = fixedNow ?? new Date();
    const types = await tx.dayPassType.findMany({ where: { eventId: event.id, id: { in: input.items.map((item) => item.typeId) } } });
    const today = todayInZone(now, event.timezone);
    const held = await heldByType(tx, types.map((type) => type.id), now);
    const lines = input.items.map((item) => {
      const type = types.find((candidate) => candidate.id === item.typeId);
      if (!type || !isDayPassOnSale({ isActive: type.isActive, validOn: dayString(type.validOn) }, today)) {
        throw new DayPassError("TYPE_NOT_AVAILABLE", "One of those passes is no longer on sale. Reload the page and choose again.", 409);
      }
      const remaining = remainingPasses(type.quantityLimit, heldTotal(held, type.id));
      if (item.quantity > remaining) {
        throw new DayPassError("SOLD_OUT", remaining === 0 ? `${type.name} is sold out.` : `Only ${remaining} ${type.name} ${remaining === 1 ? "pass is" : "passes are"} left.`, 409);
      }
      if (item.quantity > remainingPasses(type.unpaidHoldLimit, held.get(type.id)?.unpaid ?? 0)) {
        throw new DayPassError("ORDER_LIMIT", `${type.name} can't be held for that many right now. Try a smaller number, or try again later.`, 409);
      }
      return { type, quantity: item.quantity };
    });
    const requested = lines.reduce((sum, line) => sum + line.quantity, 0);
    const unpaidByBuyer = await tx.dayPassOrderLine.aggregate({
      _sum: { quantity: true },
      where: { eventId: event.id, order: { buyerEmail: input.buyerEmail, status: "PENDING", holdExpiresAt: { gt: now } } },
    });
    if ((unpaidByBuyer._sum.quantity ?? 0) + requested > settings.maxUnpaidPerEmail) {
      throw new DayPassError("ORDER_LIMIT", "There is a limit on how many unpaid passes one buyer can hold at once. Pay for your current order first, or try a smaller number.", 409);
    }
    const totalCents = lines.reduce((sum, line) => sum + line.type.priceCents * line.quantity, 0);

    const order = await tx.dayPassOrder.create({
      data: {
        eventId: event.id,
        confirmationCode: generateConfirmationCode(),
        buyerName: input.buyerName,
        buyerEmail: input.buyerEmail,
        totalCents,
        holdExpiresAt: holdExpiresAt(now, settings.holdMinutes),
        clientRequestId: input.clientRequestId,
        requestFingerprint: fingerprint,
        lines: {
          create: lines.map((line) => ({
            eventId: event.id, typeId: line.type.id, nameSnapshot: line.type.name, validOnSnapshot: line.type.validOn,
            unitPriceCentsSnapshot: line.type.priceCents, quantity: line.quantity, lineTotalCents: line.type.priceCents * line.quantity,
          })),
        },
      },
      include: { lines: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    });
    // No buyer name or email in the audit trail: ids, counts and the total only.
    await writeAuditLog({
      eventId: event.id, action: "DAY_PASS_ORDER_PLACED", entityType: "DayPassOrder", entityId: order.id,
      summary: "A buyer placed an unpaid day pass order.",
      metadata: { passCount: requested, totalCents, holdExpiresAt: order.holdExpiresAt.toISOString() },
    }, tx);
    return confirmation(order, settings.holdMinutes, event.timezone, false);
  });
}

function confirmation(
  order: { confirmationCode: string; totalCents: number; holdExpiresAt: Date; lines: Array<{ nameSnapshot: string; validOnSnapshot: Date; quantity: number; unitPriceCentsSnapshot: number; lineTotalCents: number }> },
  holdMinutes: number | null,
  timeZone: string,
  replayed: boolean,
): DayPassConfirmation {
  return {
    replayed, confirmationCode: order.confirmationCode, totalCents: order.totalCents, holdExpiresAt: order.holdExpiresAt.toISOString(), holdMinutes, timeZone,
    lines: order.lines.map((line) => ({ name: line.nameSnapshot, validOn: dayString(line.validOnSnapshot), quantity: line.quantity, unitPriceCents: line.unitPriceCentsSnapshot, lineTotalCents: line.lineTotalCents })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Staff side. The caller (the route or the page) has already checked MANAGE_FINANCE; nothing here checks who is asking.

export type StaffDayPassType = { id: string; name: string; validOn: string; priceCents: number; quantityLimit: number; unpaidHoldLimit: number; isActive: boolean; paid: number; heldUnpaid: number; remaining: number; hasOrders: boolean };
export type StaffDayPassOrder = {
  id: string; createdAt: string; confirmationCode: string; buyerName: string | null; buyerEmail: string | null; status: DayPassOrderStatusValue; displayStatus: DayPassDisplayStatus;
  totalCents: number; holdExpiresAt: string; paymentLine: string | null; paidAt: string | null; cancelReason: string | null; canClearBuyer: boolean; buyerCleared: boolean;
  lines: Array<{ id: string; name: string; validOn: string; quantity: number; unitPriceCents: number; lineTotalCents: number }>;
};
export type DayPassOrderSort = { key: "date" | "code" | "purchaser" | "total" | "status"; dir: "asc" | "desc" };
export type StaffDayPassDashboard = {
  enabled: boolean; holdMinutes: number | null; maxUnpaidPerEmail: number | null; types: StaffDayPassType[];
  orders: { items: StaffDayPassOrder[]; total: number; page: number; pageCount: number; from: number; to: number };
};

const PAGE_SIZE = 25;

function orderBy(sort: DayPassOrderSort): Prisma.DayPassOrderOrderByWithRelationInput[] {
  const dir = sort.dir;
  const tie: Prisma.DayPassOrderOrderByWithRelationInput = { id: "asc" };
  switch (sort.key) {
    case "code": return [{ confirmationCode: dir }, tie];
    case "purchaser": return [{ buyerName: { sort: dir, nulls: "last" } }, { createdAt: "desc" }, tie];
    case "total": return [{ totalCents: dir }, { createdAt: "desc" }, tie];
    case "status": return [{ status: dir }, { holdExpiresAt: dir }, { createdAt: "desc" }, tie];
    default: return [{ createdAt: dir }, tie];
  }
}

/** The staff page's data. Orders are paged and sorted in the database: only one page of them is ever loaded. */
export async function getDayPassDashboard(eventId: string, options: { page?: number; sort?: DayPassOrderSort } = {}, now: Date = new Date()): Promise<StaffDayPassDashboard> {
  const prisma = getPrisma();
  const empty = { items: [], total: 0, page: 1, pageCount: 1, from: 0, to: 0 };
  const moduleRow = await prisma.eventModule.findUnique({ where: { eventId_moduleKey: { eventId, moduleKey: DAY_PASSES_MODULE_KEY } }, select: { id: true } });
  if (!moduleRow) return { enabled: false, holdMinutes: null, maxUnpaidPerEmail: null, types: [], orders: empty };
  const total = await prisma.dayPassOrder.count({ where: { eventId } });
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(options.page ?? 1) || 1), pageCount);
  const [settings, types, orders] = await Promise.all([
    prisma.dayPassSettings.findUnique({ where: { eventId }, select: { holdMinutes: true, maxUnpaidPerEmail: true } }),
    prisma.dayPassType.findMany({ where: { eventId }, orderBy: [{ validOn: "asc" }, { name: "asc" }], include: { _count: { select: { lines: true } } } }),
    prisma.dayPassOrder.findMany({ where: { eventId }, orderBy: orderBy(options.sort ?? { key: "date", dir: "desc" }), skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, include: { lines: { where: { eventId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } }),
  ]);
  const held = await heldByType(prisma, types.map((type) => type.id), now);
  const paidRows = await prisma.dayPassOrderLine.groupBy({ by: ["typeId"], where: { eventId, order: { status: "PAID" } }, _sum: { quantity: true } });
  const paid = new Map(paidRows.map((row) => [row.typeId, row._sum.quantity ?? 0]));
  return {
    enabled: true,
    holdMinutes: settings?.holdMinutes ?? null,
    maxUnpaidPerEmail: settings?.maxUnpaidPerEmail ?? null,
    types: types.map((type) => {
      const total = heldTotal(held, type.id);
      const paidTotal = paid.get(type.id) ?? 0;
      return { id: type.id, name: type.name, validOn: dayString(type.validOn), priceCents: type.priceCents, quantityLimit: type.quantityLimit, unpaidHoldLimit: type.unpaidHoldLimit, isActive: type.isActive, paid: paidTotal, heldUnpaid: total - paidTotal, remaining: remainingPasses(type.quantityLimit, total), hasOrders: type._count.lines > 0 };
    }),
    orders: {
      total, page, pageCount, from: total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1, to: Math.min(total, page * PAGE_SIZE),
      items: orders.map((order) => ({
        id: order.id, createdAt: order.createdAt.toISOString(), confirmationCode: order.confirmationCode, buyerName: order.buyerName, buyerEmail: order.buyerEmail,
        status: order.status, displayStatus: displayStatus(order, now), totalCents: order.totalCents, holdExpiresAt: order.holdExpiresAt.toISOString(),
        paymentLine: dayPassPaymentLine({ status: order.status, method: order.paymentMethod, reference: order.paymentReference }),
        paidAt: order.paidAt?.toISOString() ?? null, cancelReason: order.cancelReason, canClearBuyer: canClearBuyer(order, now), buyerCleared: order.buyerClearedAt !== null,
        lines: order.lines.map((line) => ({ id: line.id, name: line.nameSnapshot, validOn: dayString(line.validOnSnapshot), quantity: line.quantity, unitPriceCents: line.unitPriceCentsSnapshot, lineTotalCents: line.lineTotalCents })),
      })),
    },
  };
}

export type DayPassMoneySummary = {
  paidCents: number; paidOrders: number;
  /** Unpaid orders still holding their passes. They are not money yet; finance should record or cancel them before closing. */
  unpaidHeldOrders: number; unpaidHeldCents: number;
};

/** Day pass money for the event money report and closeout: kept apart from registration totals. Null when the module is off or has no orders. */
export async function getDayPassMoneySummary(eventId: string, now: Date = new Date()): Promise<DayPassMoneySummary | null> {
  const prisma = getPrisma();
  const moduleRow = await prisma.eventModule.findUnique({ where: { eventId_moduleKey: { eventId, moduleKey: DAY_PASSES_MODULE_KEY } }, select: { id: true } });
  if (!moduleRow) return null;
  const [paid, unpaid] = await Promise.all([
    prisma.dayPassOrder.aggregate({ where: { eventId, status: "PAID" }, _sum: { totalCents: true }, _count: true }),
    prisma.dayPassOrder.aggregate({ where: { eventId, status: "PENDING", holdExpiresAt: { gt: now } }, _sum: { totalCents: true }, _count: true }),
  ]);
  if (paid._count === 0 && unpaid._count === 0) return null;
  return { paidCents: paid._sum.totalCents ?? 0, paidOrders: paid._count, unpaidHeldOrders: unpaid._count, unpaidHeldCents: unpaid._sum.totalCents ?? 0 };
}

export async function saveDayPassSettings(eventId: string, actorUserId: string, input: DayPassSettingsInput) {
  return getPrisma().$transaction(async (tx) => {
    await requireModuleOn(tx, eventId);
    const before = await tx.dayPassSettings.findUnique({ where: { eventId }, select: { holdMinutes: true, maxUnpaidPerEmail: true } });
    await tx.dayPassSettings.upsert({
      where: { eventId },
      create: { eventId, holdMinutes: input.holdMinutes, maxUnpaidPerEmail: input.maxUnpaidPerEmail, updatedByUserId: actorUserId },
      update: { holdMinutes: input.holdMinutes, maxUnpaidPerEmail: input.maxUnpaidPerEmail, updatedByUserId: actorUserId },
    });
    await writeAuditLog({
      eventId, actorUserId, action: "DAY_PASS_SETTINGS_SAVED", entityType: "DayPassSettings", entityId: eventId,
      summary: "Set the day pass hold time and order limit.",
      metadata: { fromMinutes: before?.holdMinutes ?? null, toMinutes: input.holdMinutes, fromOrderLimit: before?.maxUnpaidPerEmail ?? null, toOrderLimit: input.maxUnpaidPerEmail },
    }, tx);
    return { holdMinutes: input.holdMinutes, maxUnpaidPerEmail: input.maxUnpaidPerEmail };
  });
}

async function assertDateInEvent(tx: Client, eventId: string, validOn: string) {
  const event = await tx.event.findUnique({ where: { id: eventId }, select: { startsAt: true, endsAt: true, timezone: true } });
  if (!event) throw new DayPassError("EVENT_NOT_FOUND", "That event was not found.", 404);
  if (!dayWithinEvent(validOn, event.startsAt, event.endsAt, event.timezone)) {
    throw new DayPassError("DATE_OUTSIDE_EVENT", "That day is outside the event's dates. Choose a day the event is held.", 409);
  }
}

export async function createDayPassType(eventId: string, actorUserId: string, input: DayPassTypeCreateInput) {
  try {
    return await getPrisma().$transaction(async (tx) => {
      await requireModuleOn(tx, eventId);
      await assertDateInEvent(tx, eventId, input.validOn);
      const type = await tx.dayPassType.create({ data: { eventId, name: input.name, validOn: dayDate(input.validOn), priceCents: input.priceCents, quantityLimit: input.quantityLimit, unpaidHoldLimit: input.unpaidHoldLimit } });
      await writeAuditLog({
        eventId, actorUserId, action: "DAY_PASS_TYPE_CREATED", entityType: "DayPassType", entityId: type.id,
        summary: "Added a day pass type.", metadata: { validOn: input.validOn, priceCents: input.priceCents, quantityLimit: input.quantityLimit, unpaidHoldLimit: input.unpaidHoldLimit },
      }, tx);
      return { id: type.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new DayPassError("DUPLICATE_TYPE", "A pass with that name and date already exists.", 409);
    throw error;
  }
}

/**
 * Edits a type. A new price applies to later orders only (each order line keeps the price it was sold at). The limit may
 * not go below what paid and held orders already have, the unpaid hold limit may not exceed the quantity limit, and the
 * date may not change once any order has the type: all checked under the type's row lock, so a sale cannot slip in
 * between the check and the write.
 */
export async function updateDayPassType(eventId: string, typeId: string, actorUserId: string, input: DayPassTypeUpdateInput, now?: Date) {
  try {
    return await getPrisma().$transaction(async (tx) => {
      await requireModuleOn(tx, eventId);
      await lockTypes(tx, eventId, [typeId]);
      const at = now ?? new Date();
      const type = await tx.dayPassType.findFirst({ where: { id: typeId, eventId }, include: { _count: { select: { lines: true } } } });
      if (!type) throw new DayPassError("TYPE_NOT_FOUND", "That pass was not found.", 404);
      if (input.validOn !== undefined && input.validOn !== dayString(type.validOn)) {
        if (type._count.lines > 0) throw new DayPassError("DATE_LOCKED", "This pass already has orders, so its date can't change. Switch it off and add a new pass for the other day.", 409);
        await assertDateInEvent(tx, eventId, input.validOn);
      }
      if (input.quantityLimit !== undefined) {
        const held = heldTotal(await heldByType(tx, [typeId], at), typeId);
        if (input.quantityLimit < held) throw new DayPassError("LIMIT_BELOW_SOLD", `${held} ${held === 1 ? "pass is" : "passes are"} already paid for or held, so the limit can't go below ${held}.`, 409);
      }
      const quantityLimit = input.quantityLimit ?? type.quantityLimit;
      const unpaidHoldLimit = input.unpaidHoldLimit ?? type.unpaidHoldLimit;
      if (unpaidHoldLimit > quantityLimit) throw new DayPassError("UNPAID_LIMIT_ABOVE_QUANTITY", "The unpaid hold limit can't be above the quantity limit.", 409);
      await tx.dayPassType.update({
        where: { id: typeId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.validOn !== undefined ? { validOn: dayDate(input.validOn) } : {}),
          ...(input.priceCents !== undefined ? { priceCents: input.priceCents } : {}),
          ...(input.quantityLimit !== undefined ? { quantityLimit: input.quantityLimit } : {}),
          ...(input.unpaidHoldLimit !== undefined ? { unpaidHoldLimit: input.unpaidHoldLimit } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      await writeAuditLog({
        eventId, actorUserId, action: "DAY_PASS_TYPE_UPDATED", entityType: "DayPassType", entityId: typeId,
        summary: input.isActive === false ? "Switched a day pass type off." : input.isActive === true && Object.keys(input).length === 1 ? "Switched a day pass type on." : "Changed a day pass type.",
        metadata: { changed: Object.keys(input), priceCentsFrom: input.priceCents !== undefined ? type.priceCents : null, priceCentsTo: input.priceCents ?? null, quantityLimitFrom: input.quantityLimit !== undefined ? type.quantityLimit : null, quantityLimitTo: input.quantityLimit ?? null, unpaidHoldLimitFrom: input.unpaidHoldLimit !== undefined ? type.unpaidHoldLimit : null, unpaidHoldLimitTo: input.unpaidHoldLimit ?? null },
      }, tx);
      return { id: typeId };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new DayPassError("DUPLICATE_TYPE", "A pass with that name and date already exists.", 409);
    throw error;
  }
}

export type DayPassOrderActionResult = { replayed: boolean; order: { id: string; status: DayPassOrderStatusValue; paymentLine: string | null } };

/**
 * Mark paid, cancel an unpaid order, or clear the buyer's details from an order that was never paid. It records what
 * staff already know: it never calls Square, never charges a card and never refunds, and a paid order cannot be cancelled
 * here. The order row is locked first, so two clicks at once give one winner and the other an "already changed" answer (or
 * the stored result when it was the same submission retried). Marking paid always locks the order's pass types and
 * recounts what others hold, then reads the time, so a payment can never push a type over its limit however the hold stands.
 */
export async function applyDayPassOrderAction(eventId: string, orderId: string, actorUserId: string, input: DayPassOrderActionInput, fixedNow?: Date): Promise<DayPassOrderActionResult> {
  let messageId: string | null = null;
  const outcome = await getPrisma().$transaction(async (tx) => {
    await requireModuleOn(tx, eventId);
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "DayPassOrder" WHERE "id" = ${orderId} AND "eventId" = ${eventId} FOR UPDATE`;
    if (locked.length === 0) throw new DayPassError("ORDER_NOT_FOUND", "That day pass order was not found.", 404);
    const order = await tx.dayPassOrder.findFirstOrThrow({ where: { id: orderId, eventId }, include: { lines: { select: { typeId: true, quantity: true, nameSnapshot: true } } } });
    const result = (status: DayPassOrderStatusValue) => ({ id: orderId, status, paymentLine: dayPassPaymentLine({ status, method: order.paymentMethod, reference: order.paymentReference }) });

    if (input.action === "CLEAR_BUYER") {
      if (order.actionRequestId === input.clientRequestId && order.buyerClearedAt) return { replayed: true, order: result(order.status) };
      const now = fixedNow ?? new Date();
      if (!canClearBuyer(order, now)) throw new DayPassError("CANNOT_CLEAR", "Buyer details can be cleared only from an order that was never paid and no longer holds passes.", 409);
      // A lapsed unpaid order is closed in the same step, so a cleared order can never be paid later.
      const closing = order.status === "PENDING";
      await tx.dayPassOrder.update({
        where: { id: orderId },
        data: { buyerName: null, buyerEmail: null, requestFingerprint: `cleared:${randomUUID()}`, buyerClearedAt: now, buyerClearedByUserId: actorUserId, actionRequestId: input.clientRequestId, cancelReason: null, ...(closing ? { status: "CANCELLED", cancelledAt: now, cancelledByUserId: actorUserId, cancelReason: "Hold ended; buyer details cleared." } : {}) },
      });
      await removeDayPassCancelEmails(tx, eventId, [orderId]);
      await writeAuditLog({
        eventId, actorUserId, action: "DAY_PASS_BUYER_CLEARED", entityType: "DayPassOrder", entityId: orderId,
        summary: "Cleared the buyer's details from a day pass order that was never paid.", metadata: { fromStatus: order.status, closedHold: closing },
      }, tx);
      return { replayed: false, order: result(closing ? "CANCELLED" : order.status) };
    }

    const target = input.action === "MARK_PAID" ? "PAID" : "CANCELLED";
    if (order.actionRequestId === input.clientRequestId) {
      if (order.status === target) return { replayed: true, order: result(order.status) };
      throw new DayPassError("ORDER_NOT_ACTIONABLE", "That request was already used for a different change. Reload the page and try again.", 409);
    }
    const plan = planDayPassOrderAction(input.action, order.status);
    if (!plan.ok) throw new DayPassError(plan.code, plan.message, 409);
    if (order.buyerClearedAt) throw new DayPassError("ORDER_NOT_ACTIONABLE", "This order's buyer details were cleared, so it can't be changed.", 409);

    let now = fixedNow ?? new Date();
    if (input.action === "MARK_PAID") {
      await assertEventOpenForMoney(tx, eventId, "staff");
      // Always lock and recount (never skipped because a hold looks live), then read the time under the locks.
      await lockTypes(tx, eventId, order.lines.map((line) => line.typeId));
      now = fixedNow ?? new Date();
      const held = await heldByType(tx, order.lines.map((line) => line.typeId), now, orderId);
      const limits = await tx.dayPassType.findMany({ where: { eventId, id: { in: order.lines.map((line) => line.typeId) } }, select: { id: true, quantityLimit: true } });
      for (const line of order.lines) {
        const limit = limits.find((type) => type.id === line.typeId)?.quantityLimit ?? 0;
        if (remainingPasses(limit, heldTotal(held, line.typeId)) < line.quantity) {
          throw new DayPassError("STOCK_GONE", `There aren't enough ${line.nameSnapshot} passes left for this order. Cancel this order instead.`, 409);
        }
      }
    }

    const method = input.action === "MARK_PAID" ? input.method : null;
    const reference = input.action === "MARK_PAID" && input.method !== "CASH" ? input.reference ?? null : null;
    await tx.dayPassOrder.update({
      where: { id: orderId },
      data: input.action === "MARK_PAID"
        ? { status: "PAID", paymentMethod: method, paymentReference: reference, paidAt: now, paidByUserId: actorUserId, actionRequestId: input.clientRequestId }
        : { status: "CANCELLED", cancelledAt: now, cancelledByUserId: actorUserId, cancelReason: input.reason, actionRequestId: input.clientRequestId },
    });
    // No buyer details and no free-text reason in the audit trail: the reason stays on the order, which staff can read.
    await writeAuditLog({
      eventId, actorUserId, action: input.action === "MARK_PAID" ? "DAY_PASS_ORDER_MARKED_PAID" : "DAY_PASS_ORDER_CANCELLED", entityType: "DayPassOrder", entityId: orderId,
      summary: input.action === "MARK_PAID" ? `Recorded a ${method === "CARD_REFERENCE" ? "card (Square)" : (method ?? "").toLowerCase()} payment on a day pass order.` : "Cancelled an unpaid day pass order.",
      metadata: { fromStatus: order.status, toStatus: plan.to, method, amountCents: input.action === "MARK_PAID" ? order.totalCents : null, holdHadLapsed: order.holdExpiresAt.getTime() <= now.getTime() },
    }, tx);
    if (input.action === "CANCEL" && input.emailReason && order.buyerEmail) {
      messageId = await queueEventDecisionEmail(tx, {
        eventId, registrationId: null, buyer: { email: order.buyerEmail, name: order.buyerName ?? "" },
        templateKey: "DAY_PASS_ORDER_CANCELLED", heading: "Your day pass order was cancelled",
        paragraphs: [`The event team cancelled your day pass order ${order.confirmationCode}.`], reason: input.reason,
        decisionKey: `day-pass-order-cancelled:${orderId}`, metadata: { dayPassOrderId: orderId },
      });
    }
    return { replayed: false, order: { id: orderId, status: plan.to, paymentLine: dayPassPaymentLine({ status: plan.to, method, reference }) } };
  });
  await deliverEventDecisionEmail(messageId);
  return outcome;
}
