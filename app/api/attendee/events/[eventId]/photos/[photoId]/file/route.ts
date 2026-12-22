import { withRequestContext } from "@/lib/request-context";
import { attendeePhotoFile } from "@/modules/event-photos/repository";
import { eventPhotoApiError, photoAttendee, photoFileResponse, photoSize } from "@/modules/event-photos/route-support";

/** Delivers a photo to someone allowed to see it (#314). */
async function getHandler(request: Request, context: { params: Promise<{ eventId: string; photoId: string }> }) {
  try {
    const { eventId, photoId } = await context.params;
    const own = await photoAttendee();
    if (own.response) return own.response;
    return await photoFileResponse(await attendeePhotoFile(own.account, eventId, photoId, photoSize(request)));
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
