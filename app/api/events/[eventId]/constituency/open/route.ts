import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { constituencyApiError } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { declareMeetingOpen } from "@/modules/constituency-session/checkin-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/** Declares the meeting open (#2047, slice 2): recorded once with who and when, audited. Only the dry-run reset takes it back. */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    return Response.json(await declareMeetingOpen(eventId, actor.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return constituencyApiError(error, "Declaring the meeting open");
  }
}

export const POST = withRequestContext(postHandler);
