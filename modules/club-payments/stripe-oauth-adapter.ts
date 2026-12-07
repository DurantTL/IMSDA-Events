import "server-only";

import { logWarn } from "@/lib/logger";
import { cleanBusinessName } from "@/modules/club-payments/domain";
import {
  ClubPaymentProviderError,
  type ClubPaymentProviderAdapter,
  type ProviderConnection,
  type ProviderTokens,
} from "@/modules/club-payments/provider";
import { isUncertainStatus, STRIPE_API_URL, STRIPE_CONNECT_URL, stripeRecord, stripeRequest, stripeText, type StripeFetcher, type StripeResponse } from "@/modules/club-payments/stripe-api";
import { getStripeConnectConfiguration, type StripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";

/**
 * The Stripe side of a club connection (#2096): Stripe Connect's OAuth sign-in for a Standard account, the code exchange,
 * token renewal, ending the connection, and reading the business name. The church keeps its own Stripe dashboard.
 *
 * Charges do not use the church's token: they are direct charges made with the platform's key and the church's account
 * id (`Stripe-Account`), see `stripe-card-adapter`. The tokens are still kept sealed, exactly as Square's are, so a
 * disconnect can wipe them and the renewal sweep covers them.
 *
 * The code, the tokens, the secret key and anything Stripe sends back are never logged and never placed in an error.
 */
export function createStripeOAuthAdapter(options: { fetcher?: StripeFetcher; configuration?: StripeConnectConfiguration } = {}): ClubPaymentProviderAdapter {
  const fetcher = options.fetcher ?? fetch;
  const config = () => options.configuration ?? getStripeConnectConfiguration();

  function fail(response: StripeResponse): never {
    logWarn("Stripe refused a club connection request", { status: response.status, code: response.errorCode ?? "NONE" });
    throw new ClubPaymentProviderError(isUncertainStatus(response.status) ? "UNAVAILABLE" : "REJECTED", "Stripe did not accept the request.");
  }

  function tokensFrom(body: Record<string, unknown>): ProviderTokens {
    const accessToken = stripeText(body.access_token);
    if (!accessToken) throw new ClubPaymentProviderError("REJECTED", "Stripe did not return an access token.");
    // Standard-account OAuth tokens do not expire.
    return { accessToken, refreshToken: stripeText(body.refresh_token), expiresAt: null };
  }

  /** Ends the link between the platform and the account the token belongs to. Never throws. */
  async function deauthorize(accessToken: string): Promise<"REVOKED" | "FAILED"> {
    const configuration = config();
    if (!configuration.configured) return "FAILED";
    try {
      // The stored token names its own account, so the disconnect needs nothing but the token.
      const self = await stripeRequest(fetcher, { url: `${STRIPE_API_URL}/v1/account`, method: "GET", secretKey: accessToken });
      const accountId = stripeText(self.body.id);
      if (!self.ok || !accountId) return "FAILED";
      const response = await stripeRequest(fetcher, {
        url: `${STRIPE_CONNECT_URL}/oauth/deauthorize`,
        method: "POST",
        secretKey: configuration.secretKey,
        form: { client_id: configuration.clientId, stripe_user_id: accountId },
      });
      return response.ok ? "REVOKED" : "FAILED";
    } catch {
      return "FAILED";
    }
  }

  return {
    provider: "STRIPE",

    isConfigured() {
      return config().configured;
    },

    authorizeUrl(state) {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "Stripe connections are not set up.");
      const url = new URL("/oauth/authorize", STRIPE_CONNECT_URL);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", configuration.clientId);
      url.searchParams.set("scope", "read_write");
      url.searchParams.set("state", state);
      url.searchParams.set("redirect_uri", configuration.redirectUri);
      return url.toString();
    },

    async completeConnection(code): Promise<ProviderConnection> {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "Stripe connections are not set up.");
      const token = await stripeRequest(fetcher, {
        url: `${STRIPE_CONNECT_URL}/oauth/token`,
        method: "POST",
        secretKey: configuration.secretKey,
        form: { grant_type: "authorization_code", code },
      });
      if (!token.ok) fail(token);
      const tokens = tokensFrom(token.body);
      const accountId = stripeText(token.body.stripe_user_id);
      if (!accountId || !/^acct_[A-Za-z0-9]+$/.test(accountId)) throw new ClubPaymentProviderError("REJECTED", "Stripe did not return an account.");
      // A church account made in the other mode must never be kept: test charges against a live account, or the reverse.
      if (token.body.livemode !== (configuration.mode === "live")) {
        await deauthorize(tokens.accessToken);
        throw new ClubPaymentProviderError("REJECTED", "Stripe account is in the wrong mode.");
      }
      // The business name is a convenience for the staff page: not being able to read it does not stop the connection.
      let businessName: string | null = null;
      try {
        const account = await stripeRequest(fetcher, { url: `${STRIPE_API_URL}/v1/accounts/${encodeURIComponent(accountId)}`, method: "GET", secretKey: configuration.secretKey });
        if (account.ok) {
          const profile = stripeRecord(account.body.business_profile);
          const dashboard = stripeRecord(stripeRecord(account.body.settings).dashboard);
          businessName = cleanBusinessName(profile.name) ?? cleanBusinessName(dashboard.display_name);
        }
      } catch {
        businessName = null;
      }
      // A Stripe account has no separate locations: the account stands in for the location everywhere a location is kept.
      return { ...tokens, accountId, locationId: accountId, businessName };
    },

    async renew(refreshToken): Promise<ProviderTokens> {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "Stripe connections are not set up.");
      const response = await stripeRequest(fetcher, {
        url: `${STRIPE_CONNECT_URL}/oauth/token`,
        method: "POST",
        secretKey: configuration.secretKey,
        form: { grant_type: "refresh_token", refresh_token: refreshToken },
      });
      if (!response.ok) fail(response);
      const tokens = tokensFrom(response.body);
      return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
    },

    async revoke(accessToken, revokeOptions = {}) {
      // Stripe's access is the link between the platform and the church's account, not the token. When another club still
      // uses the same Stripe account the link must stay, and dropping this club's stored token is all there is to do.
      if (revokeOptions.onlyThisToken) return "REVOKED";
      return deauthorize(accessToken);
    },
  };
}
