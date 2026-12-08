import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireClubLeaderViewer } from "@/modules/club-forms/access";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { cancelClubFormDeletionRequest } from "@/modules/club-forms/deletion-requests";

type RouteContext = { params: Promise<{ organizationId: string; requestId: string }> };

/** A director or deputy takes back their own waiting deletion request. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, requestId } = await context.params;
    const viewer = await requireClubLeaderViewer(organizationId);
    await cancelClubFormDeletionRequest(viewer, organizationId, requestId);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Cancelling a club form deletion request");
  }
}

export const POST = withRequestContext(postHandler);
