import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError, FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { delegateFormSchema } from "@/modules/constituency-session/domain";
import { createDelegate } from "@/modules/constituency-session/repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/** Adds one delegate by hand (#2047). System administrator only, and only where the module is on; audited with ids, never names. */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const form = delegateFormSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await createDelegate(eventId, actor.id, form), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Adding the delegate");
  }
}

export const POST = withRequestContext(postHandler);
