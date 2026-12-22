/**
 * What an outside partner's API key may be allowed to do (#124, #237). This is the one list: the admin screen, the
 * input checks and the authentication function all read it. Client-safe (no imports).
 *
 * Only non-health data is offered. Never add anything covering health, medical, accommodation, screening, incident,
 * payment instruments, raw form answers or private notes.
 */
export const apiCapabilityDefinitions = [
  { key: "events:read", label: "Read events", description: "Event details and schedule. Includes the name, dates and location of an event that is not published yet." },
  { key: "registrations:read", label: "Read registrations", description: "Shares the names of everyone signed up, including children, with their attendee type and sign-up status." },
  { key: "checkins:read", label: "Read check-ins", description: "Who has been checked in." },
  { key: "checkins:write", label: "Record check-ins", description: "Send check-ins in from another system." },
] as const;

export type ApiCapability = (typeof apiCapabilityDefinitions)[number]["key"];

export const apiCapabilities = apiCapabilityDefinitions.map((definition) => definition.key) as [ApiCapability, ...ApiCapability[]];

export function isApiCapability(value: string): value is ApiCapability {
  return (apiCapabilities as readonly string[]).includes(value);
}

/** Every key expires, and no key lasts longer than this. */
export const API_KEY_MAX_LIFETIME_DAYS = 365;
/** How long the old key may keep working after a rotation, so a partner can switch without an outage. */
export const API_KEY_DEFAULT_OVERLAP_HOURS = 24;
export const API_KEY_MAX_OVERLAP_HOURS = 7 * 24;
export const API_KEY_MAX_EVENTS = 100;
export const API_KEY_PARTNER_NAME_MAX = 120;
