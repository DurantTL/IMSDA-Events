import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { churchApiError } from "@/modules/constituency-session/church-api-errors";
import { churchSetupSchema } from "@/modules/constituency-session/church-domain";
import { saveChurchMembers } from "@/modules/constituency-session/church-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/** Saves a church's number of members (#2047, slice 4). System administrator only, module on, audited with ids. */
async function putHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const form = churchSetupSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await saveChurchMembers(eventId, actor.id, form), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return churchApiError(error, "Saving the church");
  }
}

export const PUT = withRequestContext(putHandler);
