import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { getCurrentSession } from "@/modules/access/current-session";
import { findActiveMembership } from "@/modules/events/repository";
import {
  EVENT_ARCHIVED_CODE,
  EVENT_ARCHIVED_READ_ONLY_MESSAGE,
  EVENT_ARCHIVED_SELF_SERVICE_MESSAGE,
  isArchivedReadOnly,
  type ArchivedWriteTarget,
} from "@/modules/events/archived-read-only";

/**
 * Refuses a write to an archived event (#159) before its route handler runs.
 *
 * Order: the caller is recognised first, then the event is read. Someone who may not act on the record gets what the route
 * gives them today (sign-in, access or not-found errors), never the archived answer. The check is made just before the
 * change, so a save already in progress when the event is archived can still finish.
 *
 * If a read fails the request is refused with 503 rather than let through. An unknown record passes, so the handler
 * answers 404 itself. (No `server-only` import, like `area-pause.ts`: `withRequestContext` loads this on demand and route
 * tests run it.)
 */
export async function refuseArchivedWriteFor(target: ArchivedWriteTarget): Promise<Response | null> {
  let eventId: string | null;
  try {
    eventId = await eventIdForCaller(target);
  } catch (error) {
    logError("Archived-event caller check failed", error);
    return unavailable();
  }
  if (!eventId) return null;
  const staff = target.kind === "event" || target.kind === "registrationMove";
  return refuseIfEventArchived(eventId, staff ? EVENT_ARCHIVED_READ_ONLY_MESSAGE : EVENT_ARCHIVED_SELF_SERVICE_MESSAGE);
}

/** The event this caller would write to, by the same helpers the routes use, or null when they may not. */
async function eventIdForCaller(target: ArchivedWriteTarget): Promise<string | null> {
  switch (target.kind) {
    case "event": {
      const { user } = await getCurrentSession();
      if (!user) return null;
      if (user.globalRole === "SYSTEM_ADMIN") return target.eventId;
      const membership = await findActiveMembership(user.id, target.eventId);
      return membership && membership.status === "ACTIVE" ? target.eventId : null;
    }
    case "manageLink": {
      const { peekRegistrationAccessEventId } = await import("@/modules/public-access/repository");
      return peekRegistrationAccessEventId(target.token);
    }
    case "attendeeRegistration": {
      const account = await signedInAttendee();
      if (!account) return null;
      const { authorizeAttendeeRegistration } = await import("@/modules/attendee-accounts/registrations-repository");
      return (await authorizeAttendeeRegistration(account.verifiedEmail, target.registrationId))?.eventId ?? null;
    }
    case "clubEvent": {
      const { getRosterAccessState } = await import("@/modules/club-rosters/access");
      const access = await getRosterAccessState(target.organizationId);
      if (access.state !== "OPEN" || !access.capabilities.registerForEvents) return null;
      const { CLUB_EVENT_GATE, clubMayUseEvent } = await import("@/modules/club-registrations/event-gate");
      if (!(await clubMayUseEvent(target.organizationId, target.eventId))) return null;
      // Only an event this club could register for, or already has: the archive filter is the one part of the gate left out.
      const { isPublished, audience, billingMode } = CLUB_EVENT_GATE;
      const event = await getPrisma().event.findFirst({
        where: {
          id: target.eventId,
          OR: [{ isPublished, audience, billingMode }, { clubRegistrations: { some: { organizationId: target.organizationId } } }],
        },
        select: { id: true },
      });
      return event?.id ?? null;
    }
    case "instructorClass": {
      const account = await signedInAttendee();
      if (!account) return null;
      const assignment = await getPrisma().honorInstructorClass.findFirst({
        where: { offeringId: target.offeringId, instructor: { attendeeAccountId: account.id, acceptedAt: { not: null }, revokedAt: null } },
        select: { offering: { select: { eventId: true } } },
      });
      return assignment?.offering.eventId ?? null;
    }
    case "instructor": {
      const account = await signedInAttendee();
      if (!account) return null;
      const instructor = await getPrisma().honorInstructor.findFirst({
        where: { id: target.instructorId, revokedAt: null, OR: [{ attendeeAccountId: account.id }, { email: account.verifiedEmail.trim().toLowerCase() }] },
        select: { eventId: true },
      });
      return instructor?.eventId ?? null;
    }
    case "registrationMove": {
      const { requireStaffRegistrationMoveAccess } = await import("@/modules/club-transfers/access");
      try {
        await requireStaffRegistrationMoveAccess();
      } catch (error) {
        const { AccessDeniedError } = await import("@/modules/access/authorization");
        if (error instanceof AccessDeniedError) return null;
        throw error;
      }
      const move = await getPrisma().memberTransferRegistrationMove.findUnique({ where: { id: target.moveId }, select: { eventId: true } });
      return move?.eventId ?? null;
    }
  }
}

/** The signed-in attendee's own account (never a staff view of it) once nothing is left of their sign-in. */
async function signedInAttendee() {
  const { getCurrentAttendee } = await import("@/modules/attendee-accounts/current-attendee");
  const { account, via } = await getCurrentAttendee();
  if (!account || via !== "attendee") return null;
  const { attendeeSignInStepPending } = await import("@/modules/attendee-accounts/portal-second-step");
  return (await attendeeSignInStepPending()) ? null : account;
}

/** For a caller that has already passed its own access checks (for example a report handler about to save a layout). */
export async function refuseIfEventArchived(eventId: string, message: string = EVENT_ARCHIVED_READ_ONLY_MESSAGE): Promise<Response | null> {
  try {
    const event = await getPrisma().event.findUnique({ where: { id: eventId }, select: { archivedAt: true, isBillingContainer: true } });
    if (isArchivedReadOnly(event)) {
      return Response.json({ error: EVENT_ARCHIVED_CODE, message }, { status: 409 });
    }
    return null;
  } catch (error) {
    logError("Archived-event check failed", error);
    return unavailable();
  }
}

function unavailable() {
  return Response.json(
    { error: "EVENT_STATE_UNAVAILABLE", message: "The event's state could not be checked, so nothing was changed. Try again." },
    { status: 503 },
  );
}
