import { createHash } from "node:crypto";
import { z } from "zod";
import {
  processingFeeForSubtotal,
  registrationFormDefinitionSchema,
  type RegistrationFormDefinition,
} from "@/modules/forms/definition";

export const registrationPaymentChoices = ["CARD", "PAY_LATER"] as const;
export type RegistrationPaymentChoice =
  typeof registrationPaymentChoices[number];
const maximumStoredCents = 2_147_483_647;

export const paymentChoiceInputSchema = z.strictObject({
  choice: z.enum(registrationPaymentChoices),
  clientRequestId: z.uuid(),
  expectedPriorOperationId: z.uuid().nullable(),
});

export type PaymentChoiceInput = z.infer<typeof paymentChoiceInputSchema>;

export const paymentChoiceResultSchema = z.strictObject({
  operationId: z.uuid(),
  choice: z.enum(registrationPaymentChoices),
  baseSubtotalCents: z.number().int().safe().nonnegative().max(maximumStoredCents),
  processingFeeCents: z.number().int().safe().nonnegative().max(maximumStoredCents),
  totalCents: z.number().int().safe().nonnegative().max(maximumStoredCents),
  currency: z.literal("USD"),
});

export type PaymentChoiceResult = z.infer<
  typeof paymentChoiceResultSchema
>;

export type PromotedWaitlistPaymentChoiceView = {
  available: boolean;
  locked: boolean;
  selected: RegistrationPaymentChoice | null;
  currentOperationId: string | null;
  baseSubtotalCents: number;
  cardProcessingFeeCents: number;
  cardTotalCents: number;
  payLaterTotalCents: number;
  /** False when online card payment cannot be taken right now (#1405): only pay later is offered. Absent means available. */
  cardAvailable?: boolean;
};

const waitlistPricingSnapshotSchema = z.object({
  currency: z.literal("USD"),
  subtotalCents: z.number().int().safe().nonnegative().max(maximumStoredCents),
}).passthrough();

export function paymentConfigurationFromDefinition(
  definitionValue: unknown,
) {
  const parsed = registrationFormDefinitionSchema.safeParse(definitionValue);
  if (!parsed.success || !parsed.data.payment?.enabled) return null;
  return {
    definition: parsed.data,
    payment: parsed.data.payment,
  };
}

export function promotedWaitlistPaymentQuote(
  definitionValue: unknown,
  pricingSnapshotValue: unknown,
) {
  const configuration = paymentConfigurationFromDefinition(definitionValue);
  const pricingSnapshot = waitlistPricingSnapshotSchema.safeParse(
    pricingSnapshotValue,
  );
  if (!configuration || !pricingSnapshot.success) return null;
  const baseSubtotalCents = pricingSnapshot.data.subtotalCents;
  const cardProcessingFeeCents = processingFeeForSubtotal(
    configuration.payment,
    baseSubtotalCents,
    true,
  );
  return {
    baseSubtotalCents,
    cardProcessingFeeCents,
    cardTotalCents: baseSubtotalCents + cardProcessingFeeCents,
    payLaterTotalCents: baseSubtotalCents,
  };
}

