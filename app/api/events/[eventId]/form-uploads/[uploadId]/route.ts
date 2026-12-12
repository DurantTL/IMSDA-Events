import { readFormUpload } from "@/modules/form-uploads/repository";
import { formUploadActor, formUploadApiError } from "@/modules/form-uploads/route-support";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string; uploadId: string }> };

/** Serves one uploaded file to the signed-in person the short-lived link was issued to. Role is checked again; the read is audited. */
async function getHandler(request: Request, context: RouteContext) {
  try {
    const { eventId, uploadId } = await context.params;
    const actor = await formUploadActor(eventId);
    const token = new URL(request.url).searchParams.get("token") ?? "";
    return await readFormUpload({ eventId, uploadId, token, actor });
  } catch (error) {
    return formUploadApiError(error, "Opening the uploaded file");
  }
}

export const GET = withRequestContext(getHandler);
