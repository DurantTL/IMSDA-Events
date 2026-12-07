import "server-only";

import { RosterAccessError } from "@/modules/club-rosters/access";
import { requireClubPaymentsAccess } from "@/modules/club-payments/access";
import type { ClubPaymentProviderKey, ConnectResult } from "@/modules/club-payments/domain";
import { completeClubPaymentConnection, findOAuthStateClub, spendOAuthState } from "@/modules/club-payments/repository";
import { logWarn } from "@/lib/logger";

/**
 * Where a payment company sends the person back after the sign-in (#2093, #2096): the one callback both Square and Stripe
 * use. A browser address, so a GET; it changes nothing unless the `state` is one this site issued a few minutes ago for this
 * same signed-in person, club and provider, and it is spent on first use. The one-time code is exchanged here on the server
 * and never reaches a page. Every ending is a redirect to the club's Card payments page with a plain result word; nothing
 * the provider sent back is shown or logged.
 */
function back(path: string, result: ConnectResult | null) {
  const location = result ? `${path}${path.includes("?") ? "&" : "?"}result=${result}` : path;
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

export async function handleClubPaymentCallback(request: Request, provider: ClubPaymentProviderKey): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  const organizationId = state ? await findOAuthStateClub(state) : null;
  if (!organizationId) return back("/account", null);
  const page = `/account/clubs/${organizationId}/card-payments`;
  try {
    if (params.get("error")) {
      await spendOAuthState(state);
      return back(page, params.get("error") === "access_denied" ? "denied" : "failed");
    }
    if (!code) return back(page, "failed");
    const { actor } = await requireClubPaymentsAccess(organizationId, { featureRequired: true });
    const { outcome } = await completeClubPaymentConnection({ state, code, actor, organizationId, provider });
    return back(page, outcome);
  } catch (error) {
    // Signed out, wrong person or role, feature off: the page applies its own gate and says why.
    if (error instanceof RosterAccessError) return back(page, null);
    logWarn("A club card payment callback failed", { reason: error instanceof Error ? error.name : "ERROR" });
    return back(page, "failed");
  }
}
