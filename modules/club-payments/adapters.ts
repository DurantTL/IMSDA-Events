import "server-only";

import type { ClubPaymentProviderAdapter } from "@/modules/club-payments/provider";
import { createSquareOAuthAdapter } from "@/modules/club-payments/square-oauth-adapter";

/**
 * Which adapter serves which provider (#2093). Stripe (#2096) and PayPal (#2102) add their own line here; until then they
 * have none, and a connection for them cannot be started.
 */
let square: ClubPaymentProviderAdapter | null = null;

export function getClubPaymentAdapter(provider: string): ClubPaymentProviderAdapter | null {
  if (provider === "SQUARE") {
    square ??= createSquareOAuthAdapter();
    return square;
  }
  return null;
}
