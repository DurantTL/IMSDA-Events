import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError, FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { checkInSchema } from "@/modules/constituency-session/checkin-domain";
import { checkInDelegate } from "@/modules/constituency-session/checkin-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/**
 * Checks one delegate in (#2047, slice 2). System administrator only, module on, checked on every request. Checking in a
 * delegate who is already in is a no-op that answers `alreadyCheckedIn`, so a double tap counts once. Audited with ids only.
 */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const body = checkInSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await checkInDelegate(eventId, actor.id, body.delegateId, body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Checking in the delegate");
  }
}

export const POST = withRequestContext(postHandler);
