/**
 * The PayPal partner settings for club card payments (#2102), pure. The conference is the PayPal partner platform: each
 * church signs in to its own PayPal business account and grants the platform permission to take payments for it (PayPal's
 * partner sign-up). The church keeps its own PayPal account and is the seller of record; the conference takes no cut.
 *
 * PayPal stays in its sandbox unless a live environment is chosen AND production is separately switched on
 * (`PAYPAL_PARTNER_ENABLE_PRODUCTION=true`), mirroring `STRIPE_CONNECT_ENABLE_PRODUCTION`.
 *
 * The client secret never leaves the server: nothing here is returned to a page.
 */
export type PayPalMode = "sandbox" | "live";

export type PayPalPartnerConfiguration = {
  /** Enough to start a connection and create an order: client id and secret, the partner's merchant id, and the mode allowed. */
  configured: boolean;
  /** Also has the id of the webhook that confirms a payment. */
  webhookConfigured: boolean;
  mode: PayPalMode;
  clientId: string;
  clientSecret: string;
  /** The conference's own PayPal merchant (payer) id, as the partner. */
  partnerMerchantId: string;
  webhookId: string;
  /** PayPal's partner attribution (BN) code, when PayPal issued one. Optional. */
  attributionId: string;
  apiUrl: string;
  /** The PayPal website address the church and the payer are sent to. */
  webUrl: string;
  appBaseUrl: string;
  redirectUri: string;
};

type Source = Record<string, string | undefined>;

export const PAYPAL_CONNECT_CALLBACK_PATH = "/api/club-payments/paypal/callback";
export const PAYPAL_CLUB_WEBHOOK_PATH = "/api/webhooks/paypal-club";
/** Where PayPal sends a payer back to after the hosted approval. Keyed by the attempt, so the pay link never travels through PayPal. */
export const PAYPAL_PAYMENT_RETURN_PATH = "/api/club-payments/paypal/return";

const API_URLS: Record<PayPalMode, string> = { sandbox: "https://api-m.sandbox.paypal.com", live: "https://api-m.paypal.com" };
const WEB_URLS: Record<PayPalMode, string> = { sandbox: "https://www.sandbox.paypal.com", live: "https://www.paypal.com" };

export function getPayPalPartnerConfiguration(source: Source = process.env): PayPalPartnerConfiguration {
  const clientId = source.PAYPAL_PARTNER_CLIENT_ID?.trim() ?? "";
  const clientSecret = source.PAYPAL_PARTNER_CLIENT_SECRET?.trim() ?? "";
  const partnerMerchantId = source.PAYPAL_PARTNER_MERCHANT_ID?.trim() ?? "";
  const webhookId = source.PAYPAL_PARTNER_WEBHOOK_ID?.trim() ?? "";
  const attributionId = source.PAYPAL_PARTNER_ATTRIBUTION_ID?.trim() ?? "";
  // Anything that is not exactly "live" is the sandbox.
  const mode: PayPalMode = source.PAYPAL_PARTNER_ENVIRONMENT?.trim().toLowerCase() === "live" ? "live" : "sandbox";
  const appBaseUrl = source.APP_BASE_URL?.trim() || "http://localhost:3000";
  let redirectUri = "";
  try {
    redirectUri = new URL(PAYPAL_CONNECT_CALLBACK_PATH, appBaseUrl).toString();
  } catch {
    redirectUri = "";
  }
  const productionAllowed = mode !== "live" || source.PAYPAL_PARTNER_ENABLE_PRODUCTION?.trim() === "true";
  const configured = /^[A-Za-z0-9_-]{8,255}$/.test(clientId)
    && clientSecret.length >= 8
    && /^[A-Za-z0-9]{8,20}$/.test(partnerMerchantId)
    && productionAllowed
    && Boolean(redirectUri);
  return {
    configured,
    webhookConfigured: configured && /^[A-Za-z0-9-]{6,64}$/.test(webhookId),
    mode,
    clientId,
    clientSecret,
    partnerMerchantId,
    webhookId,
    attributionId: /^[A-Za-z0-9_-]{1,100}$/.test(attributionId) ? attributionId : "",
    apiUrl: API_URLS[mode],
    webUrl: WEB_URLS[mode],
    appBaseUrl,
    redirectUri,
  };
}

/** The attempt's own return address, on this site. */
export function payPalReturnUrl(configuration: Pick<PayPalPartnerConfiguration, "appBaseUrl">, attemptId: string, canceled = false): string {
  const url = new URL(`${PAYPAL_PAYMENT_RETURN_PATH}/${encodeURIComponent(attemptId)}`, configuration.appBaseUrl);
  if (canceled) url.searchParams.set("canceled", "1");
  return url.toString();
}
