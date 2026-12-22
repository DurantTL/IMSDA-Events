/**
 * A club's calendar as an iCalendar feed (#1999), pure. Each club item is one event: the title, the date, the times and
 * the place, with the kind as its category. The item's notes, and anything about a person, are never written. Times are
 * conference-local text in the database, so they are turned into exact moments here and written in UTC; an item with no
 * start time is an all-day event.
 */

import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { conferenceLocalToUtc } from "@/modules/club-calendar/local-time";
import { addDays, escapeIcsText, foldIcsLine, icsStamp, type CalendarBranding } from "@/modules/calendar/domain";
import { clubCalendarKindLabels, type ClubCalendarKind } from "@/modules/club-calendar/domain";

export type ClubFeedItem = {
  id: string;
  kind: ClubCalendarKind;
  title: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
};

export { conferenceLocalToUtc };

/** The feed address path for a token. */
export const clubCalendarFeedPath = (token: string) => `/club-calendar/${encodeURIComponent(token)}/feed.ics`;

/** An event with no end time runs one hour. */
const DEFAULT_DURATION_MS = 60 * 60 * 1000;

export function buildClubCalendarIcs(items: readonly ClubFeedItem[], options: { clubName: string; now: Date; branding: CalendarBranding }) {
  const product = options.branding.productName.replace(/[/\\\r\n]/g, " ").replace(/\s+/g, " ").trim();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${escapeIcsText(product || "Events")}//Club calendar feed//EN`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(`${options.clubName.trim() || "Club"} calendar`)}`,
    `X-WR-TIMEZONE:${CONFERENCE_TIME_ZONE}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  const sorted = [...items].sort((a, b) => `${a.date}T${a.startTime ?? ""}`.localeCompare(`${b.date}T${b.startTime ?? ""}`) || a.id.localeCompare(b.id));
  for (const item of sorted) {
    lines.push("BEGIN:VEVENT", `UID:${item.id}@club-calendar`, `DTSTAMP:${icsStamp(options.now)}`);
    if (item.startTime) {
      const start = conferenceLocalToUtc(item.date, item.startTime);
      const end = item.endTime ? conferenceLocalToUtc(item.date, item.endTime) : new Date(start.getTime() + DEFAULT_DURATION_MS);
      lines.push(`DTSTART:${icsStamp(start)}`, `DTEND:${icsStamp(end)}`);
    } else {
      lines.push(`DTSTART;VALUE=DATE:${item.date.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${addDays(item.date, 1).replace(/-/g, "")}`);
    }
    lines.push(`SUMMARY:${escapeIcsText(item.title)}`, "STATUS:CONFIRMED", `CATEGORIES:${escapeIcsText(clubCalendarKindLabels[item.kind])}`);
    if (item.location) lines.push(`LOCATION:${escapeIcsText(item.location)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

