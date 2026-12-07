import "server-only";

import type { ClubPaymentProviderAdapter } from "@/modules/club-payments/provider";
import { createSquareOAuthAdapter } from "@/modules/club-payments/square-oauth-adapter";
import { createStripeOAuthAdapter } from "@/modules/club-payments/stripe-oauth-adapter";

/**
 * Which adapter serves which provider (#2093). PayPal (#2102) adds its own line here; until then it has none, and a
 * connection for it cannot be started.
 */
let square: ClubPaymentProviderAdapter | null = null;
let stripe: ClubPaymentProviderAdapter | null = null;

export function getClubPaymentAdapter(provider: string): ClubPaymentProviderAdapter | null {
  if (provider === "SQUARE") {
    square ??= createSquareOAuthAdapter();
    return square;
  }
  if (provider === "STRIPE") {
    stripe ??= createStripeOAuthAdapter();
    return stripe;
  }
  return null;
}
