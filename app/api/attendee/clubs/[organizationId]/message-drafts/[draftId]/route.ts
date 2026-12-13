import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubDraftAccess } from "@/modules/club-messages/draft-access";
import { clubDraftApiError } from "@/modules/club-messages/draft-api-errors";
import { readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { clubMessageDraftUpdateSchema } from "@/modules/content-blocks/draft-schemas";
import { deleteDraft, saveDraft } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ organizationId: string; draftId: string }> };
const noStore = { "Cache-Control": "private, no-store" };

/** Saves one of the club's drafts (#2190). The document is held to the club block set; a draft of another club is "not found". */
async function putHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, draftId } = await context.params;
    const { scope, author } = await requireClubDraftAccess(organizationId);
    const { baseUpdatedAt, ...input } = clubMessageDraftUpdateSchema.parse(await readDraftJson(request));
    const saved = await saveDraft(scope, author, draftId, input, baseUpdatedAt);
    return Response.json({ updatedAt: saved.updatedAt, updatedByName: saved.updatedByName }, { headers: noStore });
  } catch (error) {
    return clubDraftApiError(error, "Saving the draft");
  }
}

async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, draftId } = await context.params;
    const { scope, author } = await requireClubDraftAccess(organizationId);
    await deleteDraft(scope, author, draftId);
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    return clubDraftApiError(error, "Deleting the draft");
  }
}

export const PUT = withRequestContext(putHandler);
export const DELETE = withRequestContext(deleteHandler);
