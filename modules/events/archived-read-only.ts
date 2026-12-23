/**
 * Archived events are read-only (#159): the pure half. Free of server-only imports so `withRequestContext` can classify a
 * request without loading the database client. The server half is `archived-read-only-guard.ts`.
 * A request whose event is named by its path (directly, or through a private link, a registration or a class) is
 * classified here. Check-in station writes are refused in `stationPostHandler`, where the event comes from the device.
 * The remaining public, coordinator and API routes load their event with `archivedAt: null` themselves.
 */
export const EVENT_ARCHIVED_CODE = "EVENT_ARCHIVED";
export const EVENT_ARCHIVED_READ_ONLY_MESSAGE =
  "This event is archived, so it is read-only. Unarchive it in Event settings to make changes. Reports and exports still work.";
/** For attendees, registrants, club leaders and instructors, who cannot unarchive anything. */
export const EVENT_ARCHIVED_SELF_SERVICE_MESSAGE =
  "This event is archived, so it is view-only and nothing can be changed. Contact the event team if you need help.";
export const EVENT_ARCHIVED_STATION_MESSAGE =
  "This event is archived, so it is read-only and nothing can be saved. Ask an event administrator about it.";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Archive actions: archiving is idempotent, and unarchiving must always work or an archived event could never be changed again. */
const ARCHIVE_ACTIONS = new Set(["archive", "unarchive"]);

/**
 * Event-relative paths of POSTs that carry a body but only read: reporting, previews and lookups stay available on an
 * archived event.
 */
const READ_ONLY_POSTS: readonly RegExp[] = [
  /^cancellation-policy\/preview$/, // computes a proposed cancellation outcome, writes nothing
  /^content\/html-preview$/, // runs the sanitizer over typed text, writes nothing
  /^club-reports\/columns$/, // builds a club report (preview, print, CSV); saving a layout is refused in the handler
  /^form-uploads\/[^/]+\/access$/, // issues a short-lived link to open an uploaded file (and audits it), changes nothing
  /^attendee-passes\/resolve$/, // looks a pass or confirmation code up, writes nothing
  /^online-sessions\/[^/]+\/link$/, // shows a saved session link (and audits that it did), changes nothing
  /^forms\/[^/]+\/field-answer-counts$/, // counts submitted answers, writes nothing
  /^general-link\/teams\/[^/]+\/similar-clubs$/, // lists directory clubs a typed name could be, writes nothing
];

/**
 * Event-relative writes that stay available because they only take something back or down. Everything else is refused.
 * `photos` also carries approvals, so its handler refuses those itself after the permission check.
 */
const ALLOWED_ARCHIVED_WRITES: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: "PATCH", path: /^photos$/ }, // staff take down or reject an event photo
  { method: "POST", path: /^registrations\/[^/]+\/acknowledgments\/[^/]+\/withdraw$/ }, // withdraws an acknowledgment
];

/** Whether an event's records may only be viewed. A billing container (#1688) is archived but staff finance work runs on it. */
export function isArchivedReadOnly(event: { archivedAt?: Date | null; isBillingContainer?: boolean | null } | null | undefined) {
  return Boolean(event?.archivedAt && !event.isBillingContainer);
}

/** What names the event of a write, so the guard can check the caller and then the event. */
export type ArchivedWriteTarget =
  | { kind: "event"; eventId: string }
  | { kind: "manageLink"; token: string }
  | { kind: "attendeeRegistration"; registrationId: string }
  | { kind: "clubEvent"; organizationId: string; eventId: string }
  | { kind: "instructorClass"; offeringId: string }
  | { kind: "instructor"; instructorId: string }
  | { kind: "registrationMove"; moveId: string };

function decodeSegment(segment: string) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * What to check when this request is a write that reaches an event, else null. Reads, the exemptions above, and every
 * other path return null. Payment provider webhooks are never classified: money that moved is always recorded.
 */
export function archivedWriteTarget(method: string, pathname: string): ArchivedWriteTarget | null {
  const verb = method.toUpperCase();
  if (READ_METHODS.has(verb)) return null;
  // Empty segments (leading and trailing slashes) are dropped, so "/api/events/e1/" matches "/api/events/e1".
  const parts = pathname.split("/").filter((segment) => segment !== "");
  if (parts[0] !== "api") return null;
  const [, area, second, third, fourth, fifth] = parts;

  if (area === "events" && second) {
    const rest = parts.slice(3).join("/");
    if (rest === "" && verb === "DELETE") return null; // deleting an empty event is its own confirmed, system-administrator action
    if (ARCHIVE_ACTIONS.has(rest)) return null;
    if (verb === "POST" && READ_ONLY_POSTS.some((pattern) => pattern.test(rest))) return null;
    if (ALLOWED_ARCHIVED_WRITES.some((allowed) => allowed.method === verb && allowed.path.test(rest))) return null;
    return { kind: "event", eventId: decodeSegment(second) };
  }

  if (area === "admin") {
    // Calendar settings and date decisions write to the event itself.
    if (second === "calendar" && third === "events" && fourth) return { kind: "event", eventId: decodeSegment(fourth) };
    // Approving moves an attendee between two registrations of one event.
    if (second === "club-transfers" && third === "registration-moves" && fourth && fifth === "approve") {
      return { kind: "registrationMove", moveId: decodeSegment(fourth) };
    }
    return null;
  }

  if (area === "public" && second === "manage" && third) {
    // A parent can always take back a photo Yes; `answerPhotoPermission` refuses a new one.
    if (verb === "PUT" && parts.slice(4).join("/") === "photo-permission") return null;
    return { kind: "manageLink", token: decodeSegment(third) };
  }

  if (area === "attendee") {
    if (second === "registrations" && third) return { kind: "attendeeRegistration", registrationId: decodeSegment(third) };
    if (second === "clubs" && third && fourth === "events" && fifth) {
      return { kind: "clubEvent", organizationId: decodeSegment(third), eventId: decodeSegment(fifth) };
    }
    if (second === "honor-instructor" && fourth) {
      if (third === "classes") return { kind: "instructorClass", offeringId: decodeSegment(fourth) };
      if (third === "invites" || third === "preferences") return { kind: "instructor", instructorId: decodeSegment(fourth) };
    }
  }

  return null;
}
