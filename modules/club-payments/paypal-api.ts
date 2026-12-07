import { ClubPaymentProviderError } from "@/modules/club-payments/provider";
import type { PayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";

/**
 * The small HTTP layer shared by the PayPal adapters (#2102): JSON requests with the platform's own access token (from its
 * client id and secret), an optional `PayPal-Auth-Assertion` naming the church's merchant (so an order is the church's own
 * sale), an optional request id for safe repeats, and PayPal's partner attribution code when there is one. Every call goes
 * through an injectable `fetch`, so tests use a mock and nothing reaches PayPal.
 *
 * What PayPal sends back is never logged or placed in an error: a failure is a status number and, at most, PayPal's own
 * short error name.
 */
export type PayPalFetcher = typeof fetch;

const REQUEST_TIMEOUT_MS = 12_000;

export type PayPalResponse = { ok: boolean; status: number; body: Record<string, unknown>; errorCode: string | null };

export function payPalRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function payPalText(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** Whether a status means "we do not know if it worked, repeating the same request is safe". */
export function isUncertainPayPalStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/**
 * The header that lets the platform act as the church's own merchant: an unsigned token naming the platform's client id and
 * the church's merchant id. PayPal checks that the church granted the platform that permission.
 */
export function payPalAuthAssertion(clientId: string, merchantId: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64");
  return `${encode({ alg: "none" })}.${encode({ iss: clientId, payer_id: merchantId })}.`;
}

/** PayPal money is a decimal string ("26.06"). Parsed without floating point so cents are exact. Null when it is not money. */
export function payPalValueToCents(value: unknown): number | null {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
}

export function centsToPayPalValue(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

export type PayPalRequest = {
  path: string;
  method: "GET" | "POST";
  json?: unknown;
  /** The request body exactly as it must be sent (a pre-built JSON text). Used when a signed event has to be passed along unchanged. */
  rawBody?: string;
  /** The church's merchant id: sent as the auth assertion so the call is made as the church. */
  asMerchant?: string;
  requestId?: string;
};

/** One call as the platform, with a fresh-or-cached platform token. A network failure, a timeout, or a sign-in refused twice in a row is thrown as UNAVAILABLE; any other HTTP error status is returned, not thrown. */
export function createPayPalClient(fetcher: PayPalFetcher, configuration: () => PayPalPartnerConfiguration, now: () => Date = () => new Date()) {
  let cached: { key: string; token: string; expiresAt: number } | null = null;

  async function send(url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string }): Promise<PayPalResponse> {
    let response: Response;
    try {
      response = await fetcher(url, { ...init, cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new ClubPaymentProviderError("UNAVAILABLE", "PayPal could not be reached.");
    }
    let body: Record<string, unknown> = {};
    try {
      body = payPalRecord(await response.json());
    } catch {
      body = {};
    }
    // PayPal's answer to a refused request names the reason in `details[0].issue` (ORDER_NOT_APPROVED); `name` is only the class of error.
    const details = Array.isArray(body.details) ? payPalRecord(body.details[0]) : {};
    const errorCode = payPalText(details.issue) ?? payPalText(body.name) ?? payPalText(body.error);
    return { ok: response.ok, status: response.status, body, errorCode: errorCode ? errorCode.slice(0, 80) : null };
  }

  async function platformToken(): Promise<string> {
    const config = configuration();
    const key = `${config.mode}:${config.clientId}`;
    if (cached && cached.key === key && cached.expiresAt > now().getTime()) return cached.token;
    const response = await send(`${config.apiUrl}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    const token = payPalText(response.body.access_token);
    if (!response.ok || !token) {
      throw new ClubPaymentProviderError(isUncertainPayPalStatus(response.status) ? "UNAVAILABLE" : "REJECTED", "PayPal did not accept the platform sign-in.");
    }
    const lifetime = typeof response.body.expires_in === "number" && response.body.expires_in > 0 ? response.body.expires_in : 300;
    // Used for at most the token's life less a minute, and never longer than an hour.
    cached = { key, token, expiresAt: now().getTime() + Math.min(Math.max(lifetime - 60, 0), 3600) * 1000 };
    return token;
  }

  return {
    async request(request: PayPalRequest): Promise<PayPalResponse> {
      const config = configuration();
      const hasBody = request.json !== undefined || request.rawBody !== undefined;
      const attempt = async () => send(`${config.apiUrl}${request.path}`, {
        method: request.method,
        headers: {
          Authorization: `Bearer ${await platformToken()}`,
          ...(hasBody ? { "Content-Type": "application/json" } : {}),
          ...(request.asMerchant ? { "PayPal-Auth-Assertion": payPalAuthAssertion(config.clientId, request.asMerchant) } : {}),
          ...(request.requestId ? { "PayPal-Request-Id": request.requestId } : {}),
          ...(config.attributionId ? { "PayPal-Partner-Attribution-Id": config.attributionId } : {}),
          Prefer: "return=representation",
        },
        ...(request.rawBody !== undefined ? { body: request.rawBody } : request.json !== undefined ? { body: JSON.stringify(request.json) } : {}),
      });
      const response = await attempt();
      if (response.status !== 401) return response;
      // The platform token was refused (it may have been ended early): forget it and try once more with a new one.
      cached = null;
      const second = await attempt();
      if (second.status !== 401) return second;
      // Still refused after a new sign-in. That says nothing about this payment, so it is never a final answer for it.
      cached = null;
      throw new ClubPaymentProviderError("UNAVAILABLE", "PayPal did not accept the platform sign-in just now.");
    },
  };
}

export type PayPalClient = ReturnType<typeof createPayPalClient>;
