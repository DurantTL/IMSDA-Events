import "server-only";

import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { jsonNoStore } from "@/modules/exhibitor-leads/api-errors";
import { checkExhibitorRateLimit } from "@/modules/rate-limit/service";
import { rateLimitHeaders } from "@/modules/rate-limit/domain";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

/**
 * The gate every attendee-side exhibitor route shares (#87): a signed-in account that has passed its sign-in step, then
 * the rate limit. The account and its verified email come from the session, never from the request.
 */
type Gate =
  | { response: Response; account: null }
  | { response: null; account: { id: string; verifiedEmail: string; displayName: string } };

export async function requireExhibitorAccount(request: Request, operation: "share" | "withdraw" | "followup" | "export"): Promise<Gate> {
  const current = await getCurrentAttendee();
  if (!current.account) return { account: null, response: jsonNoStore({ message: "Sign in first." }, 401) };
  const youthRefusal = youthSocialRefusal(current.account);
  if (youthRefusal) return { account: null, response: youthRefusal };
  if (await attendeeSignInStepPending()) {
    return { account: null, response: jsonNoStore({ code: "SECOND_STEP_REQUIRED", message: "Finish signing in first." }, 403) };
  }
  const limit = await checkExhibitorRateLimit(request, current.account.id, operation);
  if (!limit.allowed) {
    return { account: null, response: Response.json({ message: "Too many requests. Try again in a few minutes." }, { status: 429, headers: rateLimitHeaders(limit) }) };
  }
  return { account: current.account, response: null };
}
