import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkPublicManageRateLimit } from "@/modules/rate-limit/service";
import { authorizeRegistrationAccessToken } from "@/modules/public-access/repository";
import { FormUploadError } from "@/modules/form-uploads/policy";
import { logError } from "@/lib/logger";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export function uploadJson(body: unknown, status = 200, rateLimit?: RateLimitOutcome) {
  const response = Response.json(body, { status, headers: privateHeaders });
  return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
}

/**
 * The checks every registrant upload request passes before its body is read: the rate limit for this link and client,
 * then the private link itself. Returns the response to send when it is refused.
 */
export async function authorizeUploadRequest(request: Request, token: string) {
  const rateLimit = await checkPublicManageRateLimit(request, token, "upload");
  if (!rateLimit.allowed) {
    return { refused: uploadJson({ error: "RATE_LIMITED", message: "Too many file changes for this private registration link. Try again later." }, 429, rateLimit) };
  }
  const access = await authorizeRegistrationAccessToken(token);
  if (!access) {
    return { refused: uploadJson({ error: "REGISTRATION_ACCESS_UNAVAILABLE", message: "This private registration link is invalid or no longer active." }, 404, rateLimit) };
  }
  return { access, rateLimit };
}

export function uploadErrorResponse(error: unknown, rateLimit?: RateLimitOutcome) {
  if (error instanceof FormUploadError) {
    const status = error.code === "UPLOAD_NOT_FOUND" ? 404 : error.code === "FILE_TOO_LARGE" ? 413 : error.code === "SCAN_UNAVAILABLE" ? 503 : 422;
    return uploadJson({ error: error.code, message: error.message }, status, rateLimit);
  }
  logError("A registrant file change failed.", error);
  return uploadJson({ error: "FORM_UPLOAD_FAILED", message: "The file could not be saved. Try again in a moment." }, 500, rateLimit);
}
