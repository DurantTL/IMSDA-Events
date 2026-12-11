/**
 * Session cookie name and flags for scripts that sign in to a RUNNING app server.
 *
 * `serverCookieName(staffSessionCookie)` follows the NODE_ENV of the script process, but the cookie has to match the
 * server under test. CI starts the production build (`npm run start`), which reads only the `__Host-` name and needs
 * Secure. A script process without NODE_ENV=production would otherwise mint the plain name and sign in to nothing.
 *
 * So these helpers default to the production names. The one workflow that runs the development server
 * (`npm run dev`, help-walkthroughs.yml) sets `APP_SERVER_MODE: development` on its script steps to get the plain
 * names and non-Secure cookies; set the same variable when running a script against a local `npm run dev`.
 */
type NamedSessionCookie = { hostName: string; legacyName: string };

function serverIsDevelopment() {
  return process.env.APP_SERVER_MODE === "development";
}

export function serverCookieName(cookie: NamedSessionCookie) {
  return serverIsDevelopment() ? cookie.legacyName : cookie.hostName;
}

export function serverCookieSecure() {
  return !serverIsDevelopment();
}

/**
 * Where a minted session cookie applies. Chromium refuses a `__Host-` cookie given by `url` on plain http, but takes it
 * given as a host name and Path=/ (no Domain attribute is stored for it), which is how the app's own cookie is scoped.
 */
export function serverCookieScope(baseUrl: string) {
  return { domain: new URL(baseUrl).hostname, path: "/" };
}
