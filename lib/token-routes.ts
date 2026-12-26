/**
 * Kept free of imports: the instrumentation hook reads it through `lib/token-path.ts`.
 */

/**
 * Routes whose last path segment is a secret token (a `[token]` folder under `app/`), as the segments before the
 * token. A link on the app's own origin, or a relative one, that has a segment after one of these is private.
 * `tests/private-link-token-routes.test.ts` fails when a new `[token]` route exists that this list does not cover, and
 * `tests/token-path-redaction-guard.test.ts` fails when log redaction misses one. Private links in copied event text
 * (`modules/event-clones/private-links.ts`) and log redaction (`lib/token-path.ts`) both read it.
 */
export const tokenRoutePrefixes: readonly (readonly string[])[] = [
  ["manage"],
  ["club-forms"],
  // A parent's private link for a youth account: `/youth-approval/<token>`.
  ["youth-approval"],
  // A parent sign-up link and a submission's private status link (#485). The longer prefix comes first.
  ["parent-signup", "status"],
  ["parent-signup", "invite"],
  ["parent-signup"],
  // A club-made form's private link (#2098): `/club-made-forms/<token>`.
  ["club-made-forms"],
  // A club's private calendar feed for families (#1999): `/club-calendar/<token>/feed.ics`.
  ["club-calendar"],
  // A club quiz link for one person or unit (#1702): `/quiz/<token>` and the page's own API.
  ["quiz"],
  ["api", "public", "quiz"],
  // A training course link for one adult (#493): `/course/<token>` and the page's own API.
  ["course"],
  ["api", "public", "course"],
  ["health-records"],
  ["staff-invite"],
  ["unsubscribe"],
  ["clubs", "register"],
  // The private link from a registration staff started for someone (#1510): `/register/finish/<token>`.
  ["register", "finish"],
  ["account", "visiting-club"],
  // An exhibitor's booth link (#87): `/account/booth/<token>`.
  ["account", "booth"],
  ["api", "public", "manage"],
  ["api", "public", "club-forms"],
  ["api", "public", "youth-approval"],
  ["api", "public", "parent-signups", "status"],
  ["api", "public", "parent-signups", "invite"],
  ["api", "public", "parent-signups"],
  ["api", "public", "club-made-forms"],
  ["api", "public", "health-records"],
  ["api", "public", "staff-invitations"],
  ["api", "public", "unsubscribe"],
  // The Pay on Square return id is an opaque bearer id for a status view (`/pay/square/return/<returnId>`).
  ["pay", "square", "return"],
  ["api", "public", "square-return"],
  // A club charge's private pay link (#2094): `/pay/club/<token>` and the page's own API.
  // The link that stops automatic charges (#2366): `/pay/club/stop/<token>`. The longer prefix comes first.
  ["pay", "club", "stop"],
  ["pay", "club"],
  ["api", "public", "club-charges"],
  ["api", "public", "club-autopay"],
  // A church's private constituency session link (#2047): `/constituency/<token>` and the page's own API.
  ["constituency"],
  ["api", "public", "constituency", "church"],
  // A private preview of an event page's unpublished changes (#1514).
  ["event-preview"],
  ["api", "public", "event-preview"],
  // An expiring private link to a document sent by email (#178).
  ["documents"],
  ["api", "public", "documents"],
];
