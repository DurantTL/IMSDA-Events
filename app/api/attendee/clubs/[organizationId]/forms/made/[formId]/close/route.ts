import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { closeMadeForm } from "@/modules/club-made-forms/repository";

type RouteContext = { params: Promise<{ organizationId: string; formId: string }> };

/** Closes a club-made form (#2098): its open links stop working and nothing more can be sent. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const { closedLinks } = await closeMadeForm(viewer, organizationId, formId);
    return Response.json({ ok: true, closedLinks }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Closing a club-made form");
  }
}

export const POST = withRequestContext(postHandler);
