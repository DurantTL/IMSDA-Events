import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError, FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { delegateFormSchema } from "@/modules/constituency-session/domain";
import { removeDelegate, updateDelegate } from "@/modules/constituency-session/repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string; delegateId: string }> };

/** Changes one delegate (#2047). System administrator only, module on, audited with ids, never names. */
async function patchHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, delegateId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const form = delegateFormSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await updateDelegate(eventId, delegateId, actor.id, form), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Saving the delegate");
  }
}

/** Removes one delegate from the list (#2047). Audited; the page asks first. */
async function deleteHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, delegateId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    await removeDelegate(eventId, delegateId, actor.id);
    return Response.json({ removed: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Removing the delegate");
  }
}

export const PATCH = withRequestContext(patchHandler);
export const DELETE = withRequestContext(deleteHandler);
