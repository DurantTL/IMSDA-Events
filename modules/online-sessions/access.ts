import "server-only";

import { getPrisma } from "@/lib/prisma";
import { authorizeAttendeeRegistration } from "@/modules/attendee-accounts/registrations-repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { activeRegistrationStatuses } from "@/modules/events/lifecycle";
import {
  formatLastDay,
  formatOpens,
  isYouthEvent,
  joinOpensAt,
  ONLINE_MODULE_KEY,
  recordingAvailable,
  sessionPhase,
  type AttendeeLinkKind,
} from "@/modules/online-sessions/domain";
import { readLink } from "@/modules/online-sessions/links";
import { authorizeRegistrationAccessToken } from "@/modules/public-access/repository";

/**
 * Who may open a join or recording link (#86, ADR 0023). Every click is checked again, in this order:
 *  1. the module is on and the event is published and not archived;
 *  2. the session belongs to the registration's event;
 *  3. the caller holds the registration (its private link, or a signed-in attendee who owns it);
 *  4. the registration is Submitted or Confirmed (no payment check, like attendee passes);
 *  5. the time is inside the join window, or the recording's availability;
 *  6. that kind of link is saved.
 * Failing 1 to 4 or 6 gives the same "unavailable" answer. Only a caller who passes those learns the time (5).
 * The host link is never read here.
 */
export type LinkAccess =
  | { kind: "ok"; url: string }
  | { kind: "not-open"; message: string }
  | { kind: "unavailable" };

const unavailable = { kind: "unavailable" } as const;
const activeStatuses = new Set<string>(activeRegistrationStatuses);

type Holder = { eventId: string; registrationStatus: string };

async function openForHolder(holder: Holder, sessionId: string, kind: AttendeeLinkKind, now: Date): Promise<LinkAccess> {
  const prisma = getPrisma();
  if (!activeStatuses.has(holder.registrationStatus)) return unavailable;
  if (!(await isModuleEnabled(holder.eventId, ONLINE_MODULE_KEY))) return unavailable;
  const event = await prisma.event.findUnique({
    where: { id: holder.eventId },
    select: { isPublished: true, archivedAt: true, timezone: true, audience: true, checksAdultBackgrounds: true },
  });
  if (!event || !event.isPublished || event.archivedAt) return unavailable;
  const session = await prisma.onlineSession.findFirst({
    where: { id: sessionId, eventId: holder.eventId },
    select: {
      startsAt: true,
      endsAt: true,
      opensMinutesBefore: true,
      closesMinutesAfter: true,
      joinUrlHint: true,
      recordingUrlHint: true,
      recordingAvailableUntil: true,
    },
  });
  if (!session) return unavailable;
  if (kind === "recording" && isYouthEvent(event)) return unavailable;
  const saved = kind === "join" ? session.joinUrlHint : session.recordingUrlHint;
  if (saved === null) return unavailable;

  if (kind === "join") {
    const phase = sessionPhase(session, now);
    if (phase === "UPCOMING") return { kind: "not-open", message: `The session ${formatOpens(joinOpensAt(session), now, event.timezone).replace(/^O/, "o")}.` };
    if (phase === "ENDED") return { kind: "not-open", message: "The session has ended." };
  } else if (!recordingAvailable(session, now, event.timezone)) {
    if (!session.recordingAvailableUntil) return unavailable;
    return {
      kind: "not-open",
      message: now < session.endsAt
        ? "The recording is offered after the session ends."
        : `The recording was available until ${formatLastDay(session.recordingAvailableUntil)}.`,
    };
  }

  const found = await readLink(prisma, holder.eventId, sessionId, kind);
  return found?.url ? { kind: "ok", url: found.url } : unavailable;
}

/** Through the registration's private manage link. */
export async function openLinkByManageToken(token: string, sessionId: string, kind: AttendeeLinkKind, now = new Date()): Promise<LinkAccess> {
  const access = await authorizeRegistrationAccessToken(token, { now });
  if (!access) return unavailable;
  return openForHolder({ eventId: access.eventId, registrationStatus: access.registrationStatus }, sessionId, kind, now);
}

/** Through a signed-in attendee account. The route has already refused staff acting as an attendee and a pending second step. */
export async function openLinkForAttendee(verifiedEmail: string, registrationId: string, sessionId: string, kind: AttendeeLinkKind, now = new Date()): Promise<LinkAccess> {
  const owned = await authorizeAttendeeRegistration(verifiedEmail, registrationId);
  if (!owned) return unavailable;
  const registration = await getPrisma().registration.findUnique({
    where: { id: owned.registrationId },
    select: { status: true },
  });
  if (!registration) return unavailable;
  return openForHolder({ eventId: owned.eventId, registrationStatus: registration.status }, sessionId, kind, now);
}
