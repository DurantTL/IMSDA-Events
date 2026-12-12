import "server-only";

import { RosterAccessError } from "@/modules/club-rosters/access";
import { requireClubPaymentsAccess } from "@/modules/club-payments/access";
import type { ClubPaymentProviderKey, ConnectResult } from "@/modules/club-payments/domain";
import { completeClubPaymentConnection, findOAuthStateClub, spendOAuthState } from "@/modules/club-payments/repository";
import { logWarn } from "@/lib/logger";

/**
 * Where a payment company sends the person back after the sign-in (#2093, #2096, #2102): the one callback Square, Stripe and PayPal
 * use. A browser address, so a GET; it changes nothing unless the `state` is one this site issued a few minutes ago for this
 * same signed-in person, club and provider, and it is spent on first use. The one-time code is exchanged here on the server
 * and never reaches a page. Every ending is a redirect to the club's Card payments page with a plain result word; nothing
 * the provider sent back is shown or logged.
 */
function back(path: string, result: ConnectResult | null) {
  const location = result ? `${path}${path.includes("?") ? "&" : "?"}result=${result}` : path;
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

/**
 * What each company calls the pieces of its redirect. PayPal sends the tracking id we gave it (our connect state) as `merchantId`
 * and the church's merchant id as `merchantIdInPayPal`; a person who declined the permission comes back with
 * `permissionsGranted=false`. The merchant id is only a cross-check: the adapter takes the account from PayPal's own answer for the state.
 */
function readRedirect(params: URLSearchParams, provider: ClubPaymentProviderKey): { state: string; code: string; error: string | null } {
  if (provider === "PAYPAL") {
    const declined = params.get("permissionsGranted") === "false" || params.get("consentStatus") === "false";
    return { state: params.get("merchantId") ?? params.get("state") ?? "", code: params.get("merchantIdInPayPal") ?? "", error: declined ? "access_denied" : null };
  }
  return { state: params.get("state") ?? "", code: params.get("code") ?? "", error: params.get("error") };
}

export async function handleClubPaymentCallback(request: Request, provider: ClubPaymentProviderKey): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const { state, code, error: providerError } = readRedirect(params, provider);
  const organizationId = state ? await findOAuthStateClub(state) : null;
  if (!organizationId) {
    // A PayPal return that carries no usable sign-up (the person declined, or the link is old) lands on the account page with a word for it.
    if (provider === "PAYPAL") return back(`/account?paypal=${providerError ? "declined" : "expired"}`, null);
    return back("/account", null);
  }
  const page = `/account/clubs/${organizationId}/card-payments`;
  try {
    if (providerError) {
      await spendOAuthState(state);
      return back(page, providerError === "access_denied" ? "denied" : "failed");
    }
    // PayPal's redirect is allowed to carry no merchant id: the account is read from PayPal by the state.
    if (!code && provider !== "PAYPAL") return back(page, "failed");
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
