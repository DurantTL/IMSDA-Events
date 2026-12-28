import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeeGroupsApiError, jsonNoStore, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { previewImport } from "@/modules/attendee-groups/bulk";
import { importPreviewSchema } from "@/modules/attendee-groups/domain";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(request: Request, context: { params: Promise<{ eventId: string; typeId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, typeId } = await context.params;
    await requireAttendeeGroupsAccess(eventId);
    const { csv } = importPreviewSchema.parse(await request.json());
    return jsonNoStore(await previewImport(eventId, typeId, csv));
  } catch (error) {
    return attendeeGroupsApiError(error);
  }
}

export const POST = withRequestContext(postHandler);
