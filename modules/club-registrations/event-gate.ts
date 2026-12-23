import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { eventOffersClubKind } from "@/modules/organizations/club-kind";

/**
 * The gate every club event passes (#481): published, not archived, CLUB audience and church billing. One definition, so
 * the club portal's event list, `requireClubEvent` and the visiting club invites (#835) cannot drift apart.
 */
export const CLUB_EVENT_GATE = {
  isPublished: true,
  archivedAt: null,
  audience: "CLUB",
  billingMode: "DEFERRED_ORGANIZATION_INVOICE",
} as const satisfies Prisma.EventWhereInput;

/**
 * Whether a club may use this event (#835, #1517). A visiting guest club (`guestEventId` set) may use only its own event,
 * whichever kinds that event is for: it was opened for them. A conference club may use any event offered to its kind
 * (Pathfinder or Adventurer), and keeps any event it already registered for, so it can view and amend. One gate, so every
 * club-event path asks the same question. Starting a new registration is stricter: `clubMayStartRegistration`.
 */
export async function clubMayUseEvent(organizationId: string, eventId: string): Promise<boolean> {
  const club = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { guestEventId: true, clubKind: true } });
  if (!club) return true;
  if (club.guestEventId) return club.guestEventId === eventId;
  const event = await getPrisma().event.findFirst({
    where: { id: eventId },
    select: { clubKinds: true, clubRegistrations: { where: { organizationId }, select: { id: true }, take: 1 } },
  });
  // A missing event is answered by the caller's own event gate.
  return eventOffersClubKind(event?.clubKinds, club.clubKind) || (event?.clubRegistrations?.length ?? 0) > 0;
}

/**
 * Whether a club may start, save or submit a NEW registration for this event (#1517), including another team. An existing
 * registration does not count here.
 */
export async function clubMayStartRegistration(
  organizationId: string,
  eventId: string,
  client: Pick<Prisma.TransactionClient, "organization" | "event"> = getPrisma(),
): Promise<boolean> {
  const club = await client.organization.findUnique({ where: { id: organizationId }, select: { guestEventId: true, clubKind: true } });
  if (!club) return true;
  if (club.guestEventId) return club.guestEventId === eventId;
  const event = await client.event.findFirst({ where: { id: eventId }, select: { clubKinds: true } });
  return eventOffersClubKind(event?.clubKinds, club.clubKind);
}

/** What a club is told when an event is for the other kind of club (#1517). */
export const CLUB_KIND_NOT_OFFERED_MESSAGE = "This event isn't open to your kind of club, so a new registration can't be started. Contact the conference office if you think it should be.";

/**
 * For a club-event route: a not-found response when a guest club asks about another event, else null. Called after the
 * route's own access check, so it never tells a stranger anything.
 */
export async function rejectGuestClubOtherEvent(organizationId: string, eventId: string): Promise<Response | null> {
  if (await clubMayUseEvent(organizationId, eventId)) return null;
  return Response.json({ error: "EVENT_NOT_FOUND", message: "That club event could not be found." }, { status: 404, headers: { "Cache-Control": "private, no-store, max-age=0" } });
}
