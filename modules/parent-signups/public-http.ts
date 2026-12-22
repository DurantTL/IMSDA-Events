import "server-only";

import { readBodyWithLimit } from "@/modules/access/request-body-limits";
import { parentSignupApiError } from "@/modules/parent-signups/api-errors";
import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";

/** The parent's two public routes (#485) answer the same way: private, never cached or indexed, with a capped body. */

const maximumBodyBytes = 100_000;
const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export function parentJson(body: unknown, init: ResponseInit = {}, rateLimit?: RateLimitOutcome) {
  const response = Response.json(body, { ...init, headers: { ...privateHeaders, ...init.headers } });
  return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
}

export function parentLimited(rateLimit: RateLimitOutcome) {
  return parentJson({ error: "RATE_LIMITED", message: "Too many requests for this private link. Try again later." }, { status: 429 }, rateLimit);
}

export function parentFailure(error: unknown, action: string, rateLimit?: RateLimitOutcome) {
  const response = parentSignupApiError(error, action);
  for (const [name, value] of Object.entries(privateHeaders)) response.headers.set(name, value);
  return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
}

/** The parsed JSON body, or the refusal to send back. */
export async function readParentBody(request: Request, rateLimit: RateLimitOutcome): Promise<{ body: unknown } | { refusal: Response }> {
  const tooLarge = () => ({ refusal: parentJson({ error: "REQUEST_TOO_LARGE", message: "The form is too large." }, { status: 413 }, rateLimit) });
  if (Number(request.headers.get("content-length") ?? 0) > maximumBodyBytes) return tooLarge();
  const text = await readBodyWithLimit(request, maximumBodyBytes);
  if (text === null) return tooLarge();
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    return { refusal: parentJson({ error: "INVALID_JSON_BODY", message: "Send a JSON request body." }, { status: 400 }, rateLimit) };
  }
}
