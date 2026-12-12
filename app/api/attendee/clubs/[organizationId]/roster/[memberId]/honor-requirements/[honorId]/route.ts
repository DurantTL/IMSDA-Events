import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { requireHonorsEditAccess } from "@/modules/honors/member-honor-access";
import { requirementProgressApiError } from "@/modules/requirement-progress/api-errors";
import { loadRequirementProgress, tickRequirement, untickRequirement } from "@/modules/requirement-progress/repository";
import { tickRequirementSchema, untickRequirementSchema } from "@/modules/requirement-progress/schemas";

type RouteContext = { params: Promise<{ organizationId: string; memberId: string; honorId: string }> };

/**
 * One member's requirements for one honor (#1689). Only the club's own roster roles (the honors edit gate) reach any of
 * this; an Area Coordinator, another club and anyone signed out are turned away, and a club that hasn't turned the tool on
 * gets a 404.
 */
async function getHandler(_request: Request, context: RouteContext) {
  try {
    const { organizationId, memberId, honorId } = await context.params;
    await requireHonorsEditAccess(organizationId);
    return Response.json(await loadRequirementProgress(organizationId, memberId, honorId));
  } catch (error) {
    return requirementProgressApiError(error, "Loading these requirements");
  }
}

async function postHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId, honorId } = await context.params;
    const actor = await requireHonorsEditAccess(organizationId);
    const input = tickRequirementSchema.parse(await request.json());
    await tickRequirement(organizationId, memberId, honorId, input, actor);
    return Response.json(await loadRequirementProgress(organizationId, memberId, honorId), { status: 201 });
  } catch (error) {
    return requirementProgressApiError(error, "Ticking this requirement");
  }
}

async function deleteHandler(request: Request, context: RouteContext) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, memberId, honorId } = await context.params;
    const actor = await requireHonorsEditAccess(organizationId);
    const input = untickRequirementSchema.parse(await request.json());
    await untickRequirement(organizationId, memberId, honorId, input.requirementKey, actor);
    return Response.json(await loadRequirementProgress(organizationId, memberId, honorId));
  } catch (error) {
    return requirementProgressApiError(error, "Unticking this requirement");
  }
}

export const GET = withRequestContext(getHandler);
export const POST = withRequestContext(postHandler);
export const DELETE = withRequestContext(deleteHandler);
