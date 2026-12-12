import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireBlockBuilderAccess } from "@/modules/content-blocks/access";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { messageDraftUpdateSchema } from "@/modules/content-blocks/draft-schemas";
import { deleteMessageDraft, saveMessageDraft } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ draftId: string }> };
const noStore = { "Cache-Control": "private, no-store" };

/** Saves a block email draft (#2190). The document is checked with the shared block schema before it is written. */
async function putHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireBlockBuilderAccess();
    const { draftId } = await context.params;
    const { baseUpdatedAt, ...input } = messageDraftUpdateSchema.parse(await readDraftJson(request));
    const saved = await saveMessageDraft(actor, draftId, input, baseUpdatedAt);
    return Response.json({ updatedAt: saved.updatedAt, updatedByName: saved.updatedByName }, { headers: noStore });
  } catch (error) {
    return draftApiError(error, "Saving the draft");
  }
}

async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireBlockBuilderAccess();
    const { draftId } = await context.params;
    await deleteMessageDraft(actor, draftId);
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return draftApiError(error, "Deleting the draft");
  }
}

export const PUT = withRequestContext(putHandler);
export const DELETE = withRequestContext(deleteHandler);
