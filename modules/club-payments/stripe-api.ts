import { ClubPaymentProviderError } from "@/modules/club-payments/provider";

/**
 * The small HTTP layer shared by the Stripe adapters (#2096): form-encoded requests with the platform's secret key, an
 * optional connected account (`Stripe-Account`, so a charge is a direct charge on the church's own account) and an
 * optional idempotency key. Every call goes through an injectable `fetch`, so tests use a mock and nothing reaches Stripe.
 *
 * What Stripe sends back is never logged or placed in an error: a failure is a status number and, at most, Stripe's own
 * short error code.
 */
export type StripeFetcher = typeof fetch;

export const STRIPE_API_URL = "https://api.stripe.com";
export const STRIPE_CONNECT_URL = "https://connect.stripe.com";
const REQUEST_TIMEOUT_MS = 12_000;

type FormValue = string | number | boolean | null | undefined | FormValue[] | { [key: string]: FormValue };

/** Stripe's nested form encoding: `a[b][0][c]=value`. Empty values are left out. */
export function encodeStripeForm(value: { [key: string]: FormValue }): string {
  const pairs: string[] = [];
  const walk = (prefix: string, node: FormValue) => {
    if (node === null || node === undefined || node === "") return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(`${prefix}[${index}]`, item));
    } else if (typeof node === "object") {
      for (const [key, child] of Object.entries(node)) walk(prefix ? `${prefix}[${key}]` : key, child);
    } else {
      pairs.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(node))}`);
    }
  };
  walk("", value);
  return pairs.join("&");
}

export type StripeResponse = { ok: boolean; status: number; body: Record<string, unknown>; errorCode: string | null; errorType?: string | null };

export function stripeRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function stripeText(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** Sends one request. A network failure or timeout is thrown as UNAVAILABLE; an HTTP error status is returned, not thrown. */
export async function stripeRequest(
  fetcher: StripeFetcher,
  request: {
    url: string;
    method: "GET" | "POST";
    secretKey: string;
    form?: { [key: string]: FormValue };
    stripeAccount?: string;
    idempotencyKey?: string;
  },
): Promise<StripeResponse> {
  let response: Response;
  try {
    response = await fetcher(request.url, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${request.secretKey}`,
        ...(request.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...(request.stripeAccount ? { "Stripe-Account": request.stripeAccount } : {}),
        ...(request.idempotencyKey ? { "Idempotency-Key": request.idempotencyKey } : {}),
      },
      ...(request.form ? { body: encodeStripeForm(request.form) } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ClubPaymentProviderError("UNAVAILABLE", "Stripe could not be reached.");
  }
  let body: Record<string, unknown> = {};
  try {
    body = stripeRecord(await response.json());
  } catch {
    body = {};
  }
  const error = stripeRecord(body.error);
  // The OAuth endpoints answer `{ error: "invalid_grant" }`; the API answers `{ error: { code } }`. Only a short code is kept.
  const errorCode = stripeText(error.code) ?? stripeText(body.error);
  return { ok: response.ok, status: response.status, body, errorCode: errorCode ? errorCode.slice(0, 80) : null, errorType: stripeText(error.type) };
}

/** Whether a status means "we do not know if it worked, retrying the same request is safe". */
export function isUncertainStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}
