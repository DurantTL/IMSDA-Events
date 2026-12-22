import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { answerPhotoPermission, getPhotoPermissionView } from "@/modules/event-photos/consent";
import { photoPermissionAnswersSchema } from "@/modules/event-photos/domain";
import { eventPhotoApiError, photoJson } from "@/modules/event-photos/route-support";
import { authorizeRegistrationAccessToken } from "@/modules/public-access/repository";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkPublicManageRateLimit } from "@/modules/rate-limit/service";

/** The parent question (#314) from a registration's private link: shown on the confirmation and the manage page. */
type Context = { params: Promise<{ token: string }> };

async function handle(request: Request, context: Context, operation: "read" | "update") {
  try {
    const { token } = await context.params;
    const rateLimit = await checkPublicManageRateLimit(request, token, operation);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(photoJson({ error: "RATE_LIMITED", message: "Too many requests for this private registration link. Try again later." }, { status: 429 }), rateLimit);
    }
    const access = await authorizeRegistrationAccessToken(token);
    if (!access) {
      return photoJson({ error: "REGISTRATION_ACCESS_UNAVAILABLE", message: "This private registration link is invalid or no longer active." }, { status: 404 });
    }
    if (operation === "update") {
      const input = photoPermissionAnswersSchema.parse(await readJsonWithLimit(request, 16 * 1_024));
      await answerPhotoPermission({ eventId: access.eventId, registrationIds: [access.registrationId], ...input, actor: { privateLink: true } });
    }
    return applyRateLimitHeaders(photoJson(await getPhotoPermissionView(access.eventId, [access.registrationId])), rateLimit);
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

async function getHandler(request: Request, context: Context) {
  return handle(request, context, "read");
}

async function putHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  return handle(request, context, "update");
}

export const GET = withRequestContext(getHandler);
export const PUT = withRequestContext(putHandler);
