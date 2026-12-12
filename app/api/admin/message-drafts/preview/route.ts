import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireBlockBuilderAccess } from "@/modules/content-blocks/access";
import { draftApiError, readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { previewBlockEmail } from "@/modules/content-blocks/draft-preview";
import { previewInputSchema } from "@/modules/content-blocks/draft-schemas";
import { withRequestContext } from "@/lib/request-context";

/** Renders the draft as it is on screen, without saving or sending anything (#2190). Returns the email and its Send Check. */
async function postHandler(request: Request) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    await requireBlockBuilderAccess();
    const input = previewInputSchema.parse(await readDraftJson(request));
    return Response.json(await previewBlockEmail(input), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return draftApiError(error, "Previewing the draft");
  }
}

export const POST = withRequestContext(postHandler);
