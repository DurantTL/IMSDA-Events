import "server-only";

import { logWarn } from "@/lib/logger";
import { clubAutopayEnabled, SQUARE_AUTOPAY_SCOPES } from "@/modules/club-payments/autopay-domain";
import { cleanBusinessName, SQUARE_OAUTH_SCOPES } from "@/modules/club-payments/domain";
import {
  ClubPaymentProviderError,
  type ClubPaymentProviderAdapter,
  type ProviderConnection,
  type ProviderTokens,
} from "@/modules/club-payments/provider";
import { getSquareOAuthConfiguration, type SquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";

/**
 * The Square side of a club connection (#2093): Square's OAuth sign-in, the code exchange, token renewal, revoking, and
 * reading the merchant's business name and main location. Every call is a plain HTTPS request through an injectable
 * `fetch`, so tests use a mock and nothing reaches Square. Nothing here takes a payment.
 *
 * The code, the tokens, the application secret and anything Square sends back are never logged and never placed in an
 * error message: a failure is a fixed sentence and, at most, Square's status number.
 */
const REQUEST_TIMEOUT_MS = 10_000;

type Fetcher = typeof fetch;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function expiry(value: unknown): Date | null {
  const raw = text(value);
  if (!raw) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function createSquareOAuthAdapter(options: { fetcher?: Fetcher; configuration?: SquareOAuthConfiguration } = {}): ClubPaymentProviderAdapter {
  const fetcher = options.fetcher ?? fetch;
  const config = () => options.configuration ?? getSquareOAuthConfiguration();

  async function call(path: string, init: { method: string; body?: unknown; bearer?: string; clientAuth?: boolean }) {
    const configuration = config();
    let response: Response;
    try {
      response = await fetcher(`${configuration.apiUrl}${path}`, {
        method: init.method,
        headers: {
          "Content-Type": "application/json",
          "Square-Version": configuration.apiVersion,
          ...(init.bearer ? { Authorization: `Bearer ${init.bearer}` } : {}),
          ...(init.clientAuth ? { Authorization: `Client ${configuration.applicationSecret}` } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ClubPaymentProviderError("UNAVAILABLE", "Square could not be reached.");
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      logWarn("Square refused a club connection request", { status: response.status });
      throw new ClubPaymentProviderError(response.status >= 500 ? "UNAVAILABLE" : "REJECTED", "Square did not accept the request.");
    }
    return record(body);
  }

  function tokensFrom(body: Record<string, unknown>): ProviderTokens {
    const accessToken = text(body.access_token);
    if (!accessToken) throw new ClubPaymentProviderError("REJECTED", "Square did not return an access token.");
    return { accessToken, refreshToken: text(body.refresh_token), expiresAt: expiry(body.expires_at) };
  }

  /** What Square says this token may do. An answer we cannot read counts as not granted: connecting again asks anew. */
  async function grantedAutopayScopes(accessToken: string): Promise<boolean> {
    try {
      const status = await call("/oauth2/token/status", { method: "POST", bearer: accessToken });
      const scopes = Array.isArray(status.scopes) ? status.scopes : [];
      return SQUARE_AUTOPAY_SCOPES.every((scope) => scopes.includes(scope));
    } catch {
      return false;
    }
  }

  return {
    provider: "SQUARE",

    isConfigured() {
      return config().configured;
    },

    authorizeUrl(state) {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "Square connections are not set up.");
      const url = new URL("/oauth2/authorize", configuration.apiUrl);
      url.searchParams.set("client_id", configuration.applicationId);
      // The customer permissions are asked for only while automatic charging is switched on (#2366).
      url.searchParams.set("scope", [...SQUARE_OAUTH_SCOPES, ...(clubAutopayEnabled() ? SQUARE_AUTOPAY_SCOPES : [])].join(" "));
      url.searchParams.set("session", "false");
      url.searchParams.set("state", state);
      url.searchParams.set("redirect_uri", configuration.redirectUri);
      return url.toString();
    },

    async completeConnection(code): Promise<ProviderConnection> {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "Square connections are not set up.");
      const token = await call("/oauth2/token", {
        method: "POST",
        body: {
          client_id: configuration.applicationId,
          client_secret: configuration.applicationSecret,
          code,
          grant_type: "authorization_code",
          redirect_uri: configuration.redirectUri,
        },
      });
      const tokens = tokensFrom(token);
      const accountId = text(token.merchant_id);
      if (!accountId) throw new ClubPaymentProviderError("REJECTED", "Square did not return a merchant.");
      const profile = record(record(await call("/v2/merchants/me", { method: "GET", bearer: tokens.accessToken })).merchant);
      return {
        ...tokens,
        accountId,
        ...(clubAutopayEnabled() ? { autopayScopes: await grantedAutopayScopes(tokens.accessToken) } : {}),
        locationId: text(profile.main_location_id),
        businessName: cleanBusinessName(profile.business_name),
      };
    },

    async renew(refreshToken): Promise<ProviderTokens> {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "Square connections are not set up.");
      const body = await call("/oauth2/token", {
        method: "POST",
        body: {
          client_id: configuration.applicationId,
          client_secret: configuration.applicationSecret,
          refresh_token: refreshToken,
          grant_type: "refresh_token",
        },
      });
      const tokens = tokensFrom(body);
      // Square keeps the same refresh token on a renewal that does not return a new one.
      return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken };
    },

    async revoke(accessToken, revokeOptions = {}) {
      const configuration = config();
      if (!configuration.configured) return "FAILED";
      try {
        await call("/oauth2/revoke", {
          method: "POST",
          clientAuth: true,
          body: {
            client_id: configuration.applicationId,
            access_token: accessToken,
            ...(revokeOptions.onlyThisToken ? { revoke_only_access_token: true } : {}),
          },
        });
        return "REVOKED";
      } catch {
        return "FAILED";
      }
    },
  };
}
