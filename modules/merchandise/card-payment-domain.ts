import { createHash } from "node:crypto";
import { z } from "zod";
import { processingFeeForSubtotal, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { registrationMerchandiseSchema } from "@/modules/merchandise/registration-order-schema";

/** Pure rules for paying a merchandise order by Square card (#147). The browser never supplies an amount that is used. */

/** How long an unanswered card request (Square never confirmed, no webhook) holds its place before it is given up. */
export const staleMerchandisePaymentMs = 60 * 60 * 1000;

/** Shown for a retry of a request that was given up and that Square does not (yet) show: never invites paying again at once. */
export const merchandiseNotConfirmedMessage = "We could not confirm the first payment. Check your card statement or contact the office before paying again.";

/** An order made by buying after registration exists only to be paid now, so a failed payment cancels it. */
export const purchaseOrderRequestPrefix = "purchase:";
export function isPurchaseOrder(clientRequestId: string) {
  return clientRequestId.startsWith(purchaseOrderRequestPrefix);
}

const lines = registrationMerchandiseSchema.min(1, "Choose at least one item.");

export const merchandiseQuoteInputSchema = z.strictObject({ action: z.literal("quote"), lines });

const payShape = z.strictObject({
  action: z.literal("pay"),
  idempotencyKey: z.string().uuid("Reload the page and try again."),
  sourceId: z.string().trim().min(1).max(512),
  /** The server's quote as the buyer saw it. Only compared: a different total today is refused, never charged. */
  expectedTotalCents: z.number().int().positive(),
  orderId: z.string().trim().min(1).max(64).optional(),
  lines: lines.optional(),
});
export const merchandisePayInputSchema = payShape.refine((value) => Boolean(value.orderId) !== Boolean(value.lines), "Choose an order or items to buy.");
export const merchandiseCardRequestSchema = z.union([merchandiseQuoteInputSchema, merchandisePayInputSchema]);
export type MerchandisePayInput = z.infer<typeof merchandisePayInputSchema>;

export function merchandiseRequestFingerprint(input: Pick<MerchandisePayInput, "orderId" | "lines">) {
  const chosen = input.lines
    ? input.lines.map((line) => `${line.variantId}x${line.quantity}`).sort().join(",")
    : `order:${input.orderId}`;
  return createHash("sha256").update(chosen).digest("hex");
}

export function merchandiseProviderIdempotencyKey(registrationId: string, clientKey: string) {
  return `merch_${createHash("sha256").update(`merchandise:${registrationId}:${clientKey}`).digest("hex").slice(0, 34)}`;
}

/**
 * The card fee added to a merchandise payment: only for lines priced "passed to buyer", at the rate the registration's
 * own form already approved for card payments. No new rate is introduced here; with no card fee on the form it is zero.
 */
export function merchandiseCardFeeCents(
  formDefinition: unknown,
  lines: ReadonlyArray<{ feePolicySnapshot: string; lineTotalCents: number }>,
) {
  const parsed = registrationFormDefinitionSchema.safeParse(formDefinition);
  if (!parsed.success) return 0;
  const passed = lines.filter((line) => line.feePolicySnapshot === "PASSED_TO_BUYER").reduce((sum, line) => sum + line.lineTotalCents, 0);
  return processingFeeForSubtotal(parsed.data.payment, passed, true);
}

export type MerchandiseReviewReason = "AMOUNT_MISMATCH" | "SECOND_PAYMENT" | "ORDER_NOT_PAYABLE" | "REGISTRATION_CANCELLED" | "OUT_OF_STOCK" | "EVENT_CLOSED" | "POSSIBLE_DUPLICATE";

export const merchandiseReviewWords: Record<MerchandiseReviewReason, string> = {
  AMOUNT_MISMATCH: "Square's amount differs from the quote",
  SECOND_PAYMENT: "Square took a second payment",
  ORDER_NOT_PAYABLE: "Square took a payment for an order that was not waiting for one",
  REGISTRATION_CANCELLED: "Paid after the registration was cancelled",
  OUT_OF_STOCK: "Paid after the items were released and sold",
  EVENT_CLOSED: "Paid after the event was closed",
  POSSIBLE_DUPLICATE: "Possible duplicate: a late payment arrived after another one was started",
};
