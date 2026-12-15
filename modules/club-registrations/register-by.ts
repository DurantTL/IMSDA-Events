import { formatCalendarDate } from "@/modules/club-registrations/domain";

/**
 * Register-by display for a club event before the club has picked a location.
 * Display only: it never decides who can register or when registration closes.
 * Each location shows its own date, falling back to the event's date when it has none.
 */
export type LocationRegisterBy = { name: string; closesOn: string };

type RegisterByEvent = {
  registrationClosesOn: string | null;
  /** Open or upcoming locations a club can still pick, each with the date quoted for it; empty once a location is chosen or for an event without locations. */
  locationRegisterBy?: readonly LocationRegisterBy[];
};

/** Every location closes the same day (or there is one location or none), so one date says it. */
export function sharedRegisterByDate(event: RegisterByEvent): string | null {
  const locations = event.locationRegisterBy ?? [];
  if (locations.length === 0) return event.registrationClosesOn;
  const dates = new Set(locations.map((location) => location.closesOn));
  return dates.size === 1 ? [...dates][0]! : null;
}

/** Lines such as "Camp A: register by March 1, 2026"; empty when one date (or none) covers the whole event. */
export function locationRegisterByLines(event: RegisterByEvent): string[] {
  if (sharedRegisterByDate(event) !== null || (event.locationRegisterBy ?? []).length === 0) return [];
  return (event.locationRegisterBy ?? []).map((location) => `${location.name}: register by ${formatCalendarDate(location.closesOn)}`);
}

/** One short phrase for compact places (club home deadline line); null when there is no date to show. */
export function registerByPhrase(event: RegisterByEvent): string | null {
  const shared = sharedRegisterByDate(event);
  if (shared) return `Register by ${formatCalendarDate(shared)}`;
  const lines = locationRegisterByLines(event);
  return lines.length > 0 ? lines.join(" · ") : null;
}
