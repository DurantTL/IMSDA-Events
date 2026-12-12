import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { placeFormUploadHold, releaseFormUploadHold } from "@/modules/form-uploads/repository";
import { formUploadActor, formUploadApiError } from "@/modules/form-uploads/route-support";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string; uploadId: string }> };

const noStore = { "Cache-Control": "private, no-store" };

/** Places a retention hold on one uploaded file (#151): it is kept past its retention year and blocks event deletion. System administrator or Event Admin only. Audited. */
async function putHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, uploadId } = await context.params;
    const result = await placeFormUploadHold({ eventId, uploadId, actor: await formUploadActor(eventId) });
    return Response.json({ held: result.held }, { headers: noStore });
  } catch (error) {
    return formUploadApiError(error, "Placing the retention hold");
  }
}

/** Releases the retention hold; the next sweep deletes the file if its retention year has passed. Same permission and audit. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, uploadId } = await context.params;
    const result = await releaseFormUploadHold({ eventId, uploadId, actor: await formUploadActor(eventId) });
    return Response.json({ held: result.held }, { headers: noStore });
  } catch (error) {
    return formUploadApiError(error, "Releasing the retention hold");
  }
}

export const PUT = withRequestContext(putHandler);
export const DELETE = withRequestContext(deleteHandler);
