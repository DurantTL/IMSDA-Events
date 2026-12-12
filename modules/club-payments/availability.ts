import "server-only";

import { getPrisma } from "@/lib/prisma";
import { CARD_PAYMENTS_FEATURE_KEY, type ClubPaymentProviderKey } from "@/modules/club-payments/domain";
import { clubProviderPayReady } from "@/modules/club-payments/provider-readiness";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";

/**
 * Whether a club can take a card payment right now, whichever payment company it connected (#2096), and which one. This is
 * the shared answer for anything that offers a card option for a club (a charge, a club-made form's fee): it is asked
 * fresh every time and never cached, so a pause, a disconnect or the feature being switched off shows on the next call.
 *
 * - `available`: the club has an APPROVED connection, is an active club and still has Card payments switched on.
 * - `providerReady`: the server also has what that company needs (its app settings and its webhook signing key), so a
 *   payer who is sent to pay can actually be confirmed.
 *
 * It returns no token and no account id.
 */
export type ClubCardAvailability = { available: boolean; provider: ClubPaymentProviderKey | null; providerReady: boolean };

export async function getClubCardAvailability(clubId: string): Promise<ClubCardAvailability> {
  const row = await getPrisma().clubPaymentConnection.findFirst({
    where: {
      organizationId: clubId,
      status: "APPROVED",
      organization: { ...conferenceClubWhere(), clubOptionalFeatures: { some: { featureKey: CARD_PAYMENTS_FEATURE_KEY } } },
    },
    select: { provider: true },
  });
  if (!row) return { available: false, provider: null, providerReady: false };
  return { available: true, provider: row.provider, providerReady: clubProviderPayReady(row.provider) };
}
