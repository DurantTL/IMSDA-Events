import "server-only";

import { logWarn } from "@/lib/logger";
import { cleanBusinessName } from "@/modules/club-payments/domain";
import { createPayPalClient, isUncertainPayPalStatus, payPalRecord, payPalText, type PayPalFetcher, type PayPalResponse } from "@/modules/club-payments/paypal-api";
import { getPayPalPartnerConfiguration, type PayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";
import {
  ClubPaymentProviderError,
  type ClubPaymentProviderAdapter,
  type ProviderConnection,
  type ProviderTokens,
} from "@/modules/club-payments/provider";

/**
 * The PayPal side of a club connection (#2102): PayPal's partner sign-up (Partner Referrals). The conference is the partner
 * platform. The church is sent to PayPal, signs in to its own business account and grants the platform permission to take
 * payments for it; PayPal then sends the person back and the platform looks the account up by the tracking id it made up
 * (our connect state), reading the merchant (payer) id, whether the account can receive payments and has a confirmed email,
 * and the business name.
 *
 * The church gives the platform no token and no secret: payments are made with the platform's own credentials acting as the
 * church's merchant (see `paypal-card-adapter`). The sealed "access token" a connection keeps is therefore only a marker
 * made from the merchant id, so the shared record, the renewal sweep and the disconnect wipe work as they do for the others.
 *
 * The merchant id comes from PayPal's answer for our tracking id, never from the address the browser came back to: what the
 * address says is only cross-checked. Nothing PayPal sends back is logged or placed in an error.
 */
const REQUIRED_PAYPAL_SCOPE_PARTS = ["payments/payment", "payments/refund"] as const;

/** Whether the seller status lists this platform's app with payment and refund permission. */
function grantsPlatformPermission(body: Record<string, unknown>, clientId: string): boolean {
  const integrations = Array.isArray(body.oauth_integrations) ? body.oauth_integrations.map(payPalRecord) : [];
  for (const integration of integrations) {
    const thirdParties = Array.isArray(integration.oauth_third_party) ? integration.oauth_third_party.map(payPalRecord) : [];
    for (const party of thirdParties) {
      if (payPalText(party.partner_client_id) !== clientId) continue;
      const scopes = Array.isArray(party.scopes) ? party.scopes.filter((scope): scope is string => typeof scope === "string") : [];
      if (REQUIRED_PAYPAL_SCOPE_PARTS.every((part) => scopes.some((scope) => scope.includes(part)))) return true;
    }
  }
  return false;
}

export function createPayPalOnboardingAdapter(options: { fetcher?: PayPalFetcher; configuration?: PayPalPartnerConfiguration } = {}): ClubPaymentProviderAdapter {
  const fetcher = options.fetcher ?? fetch;
  const config = () => options.configuration ?? getPayPalPartnerConfiguration();
  const client = createPayPalClient(fetcher, config);

  function fail(response: PayPalResponse): never {
    logWarn("PayPal refused a club connection request", { status: response.status, code: response.errorCode ?? "NONE" });
    throw new ClubPaymentProviderError(isUncertainPayPalStatus(response.status) ? "UNAVAILABLE" : "REJECTED", "PayPal did not accept the request.");
  }

  return {
    provider: "PAYPAL",

    isConfigured() {
      return config().configured;
    },

    async authorizeUrl(state) {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "PayPal connections are not set up.");
      const response = await client.request({
        path: "/v2/customer/partner-referrals",
        method: "POST",
        json: {
          tracking_id: state,
          partner_config_override: {
            return_url: configuration.redirectUri,
            return_url_description: "Return to the conference site",
          },
          operations: [{
            operation: "API_INTEGRATION",
            api_integration_preference: {
              rest_api_integration: {
                integration_method: "PAYPAL",
                integration_type: "THIRD_PARTY",
                // Take payments and refund them. No partner fee is asked for.
                third_party_details: { features: ["PAYMENT", "REFUND"] },
              },
            },
          }],
          products: ["EXPRESS_CHECKOUT"],
          legal_consents: [{ type: "SHARE_DATA_CONSENT", granted: true }],
        },
      });
      if (!response.ok) fail(response);
      const links = Array.isArray(response.body.links) ? response.body.links : [];
      const action = links.map(payPalRecord).find((link) => link.rel === "action_url");
      const href = payPalText(action?.href);
      let target: URL | null = null;
      try {
        target = href ? new URL(href) : null;
      } catch {
        target = null;
      }
      // The church is only ever sent to PayPal's own website.
      if (!target || target.protocol !== "https:" || target.origin !== new URL(configuration.webUrl).origin) {
        throw new ClubPaymentProviderError("REJECTED", "PayPal did not return a sign-in address.");
      }
      return target.toString();
    },

    async completeConnection(code, context): Promise<ProviderConnection> {
      const configuration = config();
      if (!configuration.configured) throw new ClubPaymentProviderError("NOT_CONFIGURED", "PayPal connections are not set up.");
      const state = context?.state;
      if (!state) throw new ClubPaymentProviderError("REJECTED", "PayPal sign-up could not be matched.");
      const partner = encodeURIComponent(configuration.partnerMerchantId);
      // Step one: the tracking id names the merchant (and nothing else).
      const lookup = await client.request({
        path: `/v1/customer/partners/${partner}/merchant-integrations?tracking_id=${encodeURIComponent(state)}`,
        method: "GET",
      });
      if (!lookup.ok) fail(lookup);
      const merchantId = payPalText(lookup.body.merchant_id);
      if (!merchantId || !/^[A-Za-z0-9]{8,20}$/.test(merchantId)) throw new ClubPaymentProviderError("REJECTED", "PayPal did not return an account.");
      // The account must be the one that signed up under this tracking id.
      const tracking = payPalText(lookup.body.tracking_id);
      if (tracking && tracking !== state) throw new ClubPaymentProviderError("REJECTED", "PayPal sign-up did not match.");
      // The address the person came back to names the account too; it must agree with PayPal's own answer.
      if (code && code !== merchantId) throw new ClubPaymentProviderError("REJECTED", "PayPal sign-up did not match.");
      // Step two: the seller's status for that merchant says what the account can do and what it granted the platform.
      const statusResponse = await client.request({
        path: `/v1/customer/partners/${partner}/merchant-integrations/${encodeURIComponent(merchantId)}`,
        method: "GET",
      });
      if (!statusResponse.ok) fail(statusResponse);
      const body = statusResponse.body;
      const statusMerchant = payPalText(body.merchant_id);
      if (statusMerchant && statusMerchant !== merchantId) throw new ClubPaymentProviderError("REJECTED", "PayPal sign-up did not match.");
      // The church must be able to receive money, and have confirmed the email on the account.
      if (body.payments_receivable !== true) throw new ClubPaymentProviderError("REJECTED", "The PayPal account cannot take payments yet.");
      if (body.primary_email_confirmed !== true) throw new ClubPaymentProviderError("REJECTED", "The PayPal account email is not confirmed.", "EMAIL_UNCONFIRMED");
      // The permission is read from PayPal's own answer, never from the address the browser came back to.
      if (!grantsPlatformPermission(body, configuration.clientId)) {
        throw new ClubPaymentProviderError("REJECTED", "The PayPal permission was not granted.", "PERMISSION_MISSING");
      }
      return {
        // A marker, not a secret: PayPal gives the platform no token for the church.
        accessToken: `paypal-merchant:${merchantId}`,
        refreshToken: null,
        expiresAt: null,
        accountId: merchantId,
        // A PayPal account has no separate locations: the account stands in for the location everywhere one is kept.
        locationId: merchantId,
        businessName: cleanBusinessName(body.legal_name),
      };
    },

    async renew(): Promise<ProviderTokens> {
      // There is no token to renew: a PayPal connection never expires, and the sweep skips one with no expiry.
      throw new ClubPaymentProviderError("REJECTED", "A PayPal connection has no token to renew.");
    },

    async revoke() {
      // PayPal has no call that ends a church's permission for the platform: the church removes it in its own PayPal account
      // (Account settings, Data sharing and permissions). Payments stop here at once; the audit trail records that PayPal did not confirm.
      return "FAILED";
    },
  };
}
