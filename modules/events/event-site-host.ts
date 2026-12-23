/**
 * Event websites on their own addresses (#2330), for example `campmeeting.example.org`.
 *
 * Off unless `EVENT_SITE_BASE_DOMAIN` is set; then every reader below answers "not an event address" and nothing changes.
 * An event address is exactly one label under that domain, other than the app's own host (`APP_BASE_URL`). Only the
 * `Host` header is read. An event address is an allow-list: the event page, its extra pages and the files they need.
 *
 * This module is dependency-free on purpose: `proxy.ts` and the route wrappers import it. Settings are read on each call.
 */

type Env = Record<string, string | undefined>;

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const labelPattern = new RegExp(`^${LABEL}$`);
const domainPattern = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);

/** The configured base domain, lowercased, or null when the feature is off (unset or not a domain name). */
export function eventSiteBaseDomain(env: Env = process.env): string | null {
  const value = env.EVENT_SITE_BASE_DOMAIN?.trim().toLowerCase().replace(/^\.|\.$/g, "");
  return value && domainPattern.test(value) ? value : null;
}

function mainSiteUrl(env: Env) {
  return new URL(env.APP_BASE_URL?.trim() || "http://localhost:3000");
}

/** The main site's address, without a trailing slash. */
export function mainSiteOrigin(env: Env = process.env) {
  return mainSiteUrl(env).origin;
}

/** The address label of a request's `Host`, or null when the host is not an event address. */
export function eventSiteLabelFromHost(host: string | null | undefined, env: Env = process.env): string | null {
  const base = eventSiteBaseDomain(env);
  if (!base || !host) return null;
  const hostname = host.trim().toLowerCase().replace(/:\d{1,5}$/, "").replace(/\.$/, "");
  if (hostname === mainSiteUrl(env).hostname || !hostname.endsWith(`.${base}`)) return null;
  const label = hostname.slice(0, -(base.length + 1));
  return labelPattern.test(label) ? label : null;
}

/** Where an event address is served: the main site's scheme and port on `<label>.<base domain>`. Null when off. */
export function eventSiteOrigin(label: string, env: Env = process.env): string | null {
  const base = eventSiteBaseDomain(env);
  if (!base) return null;
  const main = mainSiteUrl(env);
  return `${main.protocol}//${label}.${base}${main.port ? `:${main.port}` : ""}`;
}

/** The files an event page loads: built scripts, styles and fonts, and the site's own brand icons. */
const staticAssetPattern = /^\/(?:_next\/static\/.+|favicon\.ico|brand\/[A-Za-z0-9._-]+)$/;
/** A published event's pictures and documents, served by the public asset route. */
const eventAssetPattern = /^\/api\/public\/events\/[^/]+\/assets\/[^/]+$/;

export type EventSiteRoute =
  | { kind: "page"; pageSlug: string | null }
  | { kind: "asset" }
  | { kind: "other" };

/** What an event address does with a path. */
export function eventSiteRoute(pathname: string): EventSiteRoute {
  if (pathname === "/") return { kind: "page", pageSlug: null };
  const page = /^\/pages\/([a-z0-9-]{1,60})$/.exec(pathname);
  if (page) return { kind: "page", pageSlug: page[1]! };
  if (staticAssetPattern.test(pathname) || eventAssetPattern.test(pathname)) return { kind: "asset" };
  return { kind: "other" };
}

/** The internal route that draws an event address. A visitor never sees this path. */
export function eventSiteInternalPath(label: string, pageSlug: string | null) {
  return pageSlug ? `/event-site/${label}/pages/${pageSlug}` : `/event-site/${label}`;
}

/**
 * For API route wrappers, which `proxy.ts` does not cover: on an event address only a GET of an event's public file is
 * answered. Returns the refusal, or null to carry on.
 */
export function refuseEventSiteApiRequest(request: Request, env: Env = process.env): Response | null {
  if (!eventSiteLabelFromHost(request.headers.get("host"), env)) return null;
  if ((request.method === "GET" || request.method === "HEAD") && eventAssetPattern.test(new URL(request.url).pathname)) return null;
  return Response.json(
    { error: "NOT_AVAILABLE_HERE", message: "This is not available on an event website address. Use the main site." },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );
}
