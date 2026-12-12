/**
 * The Stripe Connect platform settings for club card payments (#2096), pure. The conference owns one Stripe platform
 * account; each church connects its own Standard account to it, so the church keeps its own Stripe dashboard and pays
 * Stripe's fees directly. Stripe stays in test mode unless a live key is used AND production is separately switched on
 * (`STRIPE_CONNECT_ENABLE_PRODUCTION=true`), mirroring Square's `SQUARE_OAUTH_ENABLE_PRODUCTION`.
 *
 * The secret key and the webhook signing secret never leave the server: nothing here is returned to a page.
 */
export type StripeMode = "test" | "live";

export type StripeConnectConfiguration = {
  /** Enough to start a connection and create a checkout: key, Connect client id and redirect address, and mode allowed. */
  configured: boolean;
  /** Also has the signing secret for connected-account events, which is what confirms a payment. */
  webhookConfigured: boolean;
  mode: StripeMode;
  secretKey: string;
  clientId: string;
  webhookSecret: string;
  appBaseUrl: string;
  redirectUri: string;
};

type Source = Record<string, string | undefined>;

export const STRIPE_CONNECT_CALLBACK_PATH = "/api/club-payments/stripe/callback";
export const STRIPE_CLUB_WEBHOOK_PATH = "/api/webhooks/stripe-club";

/** The only key shapes accepted: a standard or restricted key, test or live. Anything else is treated as not set. */
const KEY_PATTERN = /^(sk|rk)_(test|live)_[A-Za-z0-9]+$/;

export function getStripeConnectConfiguration(source: Source = process.env): StripeConnectConfiguration {
  const secretKey = source.STRIPE_CONNECT_SECRET_KEY?.trim() ?? "";
  const clientId = source.STRIPE_CONNECT_CLIENT_ID?.trim() ?? "";
  const webhookSecret = source.STRIPE_CONNECT_WEBHOOK_SECRET?.trim() ?? "";
  const keyMatch = KEY_PATTERN.exec(secretKey);
  const mode: StripeMode = keyMatch?.[2] === "live" ? "live" : "test";
  const appBaseUrl = source.APP_BASE_URL?.trim() || "http://localhost:3000";
  let redirectUri = "";
  try {
    redirectUri = new URL(STRIPE_CONNECT_CALLBACK_PATH, appBaseUrl).toString();
  } catch {
    redirectUri = "";
  }
  const productionAllowed = mode !== "live" || source.STRIPE_CONNECT_ENABLE_PRODUCTION?.trim() === "true";
  const configured = Boolean(keyMatch) && productionAllowed && clientId.startsWith("ca_") && Boolean(redirectUri);
  return {
    configured,
    webhookConfigured: configured && webhookSecret.startsWith("whsec_"),
    mode,
    secretKey,
    clientId,
    webhookSecret,
    appBaseUrl,
    redirectUri,
  };
}
