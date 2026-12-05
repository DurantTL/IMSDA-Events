import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { removeMadeFormHelp } from "@/modules/club-made-forms/help-access";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMadeFormHelpRateLimit } from "@/modules/rate-limit/service";

type RouteContext = { params: Promise<{ organizationId: string; formId: string; grantId: string }> };

/** Removes a helper's access to a club-made form at once (#2099). The club's director or deputy only. */
async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId, grantId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const limit = await checkClubMadeFormHelpRateLimit(request, viewer.actor.accountId, organizationId);
    if (!limit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "You have changed who can help too many times. Wait a while, then try again." }, { status: 429 }), limit);
    }
    await removeMadeFormHelp(viewer, organizationId, formId, grantId);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Removing access to a club-made form");
  }
}

export const DELETE = withRequestContext(deleteHandler);
