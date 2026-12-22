import { isChoiceFieldType } from "@/modules/forms/definition";
import type { RegistrationFormField } from "@/modules/forms/definition";

/**
 * Field types whose field-level price input the builder hides: choices are
 * priced one by one, and an address has no price row. One predicate, used by
 * the advanced panel and by `hiddenPricePatchForType`, so they cannot drift (#680).
 */
export function hidesFieldPrice(type: string): boolean {
  return isChoiceFieldType(type) || type === "ADDRESS" || type === "SIGNATURE";
}

/**
 * A price left behind when a field moves into a type that hides the price
 * input could never be seen or edited, yet is still charged (#680). Clear it,
 * and the late price (or price windows) with it. A price on an ADDRESS is never meaningful, so
 * that clears whatever the previous type was. Otherwise it clears only when
 * the type moves from one that shows the price to one that hides it; moving
 * between choice types (SELECT to RADIO) keeps what is stored, so a price
 * charged today is not silently dropped.
 */
export function hiddenPricePatchForType(
  previousType: string,
  nextType: string,
): { priceCents?: undefined; latePricing?: undefined; pricingWindows?: undefined; basePricingLabel?: undefined } {
  const cleared = { priceCents: undefined, latePricing: undefined, pricingWindows: undefined, basePricingLabel: undefined };
  if (nextType === "ADDRESS" || nextType === "SIGNATURE") return cleared;
  return hidesFieldPrice(nextType) && !hidesFieldPrice(previousType) ? cleared : {};
}

/**
 * The pricing part of the builder's type-change update. The hidden-price patch
 * is spread last, so it wins over the carried-over `latePricing`.
 */
export function pricingPatchForTypeChange(
  field: Pick<RegistrationFormField, "type" | "latePricing" | "pricingWindows" | "basePricingLabel" | "attendeeTypePricesCents">,
  nextType: string,
): Partial<Pick<RegistrationFormField, "priceCents" | "attendeeTypePricesCents" | "latePricing" | "pricingWindows" | "basePricingLabel">> {
  const changedPricingKind = isChoiceFieldType(nextType) !== isChoiceFieldType(field.type);
  return {
    latePricing: changedPricingKind ? undefined : field.latePricing,
    // Prices by attendee type (#1509) are per-person prices of a non-choice field: they do not survive a move to a choice type.
    ...(field.attendeeTypePricesCents !== undefined && (changedPricingKind || nextType === "ADDRESS" || nextType === "SIGNATURE" || nextType === "INFORMATION" || nextType === "FILE" || nextType === "ACKNOWLEDGMENT") ? { attendeeTypePricesCents: undefined } : {}),
    // Only written when the field has them, so a field without windows gets the same patch as before.
    ...(field.pricingWindows !== undefined ? { pricingWindows: changedPricingKind ? undefined : field.pricingWindows } : {}),
    ...(field.basePricingLabel !== undefined ? { basePricingLabel: changedPricingKind ? undefined : field.basePricingLabel } : {}),
    ...hiddenPricePatchForType(field.type, nextType),
  };
}
