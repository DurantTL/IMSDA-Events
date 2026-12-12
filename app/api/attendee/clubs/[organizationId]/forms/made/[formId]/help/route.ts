import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { grantMadeFormHelp } from "@/modules/club-made-forms/help-access";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMadeFormHelpRateLimit } from "@/modules/rate-limit/service";

type RouteContext = { params: Promise<{ organizationId: string; formId: string }> };

/**
 * Gives one person read access to one club-made form for a set time (#2099). The club's director or deputy only; the
 * person must be one of the club's Area Coordinators or a conference staff member. Rate limited, and logged without answers.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const limit = await checkClubMadeFormHelpRateLimit(request, viewer.actor.accountId, organizationId);
    if (!limit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "You have changed who can help too many times. Wait a while, then try again." }, { status: 429 }), limit);
    }
    const result = await grantMadeFormHelp(viewer, organizationId, formId, await readClubFormJson(request));
    return Response.json({ ok: true, ...result }, { headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Giving access to a club-made form");
  }
}

export const POST = withRequestContext(postHandler);
