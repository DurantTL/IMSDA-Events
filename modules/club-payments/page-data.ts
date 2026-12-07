import "server-only";

import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CARD_PAYMENTS_FEATURE_KEY, type ClubPaymentCardState, type ClubPaymentProviderKey, cardStateFor } from "@/modules/club-payments/domain";
import { getLiveConnection } from "@/modules/club-payments/repository";
import { getPayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";
import { getStripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export type ClubCardPaymentsPage = {
  /** False when the club switched the feature off but a connection is still live: status and Disconnect only. */
  featureOn: boolean;
  state: ClubPaymentCardState;
  businessName: string | null;
  connectedAt: string | null;
  /** Which company the live connection is with, when there is one. */
  provider: ClubPaymentProviderKey | null;
  squareConfigured: boolean;
  /** Square's sandbox. */
  testMode: boolean;
  stripeConfigured: boolean;
  /** Stripe's test mode. */
  stripeTestMode: boolean;
  paypalConfigured: boolean;
  /** PayPal's sandbox. */
  paypalTestMode: boolean;
};

/**
 * What the club's Card payments page shows (#2093), or null: the page is for the club's director and deputy only, and only
 * while the club has Card payments on, so a registrar, a reporter and a club that has not turned it on all get "not found".
 * Dates are returned as text and nothing here carries a token.
 */
export async function loadClubCardPaymentsPage(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<ClubCardPaymentsPage | null> {
  if (!capabilities.editProfile) return null;
  const featureOn = await isClubFeatureEnabled(organizationId, CARD_PAYMENTS_FEATURE_KEY);
  const [connection, square, stripe, paypal] = [await getLiveConnection(organizationId), getSquareOAuthConfiguration(), getStripeConnectConfiguration(), getPayPalPartnerConfiguration()];
  // With the feature off the page is gone, unless a connection is still live: then it shows status and Disconnect only.
  if (!featureOn && !connection) return null;
  return {
    featureOn,
    state: cardStateFor(connection?.status ?? null),
    businessName: connection?.businessName ?? null,
    connectedAt: connection ? connection.connectedAt.toISOString() : null,
    provider: connection?.provider ?? null,
    squareConfigured: square.configured,
    testMode: square.environment === "sandbox",
    stripeConfigured: stripe.configured,
    stripeTestMode: stripe.mode === "test",
    paypalConfigured: paypal.configured,
    paypalTestMode: paypal.mode === "sandbox",
  };
}