/** The chosen card fee an amendment kept in the total because a payment had been taken on it. */
export function carriedChoiceCardFeeCents(pricingSnapshot: unknown) {
  const value = (pricingSnapshot as { choiceCardFeeCents?: unknown } | null | undefined)?.choiceCardFeeCents;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * The card fee from a payment choice that the total still holds: the choice's own fee, or, once an amendment has been
 * made since, the fee that amendment kept. Undefined when neither applies and the pricing snapshot speaks for itself.
 */
export function choiceCardFeeInTotalCents(input: {
  latestAmendment: { createdAt: Date; afterSnapshot: unknown } | null | undefined;
  latestChoice: { createdAt: Date; processingFeeCents: number } | null | undefined;
}) {
  const { latestAmendment, latestChoice } = input;
  if (latestAmendment && (!latestChoice || latestAmendment.createdAt > latestChoice.createdAt)) {
    const carried = carriedChoiceCardFeeCents((latestAmendment.afterSnapshot as { pricingSnapshot?: unknown } | null)?.pricingSnapshot);
    return carried > 0 ? carried : undefined;
  }
  return latestChoice?.processingFeeCents;
}

/**
 * What a promoted registration's payment stands on now: the quote from its latest pricing (the newest amendment's, else
 * the submission's) and the total, before adjustments and applied card fees, that pricing and the latest choice explain.
 * A card choice made before an amendment no longer has its fee in the total: `cardFeeMissing`. A shared coach's seat that
 * moved to or from this registration since that pricing (`seatChanges`) changes the subtotal without an amendment. Null
 * when the pricing or payment settings cannot be read.
 */
export function promotedWaitlistPaymentBasis(input: {
  definition: unknown;
  submissionPricingSnapshot: unknown;
  latestAmendment: { createdAt: Date; afterSnapshot: unknown } | null;
  latestChoice: {
    createdAt: Date;
    choice: string;
    baseSubtotalCents: number;
    processingFeeCents: number;
    resultingTotalCents: number;
  } | null;
  seatChanges?: ReadonlyArray<{ createdAt: Date; amountCents: number }>;
}) {
  const { latestAmendment, latestChoice } = input;
  const amended = waitlistPricingSnapshotSchema.extend({
    totalCents: z.number().int().safe().nonnegative().max(maximumStoredCents),
    processingFeeCents: z.number().int().safe().nonnegative().max(maximumStoredCents).optional(),
  }).safeParse((latestAmendment?.afterSnapshot as { pricingSnapshot?: unknown } | null)?.pricingSnapshot);
  const submitted = waitlistPricingSnapshotSchema.safeParse(input.submissionPricingSnapshot);
  const pricing = amended.success ? amended.data : submitted.success ? submitted.data : null;
  if (!pricing) return null;
  // Seat changes the latest pricing does not hold, up to a given time.
  const seatChangeCents = (after: Date | null, upTo?: Date) => (input.seatChanges ?? []).reduce((total, change) => (
    (!after || change.createdAt > after) && (!upTo || change.createdAt <= upTo) ? total + change.amountCents : total
  ), 0);
  const pricedAt = amended.success ? latestAmendment!.createdAt : null;
  const quote = promotedWaitlistPaymentQuote(
    input.definition,
    { ...pricing, subtotalCents: Math.max(pricing.subtotalCents + seatChangeCents(pricedAt), 0) },
  );
  if (!quote) return null;
  const choiceApplies = Boolean(
    latestChoice && (!amended.success || latestChoice.createdAt > latestAmendment!.createdAt),
  );
  const carriedFeeCents = amended.success
    ? carriedChoiceCardFeeCents((latestAmendment!.afterSnapshot as { pricingSnapshot?: unknown }).pricingSnapshot)
    : 0;
  const cardFeeMissing = Boolean(
    latestChoice
    && !choiceApplies
    && !carriedFeeCents
    && latestChoice.choice === "CARD"
    && quote.cardProcessingFeeCents > 0
    && !(amended.success && amended.data.processingFeeCents),
  );
  const expectedTotalCents = choiceApplies
    ? latestChoice!.resultingTotalCents + seatChangeCents(latestChoice!.createdAt)
    : amended.success
      ? amended.data.totalCents + carriedFeeCents + seatChangeCents(pricedAt)
      : quote.payLaterTotalCents;
  const choiceConsistent = !choiceApplies || (
    latestChoice!.baseSubtotalCents === pricing.subtotalCents + seatChangeCents(pricedAt, latestChoice!.createdAt)
    && latestChoice!.resultingTotalCents
      === latestChoice!.baseSubtotalCents + latestChoice!.processingFeeCents
  );
  return { quote, expectedTotalCents, choiceApplies, choiceConsistent, cardFeeMissing };
}

export function paymentChoiceQuoteForSelection(
  definition: RegistrationFormDefinition,
  baseSubtotalCents: number,
  choice: RegistrationPaymentChoice,
) {
  const processingFeeCents = choice === "CARD"
    ? processingFeeForSubtotal(definition.payment, baseSubtotalCents, true)
    : 0;
  return {
    baseSubtotalCents,
    processingFeeCents,
    totalCents: baseSubtotalCents + processingFeeCents,
  };
}

export function paymentChoiceRequestFingerprint(
  registrationId: string,
  input: PaymentChoiceInput,
) {
  return createHash("sha256").update(JSON.stringify({
    version: 1,
    registrationId,
    choice: input.choice,
    clientRequestId: input.clientRequestId,
    expectedPriorOperationId: input.expectedPriorOperationId,
  })).digest("hex");
}
