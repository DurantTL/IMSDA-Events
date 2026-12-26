/**
 * Public site page analytics (#1560): the rules, all pure. A page view, a missing page, a server error or a load time is a
 * daily count under a route pattern such as `/events/[slug]`, never a raw address. No person, device, address or
 * identifier is ever a dimension. See docs/decisions/0020-public-analytics-privacy.md.
 */

import { addDays } from "@/modules/calendar/domain";
import { firstPathSegment, isStaffWorkspacePath, publicSections } from "@/modules/public-metrics/domain";

/** Counts are kept 25 months (760 days), longer than the older event counters. */
export const pageRetentionDays = 760;
/**
 * Abuse caps per day. The known pages (the fixed list below, the signed-in area bucket and "other") are never capped.
 * Only the free-form "/word/…" routes have their own budget; a new word beyond it is dropped. Error labels are capped too.
 */
export const wordRouteDailyCap = 100;
export const errorMessageDailyCap = 100;
/** An unmatched first segment is listed only once it reaches this many hits in the period; the rest are a count only. */
export const minimumUnmatchedCount = 5;

/** Signed-in club portal pages are counted as one bucket, never page by page. */
export const portalRoute = "/account/[signed-in area]";
export const otherRoute = "other";

type RoutePattern = { pattern: string; match: RegExp };
const seg = "[^/]+";
const route = (pattern: string, match: string): RoutePattern => ({ pattern, match: new RegExp(`^${match}$`) });

/** The public pages, most specific first. A path that matches none is "other" or its first word (see `normalizePublicRoute`). */
export const publicRoutePatterns: readonly RoutePattern[] = [
  route("/", "/"),
  route("/events", "/events"),
  route("/events/[slug]", `/events/${seg}`),
  route("/events/[slug]/day-passes", `/events/${seg}/day-passes`),
  route("/events/[slug]/forms/[form]", `/events/${seg}/forms/${seg}`),
  route("/events/[slug]/pages/[page]", `/events/${seg}/pages/${seg}`),
  route("/calendar", "/calendar"),
  route("/clubs", "/clubs"),
  route("/clubs/forms", "/clubs/forms"),
  route("/clubs/forms/apply/[form]", `/clubs/forms/apply/${seg}`),
  route("/clubs/register", "/clubs/register"),
  route("/clubs/register/[link]", `/clubs/register/${seg}`),
  route("/register/[event]", `/register/${seg}`),
  route("/register/[event]/general", `/register/${seg}/general`),
  route("/register/[event]/group", `/register/${seg}/group`),
  route("/register/finish/[link]", `/register/finish/${seg}`),
  route("/register/[event]/[form]", `/register/${seg}/${seg}`),
  route("/forms/[form]", `/forms/${seg}`),
  route("/embed/calendar", "/embed/calendar"),
  route("/embed/[event]/[form]", `/embed/${seg}/${seg}`),
  route("/event-preview/[link]", `/event-preview/${seg}`),
  route("/event-preview/[link]/pages/[page]", `/event-preview/${seg}/pages/${seg}`),
  route("/health-records/[link]", `/health-records/${seg}`),
  route("/manage/[link]", `/manage/${seg}`),
  route("/pay/[method]/[link]", `/pay/${seg}/.+`),
  route("/recover-registration", "/recover-registration"),
  route("/course/[link]", `/course/${seg}`),
  route("/quiz/[link]", `/quiz/${seg}`),
  route("/parent-signup/[link]", `/parent-signup/${seg}`),
  route("/parent-signup/invite/[link]", `/parent-signup/invite/${seg}`),
  route("/parent-signup/status/[link]", `/parent-signup/status/${seg}`),
  route("/youth-approval/[link]", `/youth-approval/${seg}`),
  route("/youth-approval/[link]/groups/[group]", `/youth-approval/${seg}/groups/${seg}`),
  route("/support", "/support"),
  route("/event-site/[address]", `/event-site/${seg}`),
  route("/event-site/[address]/pages/[page]", `/event-site/${seg}/pages/${seg}`),
  route("/staff-invite/[link]", `/staff-invite/${seg}`),
  route("/unsubscribe/[link]", `/unsubscribe/${seg}`),
  route("/verify", "/verify"),
  route("/verify/[code]", `/verify/${seg}`),
  route("/club-forms/[link]", `/club-forms/${seg}`),
  route("/club-made-forms/[link]", `/club-made-forms/${seg}`),
  route("/constituency/[link]", `/constituency/${seg}`),
  route("/documents/[link]", `/documents/${seg}`),
  route("/login", "/login"),
  route("/sign-in", "/sign-in"),
  route("/forgot-password", "/forgot-password"),
  route("/reset-password", "/reset-password"),
  route("/account/sign-in", "/account/sign-in(/code)?"),
  route("/account/sign-up", "/account/sign-up"),
  route("/account/forgot-password", "/account/forgot-password"),
  route("/account/verify-email", "/account/verify-email"),
  route("/account/two-step", "/account/two-step(/recover)?"),
  route("/account/events/[slug]", `/account/events/${seg}`),
  route("/account/events/[slug]/community", `/account/events/${seg}/community`),
  route("/account/events/[slug]/photos", `/account/events/${seg}/photos`),
];

