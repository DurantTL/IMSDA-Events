import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireHonorsVoidAccess } from "@/modules/honors/member-honor-access";
import { requirementProgressApiError } from "@/modules/requirement-progress/api-errors";
import { completeHonorFromRequirements, loadRequirementProgress } from "@/modules/requirement-progress/repository";
import { completeHonorSchema } from "@/modules/requirement-progress/schemas";

type RouteContext = { params: Promise<{ organizationId: string; memberId: string; honorId: string }> };

/**
 * "Mark honor complete" (#1689): writes the honor record through the existing path once every requirement is ticked.
 * A director or deputy only (the same gate as Void); a registrar can tick but gets 403 here.
 */
async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId, honorId } = await context.params;
    const actor = await requireHonorsVoidAccess(organizationId);
    const input = completeHonorSchema.parse(await request.json());
    await completeHonorFromRequirements(organizationId, memberId, honorId, input, actor);
    return Response.json(await loadRequirementProgress(organizationId, memberId, honorId), { status: 201 });
  } catch (error) {
    return requirementProgressApiError(error, "Marking this honor complete");
  }
}

export const POST = withRequestContext(postHandler);
