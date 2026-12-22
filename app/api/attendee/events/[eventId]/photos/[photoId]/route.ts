import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { deleteOwnEventPhoto } from "@/modules/event-photos/repository";
import { eventPhotoApiError, photoAttendee, photoJson } from "@/modules/event-photos/route-support";

/** The uploader deletes their own photo (#314), at any time. */
async function deleteHandler(request: Request, context: { params: Promise<{ eventId: string; photoId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, photoId } = await context.params;
    const own = await photoAttendee();
    if (own.response) return own.response;
    await deleteOwnEventPhoto(own.account, eventId, photoId);
    return photoJson({ deleted: true });
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

export const DELETE = withRequestContext(deleteHandler);
