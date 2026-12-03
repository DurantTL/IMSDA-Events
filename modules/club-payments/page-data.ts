import "server-only";

import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CARD_PAYMENTS_FEATURE_KEY, type ClubPaymentCardState, cardStateFor } from "@/modules/club-payments/domain";
import { getLiveConnection } from "@/modules/club-payments/repository";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export type ClubCardPaymentsPage = {
  /** False when the club switched the feature off but a connection is still live: status and Disconnect only. */
  featureOn: boolean;
  state: ClubPaymentCardState;
  businessName: string | null;
  connectedAt: string | null;
  squareConfigured: boolean;
  testMode: boolean;
};

/**
 * What the club's Card payments page shows (#2093), or null: the page is for the club's director and deputy only, and only
 * while the club has Card payments on, so a registrar, a reporter and a club that has not turned it on all get "not found".
 * Dates are returned as text and nothing here carries a token.
 */
export async function loadClubCardPaymentsPage(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<ClubCardPaymentsPage | null> {
  if (!capabilities.editProfile) return null;
  const featureOn = await isClubFeatureEnabled(organizationId, CARD_PAYMENTS_FEATURE_KEY);
  const [connection, square] = [await getLiveConnection(organizationId), getSquareOAuthConfiguration()];
  // With the feature off the page is gone, unless a connection is still live: then it shows status and Disconnect only.
  if (!featureOn && !connection) return null;
  return {
    featureOn,
    state: cardStateFor(connection?.status ?? null),
    businessName: connection?.businessName ?? null,
    connectedAt: connection ? connection.connectedAt.toISOString() : null,
    squareConfigured: square.configured,
    testMode: square.environment === "sandbox",
  };
}
