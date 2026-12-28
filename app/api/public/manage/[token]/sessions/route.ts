import { z } from "zod";
import { logError } from "@/lib/logger";
import { DEFAULT_JSON_BODY_MAX_BYTES, readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { EventSessionError } from "@/modules/event-sessions/repository";
import { getRegistrantSessionView, registrantRemoveSignup, registrantSignUp, type RegistrantSessionAccess } from "@/modules/event-sessions/signups";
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

const inputSchema = z.object({ attendeeId: z.string().min(1).max(64), occurrenceId: z.string().min(1).max(64),
  /** The fee the page showed for the choice (#2428). */
  expectedFeeCents: z.number().int().min(0).optional(),
}).strict();

type Context = { params: Promise<{ token: string }> };
type Change = (access: RegistrantSessionAccess, input: z.infer<typeof inputSchema>) => Promise<void>;

/** Signing one of the registration's own people up for a session time, or removing them, from the private link (#207). */
async function change(request: Request, context: Context, apply: Change) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  let rateLimit: RateLimitOutcome | undefined;
  const reply = (body: unknown, status = 200) => {
    const response = Response.json(body, { status, headers: privateHeaders });
    return rateLimit ? applyRateLimitHeaders(response, rateLimit) : response;
  };
  try {
    const { token } = await context.params;
    rateLimit = await checkPublicManageRateLimit(request, token, "sessions");
    if (!rateLimit.allowed) return reply({ error: "RATE_LIMITED", message: "Too many updates for this private registration link. Try again later." }, 429);
    const access = await authorizeRegistrationAccessToken(token);
    if (!access) return reply({ error: "REGISTRATION_ACCESS_UNAVAILABLE", message: "This private registration link is invalid or no longer active." }, 404);
    const registration = { registrationId: access.registrationId, eventId: access.eventId };
    await apply(registration, inputSchema.parse(await readJsonWithLimit(request, DEFAULT_JSON_BODY_MAX_BYTES)));
    return reply({ view: await getRegistrantSessionView(registration) });
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return reply({ error: "INVALID_REQUEST", message: "Choose a session and try again." }, 400);
    if (error instanceof EventSessionError) return reply({ error: error.code, message: error.message }, error.code === "NOT_FOUND" ? 404 : 409);
    logError("A session sign-up change failed.", error);
    return reply({ error: "SESSION_SIGNUP_FAILED", message: "The change could not be saved. Try again in a moment." }, 500);
  }
}

export const POST = withRequestContext((request: Request, context: Context) => change(request, context, (access, input) => registrantSignUp(access, input)));
export const DELETE = withRequestContext((request: Request, context: Context) => change(request, context, (access, input) => registrantRemoveSignup(access, input)));
