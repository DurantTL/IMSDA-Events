import { AccessDeniedError, effectivePermissions, requirePermission } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { messagingApiError } from "@/modules/communications/api-errors";
import {
  getMessagingWorkspace,
  resendRegistrationConfirmation,
} from "@/modules/communications/messaging-repository";
import { confirmationResendInputSchema } from "@/modules/communications/schemas";
import { findActiveMembership } from "@/modules/events/repository";
import { withRequestContext } from "@/lib/request-context";

async function postHandler(
  request: Request,
  context: { params: Promise<{ eventId: string; messageId: string }> },
) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId, messageId } = await context.params;
    const access = await requirePermission(
      await getCurrentSession(),
      eventId,
      "MANAGE_COMMUNICATIONS",
      findActiveMembership,
    );
    const input = confirmationResendInputSchema.parse(await request.json());
    // A copy to a different address carries the registration's details, so it also needs the right to read and change it.
    if (input.correctedRecipientEmail) {
      const permissions = effectivePermissions(access.user, access.membership);
      if (!permissions.includes("VIEW_SENSITIVE_DATA") || !permissions.includes("MANAGE_REGISTRATION")) {
        throw new AccessDeniedError(
          "Sending a copy to a different address also needs permission to view sensitive data and manage registrations. Leave the corrected email blank to use the original recipient.",
          403,
          "PERMISSION_DENIED",
        );
      }
    }
    const operation = await resendRegistrationConfirmation(
      eventId,
      messageId,
      input,
      access.user.id,
    );
    const messaging = await getMessagingWorkspace(eventId);
    return Response.json({ operation, messaging }, { status: 201 });
  } catch (error) {
    return messagingApiError(error, "Creating the confirmation resend");
  }
}

export const POST = withRequestContext(postHandler);
