import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { jsonNoStore, recognitionApiError } from "@/modules/recognitions/api-errors";
import { requireRecognitionsOn, updateRecognition } from "@/modules/recognitions/repository";

/** Rename a recognition or switch it off or on (#1683): event setup, so CONFIGURE_EVENT like listing one. Marks are kept; audited. */
async function patchHandler(request: Request, context: { params: Promise<{ eventId: string; recognitionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, recognitionId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "CONFIGURE_EVENT", findActiveMembership);
    await requireRecognitionsOn(eventId);
    return jsonNoStore({ recognition: await updateRecognition(eventId, recognitionId, access.user.id, await request.json()) });
  } catch (error) { return recognitionApiError(error); }
}

export const PATCH = withRequestContext(patchHandler);
