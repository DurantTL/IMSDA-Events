import { withRequestContext } from "@/lib/request-context";
import { CommunityError } from "@/modules/community/repository";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { uploadEventPhoto } from "@/modules/event-photos/repository";
import { eventPhotoApiError, photoAttendee, photoJson } from "@/modules/event-photos/route-support";
import { readEventPhotoUpload } from "@/modules/event-photos/upload-request";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkAttendeeCommunityPostRateLimit, checkAttendeeEventPhotoRateLimit } from "@/modules/rate-limit/service";

/** A registered adult attendee shares a photo (#314). It waits for staff review before anyone else sees it. */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const own = await photoAttendee();
    if (own.response) return own.response;
    const rateLimit = await checkAttendeeEventPhotoRateLimit(request, own.account.id, eventId);
    if (!rateLimit.allowed) {
      return applyRateLimitHeaders(photoJson({ error: "RATE_LIMITED", message: "You are sending photos too quickly. Please wait and try again." }, { status: 429 }), rateLimit);
    }
    const upload = await readEventPhotoUpload(request);
    if (upload.response) return upload.response;
    if (upload.fields.shareToCommunity) {
      const postLimit = await checkAttendeeCommunityPostRateLimit(request, own.account.id, eventId, "post");
      if (!postLimit.allowed) {
        return applyRateLimitHeaders(photoJson({ error: "RATE_LIMITED", message: "You are posting too quickly. Please wait and try again." }, { status: 429 }), postLimit);
      }
    }
    const photo = await uploadEventPhoto(own.account, eventId, upload.fields, upload.bytes);
    return applyRateLimitHeaders(photoJson({ id: photo.id }, { status: 201 }), rateLimit);
  } catch (error) {
    if (error instanceof CommunityError) return photoJson({ error: error.code, message: error.message }, { status: error.status });
    return eventPhotoApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
