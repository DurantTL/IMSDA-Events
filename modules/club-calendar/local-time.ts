/** A conference-local date and time as an exact moment (#1999), pure. Shared by the families' feed and family reminders. */

import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";

const zoneParts = new Intl.DateTimeFormat("en-US", {
  timeZone: CONFERENCE_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

/** Milliseconds the conference zone is ahead of UTC at an instant (negative in Chicago). */
function zoneOffsetMs(instant: number) {
  const parts = Object.fromEntries(zoneParts.formatToParts(new Date(instant)).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour! % 24, parts.minute!, parts.second!) - instant;
}

/** The exact moment for a conference-local date (YYYY-MM-DD) and time (HH:MM). */
export function conferenceLocalToUtc(date: string, time: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const wall = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  // Two passes settle the offset across a daylight saving change.
  let instant = wall - zoneOffsetMs(wall);
  instant = wall - zoneOffsetMs(instant);
  return new Date(instant);
}
