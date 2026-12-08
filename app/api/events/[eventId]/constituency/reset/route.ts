import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError, FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { resetSchema } from "@/modules/constituency-session/checkin-domain";
import { resetCheckIns } from "@/modules/constituency-session/checkin-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/** The dry-run reset (#2047, slice 2): clears every check-in and the declared-open moment after a typed confirmation. Audited with counts only. */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const body = resetSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    return Response.json(await resetCheckIns(eventId, actor.id, body.confirmation), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Resetting the check-ins");
  }
}

export const POST = withRequestContext(postHandler);
