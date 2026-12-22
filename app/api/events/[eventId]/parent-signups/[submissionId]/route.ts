import { withRequestContext } from "@/lib/request-context";
import { requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { findActiveMembership } from "@/modules/events/repository";
import { parentSignupApiError } from "@/modules/parent-signups/api-errors";
import { staffOverrideSchema } from "@/modules/parent-signups/domain";
import { decideSubmission } from "@/modules/parent-signups/review";

/**
 * Conference staff override a director's decision on a parent sign-up (#485), with a reason that is recorded. Staff who
 * manage the event's registrations (MANAGE_REGISTRATION).
 */
async function postHandler(request: Request, context: { params: Promise<{ eventId: string; submissionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, submissionId } = await context.params;
    const access = await requirePermission(await getCurrentSession(), eventId, "MANAGE_REGISTRATION", findActiveMembership);
    const decision = staffOverrideSchema.parse(await request.json());
    const result = await decideSubmission({ eventId }, submissionId, decision, { kind: "CONFERENCE", userId: access.user.id });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return parentSignupApiError(error, "Overriding a parent sign-up decision");
  }
}

export const POST = withRequestContext(postHandler);
