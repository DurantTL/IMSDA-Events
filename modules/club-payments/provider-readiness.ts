import { getPayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";
import { getSquareClubWebhookConfiguration } from "@/modules/club-payments/square-club-webhook-config";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";
import { getStripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";

/**
 * Whether the server has everything a payer's card payment needs for a provider (#2096): the conference's app settings and
 * the signed-webhook key (PayPal: the webhook id) that confirms the payment. Without both, the pay page offers no card option. Pure: it only reads settings.
 */
export function clubProviderPayReady(provider: string): boolean {
  if (provider === "SQUARE") return getSquareOAuthConfiguration().configured && getSquareClubWebhookConfiguration().configured;
  if (provider === "STRIPE") return getStripeConnectConfiguration().webhookConfigured;
  if (provider === "PAYPAL") return getPayPalPartnerConfiguration().webhookConfigured;
  return false;
}
