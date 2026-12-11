/**
 * Pure helpers for keeping the app's `__Host-` session cookies out of WebKit's cookie jar (used by
 * `scripts/verify-privacy-browsers.ts`). The browser refuses Secure and `__Host-` cookies on http://localhost, so the
 * script holds them in a Map and sends them as a request header.
 */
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
