import "server-only";

import type { ClubPaymentProviderAdapter } from "@/modules/club-payments/provider";
import { createSquareOAuthAdapter } from "@/modules/club-payments/square-oauth-adapter";
import { createPayPalOnboardingAdapter } from "@/modules/club-payments/paypal-onboarding-adapter";
import { createStripeOAuthAdapter } from "@/modules/club-payments/stripe-oauth-adapter";

/**
 * Which adapter serves which provider (#2093). A provider with no line here cannot have a connection started.
 */
let square: ClubPaymentProviderAdapter | null = null;
let stripe: ClubPaymentProviderAdapter | null = null;
let paypal: ClubPaymentProviderAdapter | null = null;

export function getClubPaymentAdapter(provider: string): ClubPaymentProviderAdapter | null {
  if (provider === "SQUARE") {
    square ??= createSquareOAuthAdapter();
    return square;
  }
  if (provider === "STRIPE") {
    stripe ??= createStripeOAuthAdapter();
    return stripe;
  }
  if (provider === "PAYPAL") {
    paypal ??= createPayPalOnboardingAdapter();
    return paypal;
  }
  return null;
}
