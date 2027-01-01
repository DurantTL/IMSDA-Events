import { z } from "zod";
import { logError } from "@/lib/logger";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { selfChoiceInputSchema } from "@/modules/attendee-groups/domain";
import { AttendeeGroupError } from "@/modules/attendee-groups/repository";
import { chooseGroup, getSelfChoiceView } from "@/modules/attendee-groups/self-choice";
import { authorizeRegistrationAccessToken } from "@/modules/public-access/repository";
import { applyRateLimitHeaders, type RateLimitOutcome } from "@/modules/rate-limit/domain";
import { checkPublicManageRateLimit } from "@/modules/rate-limit/service";
import { withRequestContext } from "@/lib/request-context";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

type Context = { params: Promise<{ token: string }> };

/** Choosing a group for the registration's own people, from the private link (#2444). The page words each error code. */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  const reply = (body: unknown, status = 200) => {
    const response = Response.json(body, { status, headers: privateHeaders });
    return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
  };
  let registration: { registrationId: string; eventId: string } | undefined;
  try {
    const { token } = await context.params;
    rateLimit = await checkPublicManageRateLimit(request, token, "groups");
    if (!rateLimit.allowed) return reply({ error: "RATE_LIMITED" }, 429);
    const access = await authorizeRegistrationAccessToken(token);
    if (!access) return reply({ error: "REGISTRATION_ACCESS_UNAVAILABLE" }, 404);
    registration = { registrationId: access.registrationId, eventId: access.eventId };
    await chooseGroup(registration, selfChoiceInputSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES)));
    return reply({ view: await getSelfChoiceView(registration) });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return reply({ error: "INVALID_REQUEST" }, 400);
    // A refusal comes with the choices as they are now, so the page does not keep offering what is gone.
    if (error instanceof AttendeeGroupError) {
      const view = registration ? await getSelfChoiceView(registration).catch(() => undefined) : undefined;
      return reply({ error: error.code, view }, error.code === "NOT_FOUND" ? 404 : 409);
    }
    logError("A registrant's group choice failed.", error);
    return reply({ error: "GROUP_CHOICE_FAILED" }, 500);
  }
}

export const POST = withRequestContext(postHandler);
