import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { updateMadeForm } from "@/modules/club-made-forms/repository";

type RouteContext = { params: Promise<{ organizationId: string; formId: string }> };

/** Saves a club-made form's draft (#2098). A form that has been sent is locked and answers 409. */
async function patchHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    await updateMadeForm(viewer, organizationId, formId, await readClubFormJson(request));
    return Response.json({ form: { id: formId } }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Saving a club-made form");
  }
}

export const PATCH = withRequestContext(patchHandler);
