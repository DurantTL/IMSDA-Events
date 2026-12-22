import { withRequestContext } from "@/lib/request-context";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { rejectGuestClubOtherEvent } from "@/modules/club-registrations/event-gate";
import { requireParentSignupDirector } from "@/modules/parent-signups/access";
import { parentSignupApiError } from "@/modules/parent-signups/api-errors";
import { directorDecisionSchema } from "@/modules/parent-signups/domain";
import { decideSubmission } from "@/modules/parent-signups/review";

/** The director approves or declines one sign-up (#485). Director only, and only their own club's. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; eventId: string; submissionId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, eventId, submissionId } = await context.params;
    const { actor } = await requireParentSignupDirector(organizationId);
    const guestBlock = await rejectGuestClubOtherEvent(organizationId, eventId);
    if (guestBlock) return guestBlock;
    const decision = directorDecisionSchema.parse(await request.json());
    const result = await decideSubmission({ eventId, organizationId }, submissionId, decision, { kind: "DIRECTOR", actor });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return parentSignupApiError(error, "Deciding a parent sign-up");
  }
}

export const POST = withRequestContext(postHandler);
