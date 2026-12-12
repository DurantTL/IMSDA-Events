import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { deleteMadeFormReply } from "@/modules/club-made-forms/repository";

type RouteContext = { params: Promise<{ organizationId: string; formId: string; replyId: string }> };

/** Deletes one family's answer to a club-made form, with their link, so the form can be sent again. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId, replyId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    await deleteMadeFormReply(viewer, organizationId, formId, replyId);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Deleting a club-made form reply");
  }
}

export const POST = withRequestContext(postHandler);
