import "server-only";

import { z } from "zod";
import { logError } from "@/lib/logger";
import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { merchandiseCardRequestSchema } from "@/modules/merchandise/card-payment-domain";
import {
  getMerchandiseCardView,
  MerchandiseCardError,
  payForMerchandise,
  quoteMerchandisePurchase,
  type MerchandiseCardAuthorization,
} from "@/modules/merchandise/card-payments";
import { RegistrationMerchandiseError } from "@/modules/merchandise/registration-order-domain";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkPublicPaymentRateLimit } from "@/modules/rate-limit/service";

/** The shared request handling for the private-link and attendee-account merchandise routes (#147). */

const maximumBodyBytes = 16 * 1_024;
const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export function merchandiseJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: privateHeaders });
}

function failure(error: unknown) {
  if (error instanceof z.ZodError) return merchandiseJson({ error: "INVALID_REQUEST", message: error.issues[0]?.message ?? "The request is invalid." }, 400);
  if (error instanceof SyntaxError) return merchandiseJson({ error: "INVALID_JSON", message: "The request is not valid JSON." }, 400);
  if (error instanceof MerchandiseCardError) return merchandiseJson({ error: error.code, message: error.message, retryable: error.retryable }, error.status);
  if (error instanceof RegistrationMerchandiseError) return merchandiseJson({ error: error.code, message: error.message }, 409);
  // The token is in the URL, never in this message.
  logError("Merchandise card request failed.", error);
  return merchandiseJson({ error: "MERCHANDISE_PAYMENT_FAILED", message: "The merchandise request could not be completed." }, 500);
}

export async function merchandiseViewResponse(authorization: MerchandiseCardAuthorization) {
  try {
    return merchandiseJson(await getMerchandiseCardView(authorization));
  } catch (error) {
    return failure(error);
  }
}

export async function merchandiseRequestResponse(request: Request, authorization: MerchandiseCardAuthorization, rateLimitKey: string) {
  const rateLimit = await checkPublicPaymentRateLimit(request, rateLimitKey);
  if (!rateLimit.allowed) return applyRateLimitHeaders(merchandiseJson({ error: "RATE_LIMITED", message: "Too many payment attempts. Try again later." }, 429), rateLimit);
  try {
    const rawBody = await readBodyWithLimit(request, maximumBodyBytes);
    if (rawBody === null) return applyRateLimitHeaders(merchandiseJson({ error: "REQUEST_TOO_LARGE", message: "The request is too large." }, 413), rateLimit);
    const input = merchandiseCardRequestSchema.parse(JSON.parse(rawBody));
    if (input.action === "quote") return applyRateLimitHeaders(merchandiseJson({ quote: await quoteMerchandisePurchase(authorization, input.lines) }), rateLimit);
    const payment = await payForMerchandise(authorization, input);
    return applyRateLimitHeaders(merchandiseJson({ payment }, payment.status === "PENDING" ? 202 : 200), rateLimit);
  } catch (error) {
    return applyRateLimitHeaders(failure(error), rateLimit);
  }
}
