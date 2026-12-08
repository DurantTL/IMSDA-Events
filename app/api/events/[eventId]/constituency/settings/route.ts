import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError, FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { settingsSchema } from "@/modules/constituency-session/checkin-domain";
import { saveSessionSettings } from "@/modules/constituency-session/checkin-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/** Saves the quorum percent and whether virtual attendance counts (#2047, slice 2). System administrator only, module on, audited. */
async function patchHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const form = settingsSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await saveSessionSettings(eventId, actor.id, form), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Saving the session settings");
  }
}

export const PATCH = withRequestContext(patchHandler);
