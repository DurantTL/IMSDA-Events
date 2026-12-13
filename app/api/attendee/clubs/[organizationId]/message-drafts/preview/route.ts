import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubDraftAccess } from "@/modules/club-messages/draft-access";
import { clubDraftApiError } from "@/modules/club-messages/draft-api-errors";
import { readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { previewBlockEmail } from "@/modules/content-blocks/draft-preview";
import { clubPreviewInputSchema } from "@/modules/content-blocks/draft-schemas";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

/** Renders a club draft as it is on screen, without saving or sending anything (#2190). Held to the club block set. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    await requireClubDraftAccess(organizationId);
    const input = clubPreviewInputSchema.parse(await readDraftJson(request));
    return Response.json(await previewBlockEmail(input), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return clubDraftApiError(error, "Previewing the draft");
  }
}

export const POST = withRequestContext(postHandler);