const cleanPath = (path: string) => {
  const bare = path.split("?")[0].split("#")[0].trim().toLowerCase().replace(/\/+/g, "/");
  return bare.length > 1 ? bare.replace(/\/$/, "") : bare === "" ? "/" : bare;
};

/** A first word that is plainly a word (letters and hyphens only): safe to list as "/word/…", never a token or id. */
const plainWord = /^[a-z][a-z-]{1,29}$/;

/**
 * Turns a requested path into the route pattern that is counted, or null when it must not be counted at all (the staff
 * workspace and the API). A path that matches no public page becomes "/word/…" when its first segment is a plain word, so
 * a renamed page can be spotted, and otherwise "other". The raw path is never kept.
 */
export function normalizePublicRoute(path: unknown): string | null {
  if (typeof path !== "string" || path.length > 300) return null;
  const clean = cleanPath(path);
  if (!clean.startsWith("/")) return null;
  if (isStaffWorkspacePath(clean)) return null;
  const hit = publicRoutePatterns.find((entry) => entry.match.test(clean));
  if (hit) return hit.pattern;
  const first = firstPathSegment(clean);
  if (first === "account") return portalRoute;
  if ((publicSections as readonly string[]).includes(first) || plainWord.test(first)) return `/${first}/…`;
  return otherRoute;
}

/** A Next route pattern such as "/(public)/events/[eventSlug]" as a counted route. Dynamic segments stand in as one word. */
export function normalizeRoutePattern(routePath: unknown): string | null {
  if (typeof routePath !== "string" || routePath.length === 0) return null;
  const concrete = routePath.replace(/\/\([^)]*\)/g, "").replace(/\[\.\.\.[^\]]+\]|\[\[\.\.\.[^\]]+\]\]/g, "x/x").replace(/\[[^\]]+\]/g, "x");
  return normalizePublicRoute(concrete || "/");
}

/** Whether a route is a free-form "/word/…" guess (the only routes with a daily budget). */
export const isWordRoute = (routePattern: string) => routePattern.endsWith("/…");

/** Whether a route is a first-word guess rather than a known page. */
export const isUnmatchedRoute = (routePattern: string) => routePattern.endsWith("/…") || routePattern === otherRoute;

/* ------------------------------------------------------------------ Bots */

/**
 * "bot" at the end of a word (Googlebot, bingbot, MJ12bot), but not the CUBOT phone brand, then other crawler and tool
 * names. Chat apps are matched by their link previewers only, so their in-app browsers still count as people.
 */
const botWords = /\b(?!cubot\b)[a-z0-9]*bot\b|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|monitor|uptime|dashboard-check|meta-(?:webindexer|externalagent|externalfetcher)|perplexity-user|(?:chatgpt|claude)-user|googleother|google-inspectiontool|mediapartners-google|libwww-perl|curl\/|wget|python|java\/|go-http|axios|node-fetch|okhttp|httpclient|scrapy|facebookexternalhit|^whatsapp\/|slack-imgproxy|archive\.org/i;

