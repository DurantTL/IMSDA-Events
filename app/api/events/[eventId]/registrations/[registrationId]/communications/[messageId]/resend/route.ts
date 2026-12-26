import { z } from "zod";
import { AccessDeniedError, effectivePermissions, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { messagingApiError } from "@/modules/communications/api-errors";
import { resendTimelineMessage } from "@/modules/communications/timeline-resend";
import { findActiveMembership } from "@/modules/events/repository";
import { withRequestContext } from "@/lib/request-context";

const inputSchema = z.object({ clientRequestId: z.uuid() }).strict();

/**
 * "Send again" from a registration's communication timeline (#179). Needs what sending email needs
 * (MANAGE_COMMUNICATIONS) and what the timeline needs (VIEW_SENSITIVE_DATA), checked here from the session.
 */
async function postHandler(
  request: Request,
  context: { params: Promise<{ eventId: string; registrationId: string; messageId: string }> },
) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, registrationId, messageId } = await context.params;
    const { user, membership } = await requirePermission(await getCurrentSession(), eventId, "MANAGE_COMMUNICATIONS", findActiveMembership);
    if (!effectivePermissions(user, membership).includes("VIEW_SENSITIVE_DATA")) {
      throw new AccessDeniedError("Your event role does not include access to attendee names and contact details.", 403, "PERMISSION_DENIED");
    }
    const { clientRequestId } = inputSchema.parse(await request.json());
    const operation = await resendTimelineMessage({ eventId, registrationId, messageId, clientRequestId, actorUserId: user.id });
    return Response.json({ operation }, { status: 201 });
  } catch (error) {
    return messagingApiError(error, "Sending the email again");
  }
}

export const POST = withRequestContext(postHandler);
