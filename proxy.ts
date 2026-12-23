import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isTranslatedPath, TRANSLATED_PAGE_HEADER } from "@/modules/i18n/paths";
import { REQUEST_TARGET_HEADER } from "@/modules/access/login-routing";
import { wantsRequestTarget } from "@/modules/access/request-target";
import {
  eventSiteInternalPath,
  eventSiteLabelFromHost,
  eventSiteRoute,
  mainSiteOrigin,
} from "@/modules/events/event-site-host";
import { attendeeSessionCookie, staffSessionCookie } from "@/modules/security/session-cookies";
import {
  buildContentSecurityPolicy,
  DEFAULT_EMBED_ALLOWED_ORIGINS,
  generateNonce,
} from "@/modules/security/content-security-policy";

/**
 * Sends the page's Content-Security-Policy with a fresh per-request nonce
 * (#1401). The policy goes on the *request* too, so Next.js reads the nonce
 * from it and applies it to its own scripts, and as `x-nonce` for the few
 * script tags we render ourselves (see `getRequestNonce`). It also records
 * the requested path and query on staff and account requests only, so server
 * components can send a signed-out visitor to `/login?next=...` (#108); a
 * client-supplied value is overwritten, and the reader validates it with
 * `safeReturnTo` anyway. Every other header still comes from `next.config.ts`.
 * There are no redirects or rewrites on the main site. While the setting is
 * unset nothing is redirected or rewritten anywhere; the one difference is that
 * a public page prefetch on a dotted host also gets the policy header, because
 * the second matcher entry cannot read the setting and Next.js hides the
 * prefetch headers from this function.
 *
 * An event website's own address (#2330, `modules/events/event-site-host.ts`)
 * is an allow-list: `/` and `/pages/<page>` are drawn by the internal
 * `/event-site` route, the files they load pass, and every other path goes to
 * the main site (303, so nothing posted goes along). API routes are not matched
 * here; `withRequestContext` refuses them. Nothing on that address signs
 * anyone in or writes a cookie.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const site = eventSiteLabelFromHost(request.headers.get("host"));
  const route = site ? eventSiteRoute(pathname) : null;
  if (route?.kind === "other") {
    return NextResponse.redirect(new URL(`${mainSiteOrigin()}${pathname}${search}`), 303);
  }
  if (route?.kind === "page" && request.method !== "GET" && request.method !== "HEAD") {
    return new NextResponse(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  // The broad matcher entry below also reaches files on the main site, which need nothing from here.
  if (!site && !wantsRequestTarget(pathname) && mainSiteSkips(pathname)) return NextResponse.next();

  const nonce = generateNonce();
  const policy = buildContentSecurityPolicy({
    // An event address shows the event page and its extra pages, so it takes their policy (embedded video and maps).
    pathname: site && route?.kind === "page" ? (route.pageSlug ? `/events/${site}/pages/${route.pageSlug}` : `/events/${site}`) : pathname,
    nonce,
    isDevelopment: process.env.NODE_ENV === "development",
    embedAllowedOrigins: process.env.EMBED_ALLOWED_ORIGINS?.trim() || DEFAULT_EMBED_ALLOWED_ORIGINS,
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  if (!site && wantsRequestTarget(pathname)) {
    requestHeaders.set(REQUEST_TARGET_HEADER, `${pathname}${search}`);
  } else {
    requestHeaders.delete(REQUEST_TARGET_HEADER);
  }

  // The root layout sets `<html lang>` for a translated page (#2057); a client-sent value never counts.
  if (!site && isTranslatedPath(pathname)) requestHeaders.set(TRANSLATED_PAGE_HEADER, "1");
  else requestHeaders.delete(TRANSLATED_PAGE_HEADER);

  let response: NextResponse;
  if (site && route?.kind === "page") {
    const internal = request.nextUrl.clone();
    internal.pathname = eventSiteInternalPath(site, route.pageSlug);
    response = NextResponse.rewrite(internal, { request: { headers: requestHeaders } });
  } else {
    response = NextResponse.next({ request: { headers: requestHeaders } });
  }
  response.headers.set("Content-Security-Policy", policy);
  if (!site) migrateLegacySessionCookies(request, response);
  return response;
}

/** The main site's files the first matcher entry leaves out; only the event address rule needs to see them. */
function mainSiteSkips(pathname: string) {
  return /^\/(?:_next\/(?:static|image)|favicon\.ico|embed\/embed(?:-host)?\.js$|\.well-known\/|fixtures\/)|\.(?:png|webp|jpe?g|svg|csv|txt)$/.test(pathname);
}

/**
 * One release of `__Host-` migration (#1402). A plain-named session cookie is
 * never promoted to the `__Host-` name, and production readers do not read it:
 * a browser holding only a plain cookie signs in again and receives a `__Host-`
 * cookie. Once a `__Host-` cookie is present, the plain one is expired here
 * (server components cannot set cookies).
 */
function migrateLegacySessionCookies(request: NextRequest, response: NextResponse) {
  if (process.env.NODE_ENV !== "production") return;
  for (const cookie of [staffSessionCookie, attendeeSessionCookie]) {
    if (request.cookies.get(cookie.legacyName) === undefined) continue;
    if (request.cookies.get(cookie.hostName)?.value) cookie.clearLegacy(response.cookies);
  }
}

export const config = {
  matcher: [
    // Every page, except API routes, Next's static files, the two embed
    // scripts (JavaScript, not documents), common `public/` file types, and
    // prefetches (the guide's pattern). A `public/` file under a staff prefix
    // (such as /help/*.webp) still matches the entries below; that is harmless.
    {
      source:
        "/((?!api(?:/|$)|_next/static|_next/image|favicon\\.ico|embed/embed(?:-host)?\\.js$|\\.well-known/|fixtures/|.*\\.(?:png|webp|jpe?g|svg|csv|txt)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
    // Hosts with a dot, which every event website address is (#2330): all paths, prefetches and files included, so the
    // address allow-list cannot be skipped. API routes stay out: matching them would cut large uploads short.
    {
      source: "/((?!api(?:/|$)|_next/static).*)",
      has: [{ type: "host", value: "[a-z0-9-]+(\\.[a-z0-9-]+)+\\.?" }],
    },
    // Staff and account pages also need the request target on prefetches, as
    // before (#568), so they match without the prefetch exclusion. Next.js
    // reads this config statically: keep it literal, in step with
    // `requestTargetPrefixes` above (tests/content-security-proxy.test.ts).
    "/account/:path*",
    "/admin/:path*",
    "/check-in/:path*",
    "/communications/:path*",
    "/community/:path*",
    "/finance/:path*",
    "/help/:path*",
    "/home/:path*",
    "/imports/:path*",
    "/information-forms/:path*",
    "/more/:path*",
    "/overview/:path*",
    "/search/:path*",
    "/profile/:path*",
    "/people/:path*",
    "/registration-builder/:path*",
    "/staff/:path*",
    "/event-setup/:path*",
    "/events-admin/:path*",
    "/no-access",
    "/select-event",
    "/archived-events",
  ],
};
