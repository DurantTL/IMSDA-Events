import { z } from "zod";
import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { clubFormApiError, readClubFormJson } from "@/modules/club-forms/api-errors";
import { requireClubMadeFormsViewer } from "@/modules/club-made-forms/access";
import { startMadeFormFromSample } from "@/modules/club-made-forms/copy";
import { applyRateLimitHeaders } from "@/modules/rate-limit/domain";
import { checkClubMadeFormWriteRateLimit } from "@/modules/rate-limit/service";

type RouteContext = { params: Promise<{ organizationId: string }> };

const bodySchema = z.object({ sampleId: z.string().trim().min(1).max(80) }).strict();

/** A director or deputy starts a new draft from one of the conference's active sample forms (#2099). */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId } = await context.params;
    const viewer = await requireClubMadeFormsViewer(organizationId);
    const limit = await checkClubMadeFormWriteRateLimit(request, viewer.actor.accountId, organizationId);
    if (!limit.allowed) {
      return applyRateLimitHeaders(Response.json({ error: "RATE_LIMITED", message: "You have started forms too many times. Wait a while, then try again." }, { status: 429 }), limit);
    }
    const { sampleId } = bodySchema.parse(await readClubFormJson(request));
    const { formId } = await startMadeFormFromSample(viewer, organizationId, sampleId);
    return Response.json({ form: { id: formId } }, { status: 201, headers: { "Cache-Control": "private, no-store, max-age=0" } });
  } catch (error) {
    return clubFormApiError(error, "Starting a club-made form from a sample");
  }
}

export const POST = withRequestContext(postHandler);
