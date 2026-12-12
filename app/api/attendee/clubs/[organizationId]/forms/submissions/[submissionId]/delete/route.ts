import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubLeaderViewer } from "@/modules/club-forms/access";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { deleteClubFormSubmission } from "@/modules/club-forms/links";

type RouteContext = { params: Promise<{ organizationId: string; submissionId: string }> };

/** A director or deputy deletes a filled or draft form of their own club, with the private link it came from. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, submissionId } = await context.params;
    const viewer = await requireClubLeaderViewer(organizationId);
    await deleteClubFormSubmission(viewer, organizationId, submissionId);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Deleting a filled club form");
  }
}

export const POST = withRequestContext(postHandler);
