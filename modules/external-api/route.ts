import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";
import {
  apiAuthErrorResponse,
  apiErrorResponse,
  apiRateLimitHeaders,
  authenticateApiRequest,
  type ApiCredential,
} from "@/modules/external-api/authenticate";
import type { ApiCapability } from "@/modules/external-api/capabilities";

/**
 * The shell of every `/api/v1/events/{eventId}/...` route: the key is checked for the capability and the event in the
 * address before the handler runs, and every answer has the same headers and error shape.
 */
export function externalApiRoute(capability: ApiCapability, handler: (request: Request, credential: ApiCredential) => Promise<Response>) {
  return withRequestContext(async (request: Request, context: { params: Promise<{ eventId: string }> }) => {
    const { eventId } = await context.params;
    const auth = await authenticateApiRequest(request, { capability, eventId });
    if (!auth.ok) return apiAuthErrorResponse(auth);
    let response: Response;
    try {
      response = await handler(request, auth.credential);
    } catch (error) {
      logError("External API request failed.", error);
      response = apiErrorResponse(500, "API_ERROR", "The request could not be completed. Try again.");
    }
    for (const [name, value] of Object.entries(apiRateLimitHeaders(auth.credential.rateLimit))) response.headers.set(name, value);
    response.headers.set("Cache-Control", "no-store");
    return response;
  });
}

export const API_DEFAULT_PAGE_SIZE = 50;
export const API_MAX_PAGE_SIZE = 100;
