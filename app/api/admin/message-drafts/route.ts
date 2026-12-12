import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireBlockBuilderAccess } from "@/modules/content-blocks/access";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { messageDraftCreateSchema } from "@/modules/content-blocks/draft-schemas";
import { createMessageDraft } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

/** Starts a block email draft (#2190). Staff only; the actor is read from the sign-in, never the request. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const actor = await requireBlockBuilderAccess();
    const input = messageDraftCreateSchema.parse(await readDraftJson(request));
    const id = await createMessageDraft(actor, input.title);
    return Response.json({ id }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Starting the draft");
  }
}

export const POST = withRequestContext(postHandler);
