import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { messageDraftUpdateSchema } from "@/modules/content-blocks/draft-schemas";
import { deleteDraft, saveDraft } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ draftId: string }> };
const noStore = { "Cache-Control": "private, no-store" };

/** Saves one of the signed-in coordinator's own drafts (#2248). Another coordinator's draft, or a staff draft, is "not found". */
async function putHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { scope, author } = await requireAreaDraftAccess();
    const { draftId } = await context.params;
    const { baseUpdatedAt, ...input } = messageDraftUpdateSchema.parse(await readDraftJson(request));
    const saved = await saveDraft(scope, author, draftId, input, baseUpdatedAt);
    return Response.json({ updatedAt: saved.updatedAt, updatedByName: saved.updatedByName }, { headers: noStore });
  } catch (error) {
    return draftApiError(error, "Saving the draft");
  }
}

async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { scope, author } = await requireAreaDraftAccess();
    const { draftId } = await context.params;
    await deleteDraft(scope, author, draftId);
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return draftApiError(error, "Deleting the draft");
  }
}

export const PUT = withRequestContext(putHandler);
export const DELETE = withRequestContext(deleteHandler);
