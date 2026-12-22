import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  CAMP_STORE_MODULE_KEY,
  MAX_STOCK,
  importInputSchema,
  itemArchiveSchema,
  itemInputSchema,
  movementDelta,
  movementInputSchema,
  type CampStoreItemView,
  type MerchandiseChoice,
  type MovementView,
} from "@/modules/camp-store/domain";
import { isModuleEnabled } from "@/modules/event-modules/service";

export type CampStoreErrorCode = "OFF" | "NOT_FOUND" | "ARCHIVED" | "NOT_ENOUGH_STOCK" | "TOO_MUCH_STOCK" | "REQUEST_REUSED";
export class CampStoreError extends Error {
  constructor(public readonly code: CampStoreErrorCode, message: string) {
    super(message);
    this.name = "CampStoreError";
  }
}

const notFound = () => new CampStoreError("NOT_FOUND", "That item is not in this event's camp store.");

/** Refuses a read or write while the module is off. Turning it off keeps every item and movement. */
export async function requireCampStoreOn(eventId: string) {
  if (!(await isModuleEnabled(eventId, CAMP_STORE_MODULE_KEY))) throw new CampStoreError("OFF", "The camp store is off for this event.");
}

type ItemRow = Prisma.CampStoreItemGetPayload<object>;
function toItem(row: ItemRow): CampStoreItemView {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    priceCents: row.priceCents,
    taxable: row.taxable,
    sku: row.sku,
    lowStockLevel: row.lowStockLevel,
    isArchived: row.isArchived,
    onHand: row.onHand,
    fromMerchandise: row.merchandiseVariantId !== null,
  };
}

export async function listItems(eventId: string): Promise<CampStoreItemView[]> {
  const rows = await getPrisma().campStoreItem.findMany({ where: { eventId }, orderBy: [{ isArchived: "asc" }, { name: "asc" }] });
  return rows.map(toItem);
}

export async function createItem(eventId: string, actorUserId: string, input: unknown): Promise<CampStoreItemView> {
  const data = itemInputSchema.parse(input);
  return getPrisma().$transaction(async (tx) => {
    const row = await tx.campStoreItem.create({ data: { eventId, ...data } });
    await writeAuditLog({ eventId, actorUserId, action: "CAMP_STORE_ITEM_CREATED", entityType: "CampStoreItem", entityId: row.id, summary: "Added a camp store item." }, tx);
    return toItem(row);
  });
}

/** Changes the item's details. Never archives or restores: that is `setItemArchived`. */
export async function updateItem(eventId: string, actorUserId: string, itemId: string, input: unknown): Promise<CampStoreItemView> {
  const data = itemInputSchema.parse(input);
  return getPrisma().$transaction(async (tx) => {
    const current = await tx.campStoreItem.findFirst({ where: { id: itemId, eventId } });
    if (!current) throw notFound();
    const row = await tx.campStoreItem.update({ where: { id: current.id }, data });
    await writeAuditLog({ eventId, actorUserId, action: "CAMP_STORE_ITEM_UPDATED", entityType: "CampStoreItem", entityId: row.id, summary: "Changed a camp store item.", metadata: { priceCentsBefore: current.priceCents, priceCentsAfter: row.priceCents } }, tx);
    return toItem(row);
  });
}

/** Archives or restores, and nothing else. */
export async function setItemArchived(eventId: string, actorUserId: string, itemId: string, input: unknown): Promise<CampStoreItemView> {
  const { isArchived } = itemArchiveSchema.parse(input);
  return getPrisma().$transaction(async (tx) => {
    const current = await tx.campStoreItem.findFirst({ where: { id: itemId, eventId } });
    if (!current) throw notFound();
    if (current.isArchived === isArchived) return toItem(current);
    const row = await tx.campStoreItem.update({ where: { id: current.id }, data: { isArchived } });
    await writeAuditLog({ eventId, actorUserId, action: isArchived ? "CAMP_STORE_ITEM_ARCHIVED" : "CAMP_STORE_ITEM_RESTORED", entityType: "CampStoreItem", entityId: row.id, summary: isArchived ? "Archived a camp store item." : "Restored a camp store item." }, tx);
    return toItem(row);
  });
}

/** Sizes and options of this event's merchandise that have a price. Read only: merchandise itself is never changed here. */
export async function listMerchandiseChoices(eventId: string): Promise<MerchandiseChoice[]> {
  const prisma = getPrisma();
  const [products, added] = await Promise.all([
    prisma.merchandiseProduct.findMany({
      where: { eventId, isArchived: false },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: {
        name: true,
        variants: {
          where: { isArchived: false },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
          select: { id: true, label: true, availability: { orderBy: { versionNumber: "desc" }, take: 1, select: { priceCents: true } } },
        },
      },
    }),
    prisma.campStoreItem.findMany({ where: { eventId, merchandiseVariantId: { not: null } }, select: { merchandiseVariantId: true } }),
  ]);
  const taken = new Set(added.map((row) => row.merchandiseVariantId));
  return products.flatMap((product) => product.variants.flatMap((variant) => {
    const price = variant.availability[0]?.priceCents;
    return price === undefined ? [] : [{ variantId: variant.id, name: `${product.name} - ${variant.label}`, priceCents: price, alreadyAdded: taken.has(variant.id) }];
  }));
}

