import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { copyMadeForm } from "@/modules/club-made-forms/copy";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMadeFormWriteRateLimit } from "@/modules/rate-limit/service";

type RouteContext = { params: Promise<{ organizationId: string; formId: string }> };

/** A director or deputy copies one of the club's own club-made forms into a new draft (#2099). */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const limit = await checkClubMadeFormWriteRateLimit(request, viewer.actor.accountId, organizationId);
    if (!limit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "You have copied forms too many times. Wait a while, then try again." }, { status: 429 }), limit);
    }
    const { formId: newFormId } = await copyMadeForm(viewer, organizationId, formId);
    return Response.json({ form: { id: newFormId } }, { status: 201, headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Copying a club-made form");
  }
}

export const POST = withRequestContext(postHandler);
