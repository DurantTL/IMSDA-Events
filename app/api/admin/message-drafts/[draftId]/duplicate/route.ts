import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireBlockBuilderAccess } from "@/modules/content-blocks/access";
import { draftApiError } from "@/modules/content-blocks/draft-api-errors";
import { duplicateMessageDraft } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

/**
 * Copies a staff draft into a new unsent draft (#2248). A draft is sent once and then locked, so this is how the same
 * email goes to another club. Staff only; the actor comes from the sign-in and the request has no body.
 */
async function postHandler(request: Request, context: { params: Promise<{ draftId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireBlockBuilderAccess();
    const { draftId } = await context.params;
    const id = await duplicateMessageDraft(actor, draftId);
    return Response.json({ id }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Copying the draft");
  }
}

export const POST = withRequestContext(postHandler);
