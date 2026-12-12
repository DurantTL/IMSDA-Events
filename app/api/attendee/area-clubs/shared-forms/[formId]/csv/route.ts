import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError } from "@/modules/club-forms/api-errors";
import { madeFormHelperId, requireMadeFormHelper } from "@/modules/club-made-forms/access";
import { buildMadeFormCsvForHelper } from "@/modules/club-made-forms/help-access";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMadeFormCsvRateLimit } from "@/modules/rate-limit/service";
import { csvDownloadResponse, exportFileName } from "@/modules/reporting/export-response";

type RouteContext = { params: Promise<{ formId: string }> };

/**
 * The CSV of a club-made form shared with an Area Coordinator (#2099), only while their grant is live: the server compares the
 * grant's end with its own clock on this request. A POST because every download is logged.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { formId } = await context.params;
    const helper = await requireMadeFormHelper("AREA_COORDINATOR");
    const limit = await checkClubMadeFormCsvRateLimit(request, madeFormHelperId(helper), formId);
    if (!limit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "You have downloaded this form too many times. Wait a while, then try again." }, { status: 429 }), limit);
    }
    const { csv } = await buildMadeFormCsvForHelper(helper, formId);
    return csvDownloadResponse(csv, exportFileName({ scope: formId, kind: "club-made-form-answers" }));
  } catch (error) {
    return clubFormApiError(error, "Downloading a shared club-made form");
  }
}

export const POST = withRequestContext(postHandler);
