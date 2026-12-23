import { withRequestContext } from "@/lib/request-context";
import { readJsonWithLimit } from "@/modules/access/request-body-limits";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { attendeePhotoEvent } from "@/modules/event-photos/access";
import { answerPhotoPermission, getPhotoPermissionView } from "@/modules/event-photos/consent";
import { photoPermissionAnswersSchema } from "@/modules/event-photos/domain";
import { eventPhotoApiError, photoAttendee, photoJson } from "@/modules/event-photos/route-support";

/** The parent question (#314), read and changed by the signed-in attendee for their own registrations. */
type Context = { params: Promise<{ eventId: string }> };

async function getHandler(_request: Request, context: Context) {
  try {
    const { eventId } = await context.params;
    const own = await photoAttendee();
    if (own.response) return own.response;
    const { allRegistrationIds } = await attendeePhotoEvent(own.account, { id: eventId }, { includeArchived: true });
    return photoJson(await getPhotoPermissionView(eventId, allRegistrationIds, own.account));
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

async function putHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const own = await photoAttendee();
    if (own.response) return own.response;
    const { allRegistrationIds: registrationIds } = await attendeePhotoEvent(own.account, { id: eventId }, { includeArchived: true });
    const input = photoPermissionAnswersSchema.parse(await readJsonWithLimit(request, 16 * 1_024));
    await answerPhotoPermission({ eventId, registrationIds, ...input, actor: { account: own.account } });
    return photoJson(await getPhotoPermissionView(eventId, registrationIds, own.account));
  } catch (error) {
    return eventPhotoApiError(error);
  }
}

export const GET = withRequestContext(getHandler);
export const PUT = withRequestContext(putHandler);
