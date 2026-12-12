import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { buildMadeFormCsvForClub } from "@/modules/club-made-forms/help-access";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMadeFormCsvRateLimit } from "@/modules/rate-limit/service";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";

type RouteContext = { params: Promise<{ organizationId: string; formId: string }> };

/** The CSV of one club-made form's answers for the club's director or deputy (#2099). A POST because every download is logged. */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, formId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const limit = await checkClubMadeFormCsvRateLimit(request, viewer.actor.accountId, formId);
    if (!limit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "You have downloaded this form too many times. Wait a while, then try again." }, { status: 429 }), limit);
    }
    const { csv } = await buildMadeFormCsvForClub(viewer, organizationId, formId);
    return csvDownloadResponse(csv, exportFileName({ scope: formId, kind: "club-made-form-answers" }));
  } catch (error) {
    return clubFormApiError(error, "Downloading club-made form answers");
  }
}

export const POST = withRequestContext(postHandler);