/** A simple rule, nothing cleverer: no user agent, a known crawler or tool word, or an automation flag from the browser. The agent is read once and never kept. */
export function looksLikeBot(userAgent: string | null | undefined, automated = false): boolean {
  if (automated) return true;
  if (!userAgent || userAgent.trim().length < 10) return true;
  return botWords.test(userAgent);
}

/* ------------------------------------------------------------------ Load time */

export const speedBuckets = [
  { key: "under200", label: "Under 0.2 s", upTo: 200 },
  { key: "under500", label: "0.2 to 0.5 s", upTo: 500 },
  { key: "under1000", label: "0.5 to 1 s", upTo: 1000 },
  { key: "under2000", label: "1 to 2 s", upTo: 2000 },
  { key: "over2000", label: "2 s or more", upTo: Infinity },
] as const;
export type SpeedBucketKey = (typeof speedBuckets)[number]["key"];

/** The bucket for a time to first byte in milliseconds, or null when it is not a sensible number. */
export function speedBucketFor(ms: unknown): SpeedBucketKey | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || ms > 120_000) return null;
  return speedBuckets.find((bucket) => ms < bucket.upTo)!.key;
}

/** Share of timed loads that took 1 second or more; null when none were timed. */
export function slowShare(counts: Record<SpeedBucketKey, number>): number | null {
  const timed = speedBuckets.reduce((sum, bucket) => sum + counts[bucket.key], 0);
  return timed === 0 ? null : (counts.under2000 + counts.over2000) / timed;
}

/* ------------------------------------------------------------------ Error labels */

const safeErrorName = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
/** Only these detail codes are kept: a Prisma code such as P2002, or an operating-system code such as ECONNRESET. */
const safeErrorCode = /^(P\d{4}|E[A-Z]{3,15})$/;

/**
 * A server error made safe to keep: the error's type name plus, only when present, a short code from a small allowlist
 * (for example "PrismaClientKnownRequestError (P2002)"). The message text is never kept, so a name, address or id inside
 * it cannot be stored.
 */
export function safeErrorLabel(error: unknown): string {
  const rawName = error instanceof Error ? error.name : "Error";
  const name = safeErrorName.test(rawName) ? rawName : "Error";
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && safeErrorCode.test(code) ? `${name} (${code})` : name;
}

/* ------------------------------------------------------------------ Series */

export type DailyPageCounts = { day: string; views: number; visits: number; botViews: number };
export type PageTrendBucket = DailyPageCounts & { start: string; end: string; days: number };

/** Every day from `from` to `to` with its counts; a day with no row is 0. */
export function fillPageDays(from: string, to: string, rows: readonly DailyPageCounts[]): DailyPageCounts[] {
  const byDay = new Map(rows.map((row) => [row.day, row]));
  const days: DailyPageCounts[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(byDay.get(day) ?? { day, views: 0, visits: 0, botViews: 0 });
  return days;
}

/** Daily points for 30 and 90 days, weekly sums for 365 (the oldest week holds any leftover day, so no false dip). */
export function bucketPageDays(points: readonly DailyPageCounts[], days: number): PageTrendBucket[] {
  const size = days >= 365 ? 7 : 1;
  const buckets: PageTrendBucket[] = [];
  for (let end = points.length; end > 0; end -= size) {
    const slice = points.slice(Math.max(0, end - size), end);
    buckets.unshift({
      day: slice[0]!.day, start: slice[0]!.day, end: slice[slice.length - 1]!.day, days: slice.length,
      views: slice.reduce((sum, p) => sum + p.views, 0), visits: slice.reduce((sum, p) => sum + p.visits, 0), botViews: slice.reduce((sum, p) => sum + p.botViews, 0),
    });
  }
  if (buckets.length > 1 && buckets[0]!.days < size) {
    const [leftover, oldest] = buckets.splice(0, 2) as [PageTrendBucket, PageTrendBucket];
    buckets.unshift({ day: leftover.start, start: leftover.start, end: oldest.end, days: leftover.days + oldest.days, views: leftover.views + oldest.views, visits: leftover.visits + oldest.visits, botViews: leftover.botViews + oldest.botViews });
  }
  return buckets;
}
