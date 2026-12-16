import { formatCalendarDate } from "@/modules/club-registrations/domain";

/**
 * Register-by display for a club event before the club has picked a location.
 * Display only: it never decides who can register or when registration closes.
 * Each location shows its own date, falling back to the event's date when it has none;
 * a location with no date at all has a null date and says so.
 */
export type LocationRegisterBy = { name: string; closesOn: string | null };

type RegisterByEvent = {
  registrationClosesOn: string | null;
  /** Open or upcoming locations a club can still pick, each with the date quoted for it; empty once a location is chosen or for an event without locations. */
  locationRegisterBy?: readonly LocationRegisterBy[];
};

/** Every location closes the same day (or there is one location or none), so one date says it. Null when dates differ or any location has none. */
export function sharedRegisterByDate(event: RegisterByEvent): string | null {
  const locations = event.locationRegisterBy ?? [];
  const [first] = locations;
  if (!first) return event.registrationClosesOn;
  if (first.closesOn === null) return null;
  return locations.every((location) => location.closesOn === first.closesOn) ? first.closesOn : null;
}

/** Lines such as "Camp A: register by March 1, 2026" ("Camp B: no deadline set" without a date); empty when one date (or none) covers the whole event. */
export function locationRegisterByLines(event: RegisterByEvent): string[] {
  const locations = event.locationRegisterBy ?? [];
  if (locations.length === 0 || sharedRegisterByDate(event) !== null) return [];
  return locations.map((location) => location.closesOn ? `${location.name}: register by ${formatCalendarDate(location.closesOn)}` : `${location.name}: no deadline set`);
}

/** One short phrase for compact places (club home deadline line); null when there is no date to show. */
export function registerByPhrase(event: RegisterByEvent): string | null {
  const shared = sharedRegisterByDate(event);
  if (shared) return `Register by ${formatCalendarDate(shared)}`;
  const lines = locationRegisterByLines(event);
  return lines.length > 0 ? lines.join(" · ") : null;
}

/** Club overview status tail for an unregistered event: " · closes March 1, 2027" when one date covers every location, otherwise empty (the per-location lines say it). */
export function closesSuffix(event: RegisterByEvent): string {
  const shared = sharedRegisterByDate(event);
  return shared ? ` · closes ${formatCalendarDate(shared)}` : "";
}
