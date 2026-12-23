import "server-only";

import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { jsonNoStore } from "@/modules/networking/api-errors";
import { rateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkNetworkingRateLimit } from "@/modules/rate-limit/service";
import { youthSocialRefusal } from "@/modules/youth-accounts/social";

/** The gate every attendee-side networking route shares (#87): signed in, sign-in step passed, then the rate limit. */
type Gate =
  | { response: Response; account: null }
  | { response: null; account: { id: string; verifiedEmail: string } };

export async function requireNetworkingAccount(request: Request, operation: "request" | "respond" | "profile" | "withdraw" | "safety"): Promise<Gate> {
  const current = await getCurrentAttendee();
  if (!current.account) return { account: null, response: jsonNoStore({ message: "Sign in first." }, 401) };
  const youthRefusal = youthSocialRefusal(current.account);
  if (youthRefusal) return { account: null, response: youthRefusal };
  if (await attendeeSignInStepPending()) {
    return { account: null, response: jsonNoStore({ code: "SECOND_STEP_REQUIRED", message: "Finish signing in first." }, 403) };
  }
  const limit = await checkNetworkingRateLimit(request, current.account.id, operation);
  if (!limit.allowed) {
    return { account: null, response: Response.json({ message: "Too many requests. Try again in a few minutes." }, { status: 429, headers: rateLimitHeaders(limit) }) };
  }
  return { account: current.account, response: null };
}
