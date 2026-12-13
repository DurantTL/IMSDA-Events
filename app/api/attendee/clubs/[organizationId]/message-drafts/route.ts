import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubDraftAccess } from "@/modules/club-messages/draft-access";
import { clubDraftApiError } from "@/modules/club-messages/draft-api-errors";
import { readDraftJson } from "@/modules/content-blocks/draft-api-errors";
import { messageDraftCreateSchema } from "@/modules/content-blocks/draft-schemas";
import { createDraft } from "@/modules/content-blocks/drafts";
import { withRequestContext } from "@/lib/request-context";

type RouteContext = { params: Promise<{ organizationId: string }> };

/** Starts a block email draft for the club (#2190). The club and the author come from the sign-in and the club role, never the body. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const { scope, author } = await requireClubDraftAccess(organizationId);
    const input = messageDraftCreateSchema.parse(await readDraftJson(request));
    const id = await createDraft(scope, author, input.title);
    return Response.json({ id }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return clubDraftApiError(error, "Starting the draft");
  }
}

export const POST = withRequestContext(postHandler);
