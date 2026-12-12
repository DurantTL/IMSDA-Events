import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { churchApiError } from "@/modules/constituency-session/church-api-errors";
import { ChurchSubmissionError } from "@/modules/constituency-session/church-repository";

/** Headers for every answer from a church's private link: never cached, never indexed, no referrer. */
export const churchPrivateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export const CHURCH_BODY_MAX_BYTES = 8 * 1024;

export function churchJson(body: unknown, rateLimit?: RateLimitOutcome, init: ResponseInit = {}) {
  const response = Response.json(body, { ...init, headers: { ...churchPrivateHeaders, ...init.headers } });
  return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
}

export function churchLimited(rateLimit: RateLimitOutcome) {
  return churchJson({ error: "RATE_LIMITED", message: "Too many requests for this private link. Try again later." }, rateLimit, { status: 429 });
}

/** Every unusable link answers alike, so nothing says whether a link was wrong, replaced, turned off or expired. */
export function churchPublicFailure(error: unknown, action: string, rateLimit?: RateLimitOutcome) {
  const response = error instanceof ChurchSubmissionError && error.code === "LINK_UNAVAILABLE"
    ? Response.json({ error: "NOT_FOUND", message: "This link is not available." }, { status: 404 })
    : churchApiError(error, action);
  for (const [name, value] of Object.entries(churchPrivateHeaders)) response.headers.set(name, value);
  return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
}
