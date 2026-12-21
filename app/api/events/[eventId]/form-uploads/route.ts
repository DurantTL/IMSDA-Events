import { listRegistrationFormUploads } from "@/modules/form-uploads/repository";
import { formUploadActor, formUploadApiError } from "@/modules/form-uploads/route-support";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ eventId: string }> };

/** The uploaded files on one registration that the signed-in person's role may open (#151). Names only; opening one is a separate, audited step. */
async function getHandler(request: Request, context: RouteContext) {
  try {
    const { eventId } = await context.params;
    const actor = await formUploadActor(eventId);
    const registrationId = new URL(request.url).searchParams.get("registrationId") ?? "";
    if (!registrationId || registrationId.length > 100) {
      return Response.json({ error: "INVALID_REQUEST", message: "Choose a registration." }, { status: 422 });
    }
    return Response.json(await listRegistrationFormUploads({ eventId, registrationId, actor }), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return formUploadApiError(error, "Loading the uploaded files");
  }
}

export const GET = withRequestContext(getHandler);
