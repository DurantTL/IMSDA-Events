import { z } from "zod";
import { requirePermission } from "@/modules/access/authorization";
import { attendeeGroupsApiError, requireAttendeeGroupsAccess } from "@/modules/attendee-groups/api";
import { AttendeeGroupError, loadGroupRegistrationIds } from "@/modules/attendee-groups/repository";
import { getCurrentSession } from "@/modules/access/current-session";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { messagingApiError } from "@/modules/communications/api-errors";
import {
  enqueueSelectedAudienceBatch,
  getSelectedAudiencePreview,
} from "@/modules/communications/messaging-repository";
import {
  selectedAudienceBatchInputSchema,
  selectedAudienceTemplateKeys,
} from "@/modules/communications/selected-audience";
import { boundRegistrationSelection, SELECTED_AUDIENCE_MAX_REGISTRATIONS } from "@/modules/communications/selected-audience-limit";
import { isReservedBatchId } from "@/modules/bulk-actions/message-approvals";
import { findActiveMembership } from "@/modules/events/repository";
import { withRequestContext } from "@/lib/request-context";

const previewRequestSchema = z.strictObject({
  templateKey: z.enum(selectedAudienceTemplateKeys),
  registrationIds: z.array(z.string().trim().min(1).max(64)).min(1).max(SELECTED_AUDIENCE_MAX_REGISTRATIONS),
});

async function authorize(eventId: string) {
  return requirePermission(
    await getCurrentSession(),
    eventId,
    "MANAGE_COMMUNICATIONS",
    findActiveMembership,
  );
}

/**
 * Preview is a POST because the audience is the request body: a chosen set of
 * up to 250 identifiers does not belong in a query string, where it would be
 * truncated by proxies and written into every access log.
 */
async function postHandler(
  request: Request,
  context: { params: Promise<{ eventId: string }> },
) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { eventId } = await context.params;
    const access = await authorize(eventId);
    let body = await request.json();
    // "Email this group" (#89) names a group, not registrations: who is in it is read here, at preview and again at
    // send, so the reviewed fingerprint catches anyone moved in or out in between.
    let groupSelection: { matchedCount: number; registrationIds: string[] } | undefined;
    if (body?.attendeeGroupId !== undefined) {
      await requireAttendeeGroupsAccess(eventId);
      const { attendeeGroupId, groupMatchedCount, ...rest } = body;
      const selection = boundRegistrationSelection(await loadGroupRegistrationIds(eventId, z.string().min(1).max(64).parse(attendeeGroupId)));
      if (selection.matchedCount === 0) {
        return Response.json({ error: "EMPTY_AUDIENCE", message: "Nobody is in this group now." }, { status: 409 });
      }
      groupSelection = { matchedCount: selection.matchedCount, registrationIds: selection.registrationIds };
      body = { ...rest, registrationIds: selection.registrationIds };
      // Over the batch limit, people added past it would not change who is reviewed, so the count is compared too.
      if (rest.mode !== "preview" && groupMatchedCount !== selection.matchedCount) {
        const templateKey = z.enum(selectedAudienceTemplateKeys).parse(rest.templateKey);
        return Response.json({
          error: "PREVIEW_CHANGED",
          message: "This group changed since you reviewed it. Check the updated list before sending.",
          selectedAudiencePreview: await getSelectedAudiencePreview(eventId, templateKey, selection.registrationIds),
          groupSelection,
        }, { status: 409 });
      }
    }
    if (body?.mode === "preview") {
      const input = previewRequestSchema.parse({
        templateKey: body.templateKey,
        registrationIds: body.registrationIds,
      });
      return Response.json({
        selectedAudiencePreview: await getSelectedAudiencePreview(
          eventId,
          input.templateKey,
          input.registrationIds,
        ),
        ...(groupSelection ? { groupSelection } : {}),
      });
    }
    const input = selectedAudienceBatchInputSchema.parse(body);
    // Batch ids of queued bulk messages are reserved for their approval.
    if (await isReservedBatchId(eventId, input.batchId)) {
      return Response.json({ error: "BATCH_ID_IN_USE", message: "That batch ID is already in use. Refresh and try again." }, { status: 409 });
    }
    const operation = await enqueueSelectedAudienceBatch(
      eventId,
      input,
      access.user.id,
    );
    return Response.json({ operation }, { status: 201 });
  } catch (error) {
    if (error instanceof AttendeeGroupError) return attendeeGroupsApiError(error);
    return messagingApiError(error, "Sending the message to the selected registrations");
  }
}

export const POST = withRequestContext(postHandler);
