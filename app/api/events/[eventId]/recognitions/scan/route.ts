import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { passInputSchema } from "@/modules/recognitions/domain";
import { requireRecognitionsOn, resolveRecognitionPass } from "@/modules/recognitions/repository";

/**
 * Scan a pass to mark a recognition (#1683). The pass is the signed attendee pass the check-in desk scans; this only turns it into a
 * name and what that person already earned, and marking is the separate audited marks route. MANAGE_REGISTRATION, like marking.
 */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    await requirePermission(await getCurrentSession(), eventId, "MANAGE_REGISTRATION", findActiveMembership);
    await requireRecognitionsOn(eventId);
    const { pass } = passInputSchema.parse(await request.json());
    return jsonNoStore({ person: await resolveRecognitionPass(eventId, pass) });
  } catch (error) { return recognitionApiError(error); }
}

export const POST = withRequestContext(postHandler);
