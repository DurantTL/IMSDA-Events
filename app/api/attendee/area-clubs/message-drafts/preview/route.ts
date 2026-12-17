import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireAreaDraftAccess } from "@/modules/club-messages/area-draft-access";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { previewBlockEmail } from "@/modules/content-blocks/draft-preview";
import { previewInputSchema } from "@/modules/content-blocks/draft-schemas";
import { withRequestContext } from "@/lib/request-context";

/** Renders a coordinator's draft as it is on screen, without saving or sending anything (#2248). */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    await requireAreaDraftAccess();
    const input = previewInputSchema.parse(await readDraftJson(request));
    return Response.json(await previewBlockEmail(input), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Previewing the draft");
  }
}

export const POST = withRequestContext(postHandler);
