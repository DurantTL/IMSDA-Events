import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { issueFormUploadAccess } from "@/modules/form-uploads/repository";
import { formUploadActor, formUploadApiError } from "@/modules/form-uploads/route-support";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string; uploadId: string }> };

/** Issues a short-lived link to one uploaded file, only to a signed-in person whose event role the field names. Audited. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, uploadId } = await context.params;
    const actor = await formUploadActor(eventId);
    const { token, expiresAt } = await issueFormUploadAccess({ eventId, uploadId, actor });
    return Response.json(
      { url: `/api/events/${encodeURIComponent(eventId)}/form-uploads/${encodeURIComponent(uploadId)}?token=${encodeURIComponent(token)}`, expiresAt: expiresAt.toISOString() },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return formUploadApiError(error, "Opening the uploaded file");
  }
}

export const POST = withRequestContext(postHandler);
