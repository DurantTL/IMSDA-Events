import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { ruleInputSchema } from "@/modules/attendee-groups/domain";
import { createRule } from "@/modules/attendee-groups/repository";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await requireAttendeeGroupsAccess(eventId);
    return jsonNoStore(await createRule(eventId, ruleInputSchema.parse(await request.json()), access.user.id), 201);
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
