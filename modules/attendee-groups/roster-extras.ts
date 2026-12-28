import "server-only";

import { getPrisma } from "@/lib/prisma";
import type { RosterExtra, RosterExtras } from "@/modules/attendee-groups/domain";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { EVENT_SESSIONS_MODULE_KEY, whenText } from "@/modules/event-sessions/domain";
import { shortNight } from "@/modules/lodging/lodging-views-model";

/**
 * What a group list shows beside each person from other modules (#89): their room and their session sign-ups. Read only:
 * groups never write to lodging or sessions. The caller says whether this viewer may see rooms there; sessions use the
 * same permission as the groups pages, and show only while that module is on. There is no transportation module yet.
 */
export async function loadRosterExtras(eventId: string, attendeeIds: string[], access: { room: boolean }): Promise<RosterExtras> {
  const prisma = getPrisma();
  const [hasLodging, sessionsOn] = await Promise.all([
    access.room ? prisma.eventLodging.count({ where: { eventId } }).then((count) => count > 0) : false,
    isModuleEnabled(eventId, EVENT_SESSIONS_MODULE_KEY),
  ]);
  const byAttendee: Record<string, RosterExtra> = {};
  const add = (attendeeId: string, key: keyof RosterExtra, text: string) => {
    const entry = (byAttendee[attendeeId] ??= {});
    entry[key] = entry[key] ? `${entry[key]}; ${text}` : text;
  };
  if (hasLodging && attendeeIds.length > 0) {
    const rows = await prisma.eventLodgingAssignment.findMany({
      where: { eventId, cancelledAt: null, attendeeId: { in: attendeeIds } },
      orderBy: [{ firstNight: "asc" }, { id: "asc" }],
      select: {
        attendeeId: true, firstNight: true, lastNight: true,
        eventUnit: { select: { unit: { select: { name: true, building: { select: { name: true } } } } } },
        bucket: { select: { label: true } },
      },
    });
    for (const row of rows) {
      const place = row.eventUnit ? `${row.eventUnit.unit.building.name}, ${row.eventUnit.unit.name}` : row.bucket?.label ?? "";
      const [first, last] = [row.firstNight, row.lastNight].map((date) => shortNight(date.toISOString().slice(0, 10)));
      add(row.attendeeId!, "room", `${place} (${first === last ? first : `${first} to ${last}`})`);
    }
  }
  if (sessionsOn && attendeeIds.length > 0) {
    const rows = await prisma.eventSessionSignup.findMany({
      where: { eventId, attendeeId: { in: attendeeIds }, occurrence: { cancelledAt: null, session: { cancelledAt: null } } },
      orderBy: [{ occurrence: { startsAtLocal: "asc" } }, { id: "asc" }],
      select: { attendeeId: true, occurrence: { select: { startsAtLocal: true, endsAtLocal: true, session: { select: { title: true } }, event: { select: { timezone: true } } } } },
    });
    for (const { attendeeId, occurrence } of rows) {
      add(attendeeId, "sessions", `${occurrence.session.title}, ${whenText({ startsAt: occurrence.startsAtLocal, endsAt: occurrence.endsAtLocal }, occurrence.event.timezone)}`);
    }
  }
  return { shows: { room: hasLodging, sessions: sessionsOn }, byAttendee };
}
