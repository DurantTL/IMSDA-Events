import { localDateKey, windowClosesAt } from "@/modules/cancellation-policy/event-time";
import { isNoTimeChosen } from "@/modules/events/event-times";

/**
 * When an event is over for the attendee event tools (#87): both closing and the keep periods count from here. An
 * event with no chosen end time, and a location whose last day is later than the event's, run to the end of that local
 * day. It is never earlier than the stored end.
 */

/** What `effectiveEventEnd` needs selected from an event. */
export const eventEndSelect = { endsAt: true, timezone: true, locations: { select: { lastDay: true } } } as const;

type EndSource = { endsAt: Date; timezone: string; locations?: readonly { lastDay: string | null }[] };

export function effectiveEventEnd({ endsAt, timezone, locations = [] }: EndSource): Date {
  const eventLastDay = localDateKey(endsAt, timezone);
  let end = isNoTimeChosen(endsAt) ? windowClosesAt(eventLastDay, timezone) : endsAt;
  for (const { lastDay } of locations) {
    if (!lastDay || lastDay <= eventLastDay) continue;
    const closes = windowClosesAt(lastDay, timezone);
    if (closes > end) end = closes;
  }
  return end;
}

/** A database filter that keeps every event still open at `now` (and a few just ended); check the result with `effectiveEventEnd`. */
export function mayStillBeOpen(now: Date) {
  const margin = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
  return { OR: [{ endsAt: { gte: margin } }, { locations: { some: { lastDay: { gte: margin.toISOString().slice(0, 10) } } } }] };
}
