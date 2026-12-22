import { z } from "zod";
import { formatCents } from "@/modules/payments/format-cents";
import { toCsv } from "@/modules/reporting/csv";

/**
 * Camp store slice 1 (#94): what the store stocks and why the count changed. Pure and database-free. Nothing here, or anywhere
 * in `modules/camp-store/`, records or collects money: the price is a label, and "taxable" is a note with no tax worked out.
 */

export const CAMP_STORE_MODULE_KEY = "camp-store" as const;

/** The movements staff record in this slice. SALE and RETURN exist in the database for slice 2; nothing writes them. */
export const recordableMovementTypes = ["RECEIVED", "COUNT_CORRECTION", "DAMAGED_LOST", "ADJUSTMENT"] as const;
export type RecordableMovementType = (typeof recordableMovementTypes)[number];
export type MovementType = RecordableMovementType | "SALE" | "RETURN";

export const movementLabels: Record<MovementType, string> = {
  RECEIVED: "Received",
  COUNT_CORRECTION: "Count correction",
  DAMAGED_LOST: "Damaged or lost",
  ADJUSTMENT: "Manual adjustment",
  SALE: "Sale",
  RETURN: "Return",
};

/**
 * Sanity ceilings; the database also refuses a negative price, level or count. Name, SKU and price cover the merchandise
 * maximums (product name 160 + " - " + size 100, SKU 100), so a copied item can always be edited.
 */
export const MAX_NAME_LENGTH = 263;
export const MAX_SKU_LENGTH = 100;
export const MAX_PRICE_CENTS = 100_000_000;
export const MAX_STOCK = 1_000_000;

const whole = (what: string) => z.number({ error: `Enter ${what}.` }).int(`Use a whole number for ${what}.`);

export const itemInputSchema = z.object({
  name: z.string().trim().min(1, "Enter the item's name.").max(MAX_NAME_LENGTH, `Keep the name to ${MAX_NAME_LENGTH} characters or fewer.`),
  category: z.string().trim().min(1, "Enter a category.").max(60, "Keep the category under 60 characters."),
  priceCents: z.number({ error: "Enter a price." }).int("Enter the price in whole cents.").min(0, "The price cannot be negative.").max(MAX_PRICE_CENTS, "That price is too large."),
  taxable: z.boolean(),
  sku: z.string().trim().max(MAX_SKU_LENGTH, `Keep the SKU or barcode to ${MAX_SKU_LENGTH} characters or fewer.`).nullish().transform((value) => value || null),
  lowStockLevel: whole("the low-stock level").min(0, "The low-stock level cannot be negative.").max(MAX_STOCK, "That level is too large.").nullish().transform((value) => value ?? null),
}).strict();
export type ItemInput = z.infer<typeof itemInputSchema>;

/** Archive and restore are their own request, so an edit made from a stale form never changes it. */
export const itemArchiveSchema = z.object({ isArchived: z.boolean() }).strict();

export const importInputSchema = z.object({ variantIds: z.array(z.string().min(1).max(64)).min(1, "Choose at least one item to add.").max(200) }).strict();

/**
 * `quantity` means: how many arrived (received), how many were counted on the shelf (count correction), how many to take off
 * (damaged or lost), or the change, plus or minus (manual adjustment).
 */
export const movementInputSchema = z.object({
  type: z.enum(recordableMovementTypes, { error: "Choose what happened." }),
  quantity: whole("a quantity").min(-MAX_STOCK, "That quantity is too large.").max(MAX_STOCK, "That quantity is too large."),
  reason: z.string().trim().max(300, "Keep the reason under 300 characters.").nullish().transform((value) => value || null),
  clientRequestId: z.string().min(8).max(64),
}).strict().superRefine((value, context) => {
  const issue = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  if ((value.type === "RECEIVED" || value.type === "DAMAGED_LOST") && value.quantity < 1) issue("quantity", "Enter a quantity of 1 or more.");
  if (value.type === "COUNT_CORRECTION" && value.quantity < 0) issue("quantity", "A count cannot be negative.");
  if (value.type === "ADJUSTMENT" && value.quantity === 0) issue("quantity", "Enter how many to add, or a minus number to take off.");
  if (value.type === "ADJUSTMENT" && !value.reason) issue("reason", "Say why you are adjusting the stock.");
});
export type MovementInput = z.infer<typeof movementInputSchema>;

/** The change a movement makes to a count of `onHand`. */
export function movementDelta(type: RecordableMovementType, quantity: number, onHand: number): number {
  if (type === "COUNT_CORRECTION") return quantity - onHand;
  return type === "DAMAGED_LOST" ? -quantity : quantity;
}

export type CampStoreItemView = {
  id: string;
  name: string;
  category: string;
  priceCents: number;
  taxable: boolean;
  sku: string | null;
  lowStockLevel: number | null;
  isArchived: boolean;
  onHand: number;
  fromMerchandise: boolean;
};

/** An active item with a low-stock level is low at or under that level. */
export function isLowStock(item: Pick<CampStoreItemView, "isArchived" | "lowStockLevel" | "onHand">) {
  return !item.isArchived && item.lowStockLevel !== null && item.onHand <= item.lowStockLevel;
}

export function stockStatusLabel(item: Pick<CampStoreItemView, "isArchived" | "lowStockLevel" | "onHand">) {
  if (item.isArchived) return "Archived";
  if (item.onHand === 0) return "Out of stock";
  return isLowStock(item) ? "Low stock" : "In stock";
}

export type MovementView = {
  id: string;
  type: MovementType;
  quantityDelta: number;
  balanceAfter: number;
  reason: string | null;
  createdAt: string;
  by: string;
};

/** A merchandise size or option staff can copy into the store. */
export type MerchandiseChoice = { variantId: string; name: string; priceCents: number; alreadyAdded: boolean };

export function stockCsv(items: readonly CampStoreItemView[]) {
  return toCsv([
    ["Name", "Category", "SKU or barcode", "Price", "Taxable", "On hand", "Low-stock level", "Status"],
    ...items.map((item) => [item.name, item.category, item.sku ?? "", formatCents(item.priceCents), item.taxable ? "Yes" : "No", item.onHand, item.lowStockLevel ?? "", stockStatusLabel(item)]),
  ]);
}
