import "server-only";

import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { isModuleEnabled } from "@/modules/event-modules/service";
import {
  DEFAULT_ONLINE_FORMAT,
  formatLastDay,
  formatOpens,
  formatSessionWhen,
  isYouthEvent,
  joinClosesAt,
  joinOpensAt,
  ONLINE_MODULE_KEY,
  onlineEventFormatLabels,
  recordingAvailable,
  sessionPhase,
} from "@/modules/online-sessions/domain";

/**
 * What attendees and the public see about online sessions (#86). Nothing here selects a sealed column or the host link's
 * hint, and no link ever appears: a link is only given to an authorized click (`access.ts`).
 */
export type AttendeeSessionView = {
  id: string;
  title: string;
  description: string | null;
  whenLabel: string;
  join: { state: "OPEN" | "OPENS" | "ENDED" | "NO_LINK"; label: string };
  recording: { label: string } | null;
  /** When this session's card can change (joining opens, the session ends, joining closes), so the page can refresh. */
  changesAt: string[];
};

export type AttendeeOnlineView = {
  formatLabel: string;
  fallbackInstructions: string | null;
  sessions: AttendeeSessionView[];
  /** The server's clock when this was read, so the page's timer does not depend on the device's clock. */
  readAt: string;
};

const attendeeSessionSelect = {
  id: true,
  title: true,
  description: true,
  startsAt: true,
  endsAt: true,
  opensMinutesBefore: true,
  closesMinutesAfter: true,
  joinUrlHint: true,
  recordingUrlHint: true,
  recordingAvailableUntil: true,
} as const;

/** Which event, and whether the staff preview is asking (it also sees an event that is not public yet). */
export type OnlineViewTarget = ({ eventId: string } | { eventSlug: string }) & { staffPreview?: boolean };

/** The event's online card, or null when the module is off or the event is not public. */
export async function loadAttendeeOnlineView(target: OnlineViewTarget, now = new Date()): Promise<AttendeeOnlineView | null> {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: "eventId" in target ? { id: target.eventId } : { slug: target.eventSlug },
    select: { id: true, isPublished: true, archivedAt: true, timezone: true, audience: true, checksAdultBackgrounds: true },
  });
  if (!event || (!target.staffPreview && (!event.isPublished || event.archivedAt))) return null;
  const eventId = event.id;
  if (!(await isModuleEnabled(eventId, ONLINE_MODULE_KEY))) return null;
  const [settings, rows] = await Promise.all([
    prisma.onlineEventSettings.findUnique({ where: { eventId }, select: { format: true, fallbackInstructions: true } }),
    prisma.onlineSession.findMany({ where: { eventId }, orderBy: [{ startsAt: "asc" }, { id: "asc" }], select: attendeeSessionSelect }),
  ]);
  const youth = isYouthEvent(event);
  return {
    formatLabel: onlineEventFormatLabels[settings?.format ?? DEFAULT_ONLINE_FORMAT],
    fallbackInstructions: settings?.fallbackInstructions ?? null,
    readAt: now.toISOString(),
    sessions: rows.map((row) => {
      const phase = sessionPhase(row, now);
      const hasJoin = row.joinUrlHint !== null;
      const join: AttendeeSessionView["join"] = phase === "ENDED"
        ? { state: "ENDED", label: "Ended" }
        : !hasJoin
          ? { state: "NO_LINK", label: "Link not added yet" }
          : phase === "OPEN"
            ? { state: "OPEN", label: "Join" }
            : { state: "OPENS", label: formatOpens(joinOpensAt(row), now, event.timezone) };
      const recording = !youth && row.recordingUrlHint !== null && row.recordingAvailableUntil && recordingAvailable(row, now, event.timezone)
        ? { label: `Watch recording until ${formatLastDay(row.recordingAvailableUntil)}` }
        : null;
      const changesAt = [joinOpensAt(row), row.endsAt, joinClosesAt(row)].map((instant) => instant.toISOString());
      return { id: row.id, title: row.title, description: row.description, whenLabel: formatSessionWhen(row, event.timezone), join, recording, changesAt };
    }),
  };
}

/** Same, but a fault here must never take down the registration page it sits on. */
export async function loadAttendeeOnlineViewSafely(target: OnlineViewTarget, now = new Date()) {
  try {
    return await loadAttendeeOnlineView(target, now);
  } catch (error) {
    logError("Online sessions could not be loaded for an attendee page.", error);
    return null;
  }
}

export type PublicOnlineSchedule = {
  formatLabel: string;
  sessions: Array<{ id: string; title: string; whenLabel: string }>;
};

/** The public event page: format, titles and times only. No link, provider, fallback or recording. */
export async function loadPublicOnlineSchedule(eventSlug: string): Promise<PublicOnlineSchedule | null> {
  try {
    const prisma = getPrisma();
    const event = await prisma.event.findFirst({
      where: { slug: eventSlug, isPublished: true, archivedAt: null },
      select: { id: true, timezone: true },
    });
    if (!event || !(await isModuleEnabled(event.id, ONLINE_MODULE_KEY))) return null;
    const [settings, rows] = await Promise.all([
      prisma.onlineEventSettings.findUnique({ where: { eventId: event.id }, select: { format: true } }),
      prisma.onlineSession.findMany({
        where: { eventId: event.id },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: { id: true, title: true, startsAt: true, endsAt: true },
      }),
    ]);
    return {
      formatLabel: onlineEventFormatLabels[settings?.format ?? DEFAULT_ONLINE_FORMAT],
      sessions: rows.map((row) => ({ id: row.id, title: row.title, whenLabel: formatSessionWhen(row, event.timezone) })),
    };
  } catch (error) {
    logError("Online sessions could not be loaded for the public event page.", error);
    return null;
  }
}
