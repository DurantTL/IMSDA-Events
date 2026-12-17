import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { messageDraftCreateSchema } from "@/modules/content-blocks/draft-schemas";
import { createDraft, listDrafts } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

const noStore = { "Cache-Control": "private, no-store" };

/** The signed-in Area Coordinator's own block email drafts (#2248): names, subjects and dates, never a recipient. */
async function getHandler() {
  try {
    const { scope } = await requireAreaDraftAccess();
    return Response.json({ drafts: await listDrafts(scope) }, { headers: noStore });
  } catch (error) {
    return draftApiError(error, "Loading the drafts");
  }
}

/** Starts a block email draft for the signed-in Area Coordinator (#2248). The author comes from the sign-in, never the body. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { scope, author } = await requireAreaDraftAccess();
    const input = messageDraftCreateSchema.parse(await readDraftJson(request));
    const id = await createDraft(scope, author, input.title);
    return Response.json({ id }, { status: 201, headers: noStore });
  } catch (error) {
    return draftApiError(error, "Starting the draft");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
