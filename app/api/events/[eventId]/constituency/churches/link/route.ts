import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { FORM_BODY_MAX_BYTES, readBoundedJson } from "@/modules/constituency-session/api-errors";
import { requireConstituencyAccess } from "@/modules/constituency-session/access";
import { churchApiError } from "@/modules/constituency-session/church-api-errors";
import { churchLinkSchema } from "@/modules/constituency-session/church-domain";
import { issueChurchLink, turnOffChurchLink } from "@/modules/constituency-session/church-repository";
import { withRequestContext } from "@/lib/request-context";

type Context = { params: Promise<{ eventId: string }> };

/**
 * Makes, replaces or turns off a church's private link (#2047, slice 4). System administrator only, module on. The new link's
 * token is in this one answer and nowhere else: only its hash is stored. Nothing is emailed from here.
 */
async function postHandler(request: Request, context: Context) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const actor = await requireConstituencyAccess(eventId);
    const form = churchLinkSchema.parse(await readBoundedJson(request, FORM_BODY_MAX_BYTES));
    const headers = { "Cache-Control": "no-store" };
    if (form.action === "TURN_OFF") {
      await turnOffChurchLink(eventId, actor.id, form.churchName);
      return Response.json({ turnedOff: true }, { headers });
    }
    const { token, expiresAt } = await issueChurchLink(eventId, actor.id, form.churchName);
    return Response.json({ path: `/constituency/${encodeURIComponent(token)}`, expiresAt: expiresAt.toISOString() }, { headers });
  } catch (error) {
    return churchApiError(error, "Changing the church link");
  }
}

export const POST = withRequestContext(postHandler);
