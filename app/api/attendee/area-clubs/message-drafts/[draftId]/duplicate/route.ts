import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { draftApiError } from "@/modules/content-blocks/draft-api-errors";
import { duplicateDraft } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

/**
 * Copies one of the coordinator's own drafts into a new unsent draft (#2248). A draft is sent once and then locked, so this
 * is how the same email goes to another club. The request has no body; the copy is the signed-in coordinator's.
 */
async function postHandler(request: Request, context: { params: Promise<{ draftId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { scope, author } = await requireAreaDraftAccess();
    const { draftId } = await context.params;
    const id = await duplicateDraft(scope, author, draftId);
    return Response.json({ id }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Copying the draft");
  }
}

export const POST = withRequestContext(postHandler);