/** Copies name, size, price, taxable mark and SKU into new store items. A size already added is skipped, so a double submit adds it once. */
export async function importFromMerchandise(eventId: string, actorUserId: string, input: unknown): Promise<{ added: number }> {
  const { variantIds } = importInputSchema.parse(input);
  return getPrisma().$transaction(async (tx) => {
    // Scoped to this event: another event's variant id matches nothing.
    const variants = await tx.merchandiseProductVariant.findMany({
      where: { id: { in: variantIds }, isArchived: false, product: { eventId, isArchived: false } },
      select: { id: true, label: true, sku: true, product: { select: { name: true } }, availability: { orderBy: { versionNumber: "desc" }, take: 1, select: { priceCents: true, taxTreatment: true } } },
    });
    if (variants.length === 0) throw new CampStoreError("NOT_FOUND", "Those merchandise items are not available to add.");
    const data = variants.flatMap((variant) => {
      const terms = variant.availability[0];
      return terms === undefined ? [] : [{ eventId, merchandiseVariantId: variant.id, name: `${variant.product.name} - ${variant.label}`, category: "Merchandise", priceCents: terms.priceCents, taxable: terms.taxTreatment === "TAXABLE", sku: variant.sku }];
    });
    const { count } = await tx.campStoreItem.createMany({ data, skipDuplicates: true });
    if (count > 0) {
      await writeAuditLog({ eventId, actorUserId, action: "CAMP_STORE_ITEMS_IMPORTED", entityType: "Event", entityId: eventId, summary: `Added ${count} camp store item${count === 1 ? "" : "s"} from merchandise.`, metadata: { count } }, tx);
    }
    return { added: count };
  });
}

/**
 * Appends one stock movement and updates the cached count in the same transaction. The item row is locked first, so two
 * people recording at once take turns and the count can never go below zero; the same `clientRequestId` records once.
 */
export async function recordMovement(eventId: string, actorUserId: string, itemId: string, input: unknown): Promise<{ item: CampStoreItemView; replayed: boolean }> {
  const movement = movementInputSchema.parse(input);
  const reused = () => new CampStoreError("REQUEST_REUSED", "That was already recorded differently. Reload the page and try again.");
  try {
    return await getPrisma().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CampStoreItem" WHERE "id" = ${itemId} AND "eventId" = ${eventId} FOR UPDATE`;
      const item = await tx.campStoreItem.findFirst({ where: { id: itemId, eventId } });
      if (!item) throw notFound();
      const earlier = await tx.campStoreStockMovement.findUnique({ where: { eventId_clientRequestId: { eventId, clientRequestId: movement.clientRequestId } } });
      if (earlier) {
        const same = earlier.itemId === item.id && earlier.type === movement.type && earlier.reason === movement.reason
          && (movement.type === "COUNT_CORRECTION" ? earlier.balanceAfter === movement.quantity : earlier.quantityDelta === movementDelta(movement.type, movement.quantity, 0));
        if (!same) throw reused();
        return { item: toItem(item), replayed: true };
      }
      if (item.isArchived) throw new CampStoreError("ARCHIVED", "This item is archived. Restore it before changing its stock.");
      const quantityDelta = movementDelta(movement.type, movement.quantity, item.onHand);
      const balanceAfter = item.onHand + quantityDelta;
      if (balanceAfter < 0) throw new CampStoreError("NOT_ENOUGH_STOCK", `Only ${item.onHand} on hand, so that cannot be taken off.`);
      if (balanceAfter > MAX_STOCK) throw new CampStoreError("TOO_MUCH_STOCK", "That would be more stock than the store can record.");
      const created = await tx.campStoreStockMovement.create({
        data: { eventId, itemId: item.id, type: movement.type, quantityDelta, balanceAfter, reason: movement.reason, clientRequestId: movement.clientRequestId, createdByUserId: actorUserId },
      });
      const updated = await tx.campStoreItem.update({ where: { id: item.id }, data: { onHand: balanceAfter } });
      // The typed reason stays on the movement; the audit log carries ids and numbers only.
      await writeAuditLog({ eventId, actorUserId, action: "CAMP_STORE_STOCK_RECORDED", entityType: "CampStoreItem", entityId: item.id, summary: "Recorded a camp store stock movement.", metadata: { movementId: created.id, type: movement.type, quantityDelta, balanceAfter } }, tx);
      return { item: toItem(updated), replayed: false };
    });
  } catch (error) {
    // The same request id sent for two different items at once: the unique index lets one through.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw reused();
    throw error;
  }
}

/** One item's movements, newest first. */
export async function itemHistory(eventId: string, itemId: string): Promise<MovementView[]> {
  const prisma = getPrisma();
  const item = await prisma.campStoreItem.findFirst({ where: { id: itemId, eventId }, select: { id: true } });
  if (!item) throw notFound();
  const rows = await prisma.campStoreStockMovement.findMany({ where: { itemId: item.id, eventId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.createdByUserId))] } }, select: { id: true, displayName: true } });
  const names = new Map(users.map((user) => [user.id, user.displayName]));
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    quantityDelta: row.quantityDelta,
    balanceAfter: row.balanceAfter,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
    by: names.get(row.createdByUserId) ?? "A former staff member",
  }));
}
