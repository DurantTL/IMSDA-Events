/**
 * Helpers for keeping the app's `__Host-` session cookies out of WebKit's cookie jar (used by
 * `scripts/verify-privacy-browsers.ts` and `scripts/support/browser-journeys.ts`). WebKit (Playwright's build) refuses
 * Secure and `__Host-` cookies on http://localhost, which is how the checks run the production build, and production
 * reads only the `__Host-` names. So for WebKit each context keeps them in a Map (name to value), filled from the
 * `Set-Cookie` headers of the app's responses (an empty value or Max-Age=0 removes one) and from the cookies a journey
 * adds through `addSessionCookies`. A route handler adds the Map to the `Cookie` header of every request to the app's
 * origin and hands the request on with `route.fallback`, so other routes (such as request blocking) still apply.
 * Other browsers use their own cookie jar. A real WebKit on https keeps the cookie as written.
 */
import { serverCookieScope, serverCookieSecure } from "./server-session-cookie";

export const HOST_COOKIE_PREFIX = "__Host-";

/** Applies the `Set-Cookie` lines of a response (joined by newlines, as Playwright reports them) to the Map. An empty value or Max-Age=0 (or a past Expires) removes the entry. */
export function applySetCookieHeader(jar: Map<string, string>, setCookieHeader: string | undefined, now: number = Date.now()) {
  if (!setCookieHeader) return;
  for (const line of setCookieHeader.split("\n")) {
    if (!line.trim()) continue;
    const [pair, ...attributes] = line.split(";").map((part) => part.trim());
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (!name.startsWith(HOST_COOKIE_PREFIX)) continue;
    const maxAge = attributes.find((attribute) => /^max-age=/i.test(attribute))?.split("=")[1];
    const expires = attributes.find((attribute) => /^expires=/i.test(attribute))?.slice("expires=".length);
    const expired = maxAge !== undefined ? Number(maxAge) <= 0 : expires !== undefined && new Date(expires).getTime() <= now;
    if (value === "" || expired) jar.delete(name);
    else jar.set(name, value);
  }
}

/** The request's own cookie header with the Map's cookies added; a name the request already carries is replaced by the Map's value. */
export function mergeCookieHeader(existing: string | undefined, jar: Map<string, string>) {
  if (jar.size === 0) return existing ?? "";
  const kept = (existing ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !jar.has(part.slice(0, Math.max(part.indexOf("="), 0))));
  return [...kept, ...[...jar].map(([name, value]) => `${name}=${value}`)].join("; ");
}

const jars = new WeakMap<object, Map<string, string>>();
const extraHeaderContexts = new WeakSet<object>();

/** In "extra-headers" mode the whole context carries the cookie as an extra request header, updated whenever the Map changes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function syncExtraHeader(context: any, jar: Map<string, string>) {
  if (!extraHeaderContexts.has(context)) return;
  await context.setExtraHTTPHeaders(jar.size === 0 ? {} : { cookie: mergeCookieHeader(undefined, jar) });
}

/**
 * Starts tracking `__Host-` cookies for a WebKit context (see the file comment). Register it after any other
 * `context.route`, so it runs first and falls back to them.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function trackWebkitCookies(context: any, baseUrl: string, options: { mode?: "route" | "extra-headers" } = {}) {
  const jar = new Map<string, string>();
  jars.set(context, jar);
  if (options.mode === "extra-headers") extraHeaderContexts.add(context);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  context.on("response", async (response: any) => {
    try {
      if (!response.url().startsWith(baseUrl)) return;
      applySetCookieHeader(jar, (await response.allHeaders())["set-cookie"]);
      await syncExtraHeader(context, jar);
    } catch {
      // The context closed while a response was still arriving.
    }
  });
  if (options.mode === "extra-headers") return jar;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await context.route("**/*", async (route: any) => {
    try {
      const request = route.request();
      // Only a request to the app that has a session cookie to add is changed. `allHeaders()` keeps the browser-set
      // headers (Origin, Referer, Fetch metadata) that `headers()` leaves out, so the rest of the request is unchanged.
      if (!request.url().startsWith(baseUrl) || jar.size === 0) return await route.fallback();
      const headers = { ...(await request.allHeaders()) };
      headers.cookie = mergeCookieHeader(headers.cookie, jar);
      await route.fallback({ headers });
    } catch {
      await route.abort().catch(() => undefined);
    }
  });
  return jar;
}

/** Adds cookies a journey minted. On a tracked WebKit context the `__Host-` ones go to its Map, everything else to the cookie jar. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function addSessionCookies(context: any, baseUrl: string, cookies: Array<{ name: string; value: string; expires?: number }>) {
  const jar = jars.get(context);
  const rest = [];
  for (const cookie of cookies) {
    if (jar && cookie.name.startsWith(HOST_COOKIE_PREFIX)) jar.set(cookie.name, cookie.value);
    else rest.push({ name: cookie.name, value: cookie.value, ...serverCookieScope(baseUrl), httpOnly: true, secure: serverCookieSecure(), expires: cookie.expires });
  }
  if (rest.length > 0) await context.addCookies(rest);
  if (jar) await syncExtraHeader(context, jar);
}
