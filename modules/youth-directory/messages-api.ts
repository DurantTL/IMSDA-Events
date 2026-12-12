import { AccessDeniedError } from "@/modules/access/authorization";
import { readRosterJson, rosterApiError } from "@/modules/club-rosters/api-errors";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireYouthDirectoryAccess } from "@/modules/youth-directory/access";
import { YouthMessageError } from "@/modules/youth-directory/messages";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkYouthMessagesRateLimit } from "@/modules/rate-limit/service";
import type { YouthDirectoryViewer } from "@/modules/youth-directory/access";

const STATUS: Record<YouthMessageError["code"], number> = {
  NOT_ALLOWED: 403,
  NO_RECIPIENTS: 422,
  DAILY_LIMIT: 429,
  EMAIL_NOT_CONFIGURED: 503,
  REQUEST_CONFLICT: 409,
  MESSAGING_OFF: 403,
  GROUP_CHANGED: 409,
};

const noStore = { "Cache-Control": "no-store" };

/** Route errors for youth director messages (#1685): its own refusals with their own status, the staff access refusals as they are, everything else through the roster's mapping. */
export function youthMessageApiError(error: unknown, action: string) {
  if (error instanceof YouthMessageError) {
    return Response.json({ error: error.code, message: error.message }, { status: STATUS[error.code], headers: noStore });
  }
  if (error instanceof AccessDeniedError) {
    return Response.json({ error: error.code, message: error.message }, { status: error.status, headers: noStore });
  }
  return rosterApiError(error, action);
}

/**
 * The steps both message routes share, in order: refuse another origin, check Youth Admin access from the database,
 * rate-limit, then read the body. `run` gets the viewer and the parsed body.
 */
export async function handleYouthMessageRequest<T>(
  request: Request,
  kind: "preview" | "send",
  action: string,
  parse: (body: unknown) => T,
  run: (viewer: YouthDirectoryViewer, input: T) => Promise<Response>,
) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const viewer = await requireYouthDirectoryAccess();
    const rateLimit = await checkYouthMessagesRateLimit(request, `user:${viewer.user.id}`, kind);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "Too many requests. Try again later." }, { status: 429, headers: noStore }), rateLimit);
    }
    const response = await run(viewer, parse(await readRosterJson(request)));
    return applyRateLimitHeaders(response, rateLimit);
  } catch (error) {
    return youthMessageApiError(error, action);
  }
}
