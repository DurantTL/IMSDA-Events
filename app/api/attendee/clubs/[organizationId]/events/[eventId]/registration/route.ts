import { rejectGuestClubOtherEvent } from "@/modules/club-registrations/event-gate";
import { permissionNoticesForRegistration } from "@/modules/club-teams/permission-repository";
import { z } from "zod";
import { rejectCrossOriginRequest } from "@/modules/access/request-security";
import { actorAttribution, requireRosterAccess } from "@/modules/club-rosters/access";
import { clubRegistrationApiError } from "@/modules/club-registrations/api-errors";
import { clubRegistrationEditInputSchema } from "@/modules/club-registrations/domain";
import { amendClubRegistration, submitClubRegistration } from "@/modules/club-registrations/repository";
import { processQueuedMessageIdsAfterCommit } from "@/modules/communications/messaging-repository";
import { checkRegistrationHonorPicks, ClassSelectionError, saveRegistrationHonorPicks } from "@/modules/honors/enrollment-repository";
import { honorConfirmationsSchema, honorSelectionsSchema } from "@/modules/honors/registration-picks";
import { publicRegistrationInputSchema } from "@/modules/forms/public-domain";
import { trustedClientIpAddress } from "@/modules/rate-limit/domain";
import { logError } from "@/lib/logger";
import { withRequestContext } from "@/lib/request-context";

const maximumBodyBytes = 512 * 1024;

const waitlistedHonorsMessage = "This club is waitlisted, so honors weren't saved. Pick classes after you're confirmed.";


/** Submits the club's registration. Same idempotency key, same result. */
async function postHandler(request: Request, context: { params: Promise<{ organizationId: string; eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, eventId } = await context.params;
    const access = await requireRosterAccess(organizationId, new Date(), "registerForEvents");
    const guestBlock = await rejectGuestClubOtherEvent(organizationId, eventId);
    if (guestBlock) return guestBlock;
    const body = await request.text();
    if (Buffer.byteLength(body) > maximumBodyBytes) {
      return Response.json({ error: "REQUEST_TOO_LARGE", message: "This registration is too large." }, { status: 413 });
    }
    // The picked location travels beside the form answers, never inside them (#413).
    // So do the team's name and the draft it replaces (#809), on an event that lets a club register several teams.
    const { locationId, honorSelections, honorConfirmations, teamName, draftKey, ...answers } = z.object({
      locationId: z.string().trim().min(1).max(100).nullish(),
      honorSelections: honorSelectionsSchema.optional(),
      honorConfirmations: honorConfirmationsSchema.optional(),
      teamName: z.string().max(200).nullish(),
      draftKey: z.string().max(64).optional(),
    }).loose().parse(JSON.parse(body));
    const input = publicRegistrationInputSchema.parse(answers);
    let outcome = { replayed: false, waitlisted: false };
    let registeredId: string | null = null;
    const confirmation = await submitClubRegistration(
      organizationId,
      eventId,
      actorAttribution(access.actor),
      input,
      new Date(),
      { locationId: locationId ?? null, teamName: teamName ?? null, ...(draftKey ? { draftKey } : {}), requestContext: { userAgent: request.headers.get("user-agent"), ipAddress: trustedClientIpAddress(request) }, report: (reported) => { outcome = reported; }, registered: (id) => { registeredId = id; } },
    );
    // The registration is saved either way. The picks go through the same
    // enrollment rules as the class picker; every pick that fits is saved and
    // the director is told which were not, to pick again on the registered page.
    let honors: { saved: number; error?: string } | { error: string } | null = null;
    // A waitlisted club has no seats to take yet.
    if (honorSelections && Object.values(honorSelections).some((ids) => ids.length > 0)) {
      if (outcome.waitlisted) {
        honors = { error: waitlistedHonorsMessage };
      } else {
        try {
          // A replay of an earlier submission never re-applies picks; it reports what is saved now.
          honors = outcome.replayed
            ? await checkRegistrationHonorPicks(organizationId, eventId, honorSelections)
            : await saveRegistrationHonorPicks(organizationId, eventId, actorAttribution(access.actor), honorSelections, new Date(), honorConfirmations ?? {});
        } catch (error) {
          if (!(error instanceof ClassSelectionError)) logError("Saving honors picked during club registration failed", error);
          honors = {
            error: error instanceof ClassSelectionError && error.code !== "NOT_REGISTERED"
              ? `Your registration is saved, but your classes were not. ${error.message}`
              : "Your registration is saved, but your honors were not. Choose them below once the registration is confirmed.",
          };
        }
      }
    }
    // Anyone 18 or older on the team who needs the Area Coordinator's permission, told to the director with the confirmation (#809).
    const permissionNotices = registeredId ? await permissionNoticesForRegistration(registeredId) : [];
    return Response.json({ confirmation, honors, permissionNotices }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return clubRegistrationApiError(error, "Submitting the club registration");
  }
}

/**
 * Reopens a submitted club registration to add or remove people, or change
 * their answers (H3b, #366), through the staff amendment engine with a
 * director actor. Server-side authorization only: the director must be a
 * current, non-revoked director (or deputy/registrar) of this club, checked
 * fresh on every request by `requireRosterAccess`.
 */
async function patchHandler(request: Request, context: { params: Promise<{ organizationId: string; eventId: string }> }) {
  const originError = rejectCrossOriginRequest(request);
  if (originError) return originError;
  try {
    const { organizationId, eventId } = await context.params;
    const access = await requireRosterAccess(organizationId, new Date(), "registerForEvents");
    const guestBlock = await rejectGuestClubOtherEvent(organizationId, eventId);
    if (guestBlock) return guestBlock;
    const body = await request.text();
    if (Buffer.byteLength(body) > maximumBodyBytes) {
      return Response.json({ error: "REQUEST_TOO_LARGE", message: "This registration is too large." }, { status: 413 });
    }
    const input = clubRegistrationEditInputSchema.parse(JSON.parse(body));
    // Only the club's own summary: never the staff view of the registration.
    const { pendingMessageIds, result } = await amendClubRegistration(organizationId, eventId, actorAttribution(access.actor), input, undefined, {
      viaClubsAdministrator: access.actor.kind === "STAFF_ACTING" && access.actor.viaClubsAdministrator === true,
      ...(access.actor.kind === "STAFF_ACTING" && access.actor.viaUnionAdministrator ? { viaUnionAdministrator: true } : {}),
    });
    try {
      await processQueuedMessageIdsAfterCommit(pendingMessageIds);
    } catch (error) {
      logError("Club registration edit notice processing failed after commit", error);
    }
    return Response.json(result, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return clubRegistrationApiError(error, "Updating the club registration");
  }
}

export const POST = withRequestContext(postHandler);
export const PATCH = withRequestContext(patchHandler);
