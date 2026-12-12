import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { churchApiError } from "@/modules/constituency-session/church-api-errors";
import { reviewDecisionSchema } from "@/modules/constituency-session/church-domain";
import { reviewSubmission } from "@/modules/constituency-session/church-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string; submissionId: string }> };

/** Settles one church submission (#2047, slice 4): add it, say it is a listed person, or decline it. System administrator only, module on, audited with ids. */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, submissionId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const decision = reviewDecisionSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await reviewSubmission(eventId, submissionId, actor.id, decision), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return churchApiError(error, "Settling the submission");
  }
}

export const POST = withRequestContext(postHandler);
