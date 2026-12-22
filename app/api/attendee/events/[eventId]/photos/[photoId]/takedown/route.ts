import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { eventPhotoTakedownSchema } from "@/modules/event-photos/domain";
import { requestEventPhotoTakedown } from "@/modules/event-photos/repository";
import { eventPhotoApiError, photoAttendee, photoJson } from "@/modules/event-photos/route-support";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkAttendeeEventPhotoRateLimit } from "@/modules/rate-limit/service";

/** A registered attendee asks for a photo to be taken down (#314); it is hidden until staff decide. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string; photoId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, photoId } = await context.params;
    const own = await photoAttendee();
    if (own.response) return own.response;
    const rateLimit = await checkAttendeeEventPhotoRateLimit(request, own.account.id, eventId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(photoJson({ error: "RATE_LIMITED", message: "Please wait and try again." }, { status: 429 }), rateLimit);
    }
    const input = eventPhotoTakedownSchema.parse(await readJsonWithLimit(request, 8 * 1_024));
    await requestEventPhotoTakedown(own.account, eventId, photoId, input);
    return applyRateLimitHeaders(photoJson({ hidden: true }, { status: 201 }), rateLimit);
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
