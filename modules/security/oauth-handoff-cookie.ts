/**
 * The short-lived cookie that carries a Google sign-in's state, nonce and PKCE
 * verifier from the start route to the callback.
 *
 * In production it uses the `__Host-` prefix (Secure, Path=/, no Domain) so a
 * browser only accepts it when this exact host set it; a sibling subdomain
 * cannot plant one. Outside production the app runs over http, where a
 * `__Host-` cookie would be refused, so the plain name and the narrow path stay.
 *
 * Dependency-free on purpose, like `session-cookies.ts`.
 */

const BASE_NAME = "imsda_attendee_oauth";

function isProduction() {
  return process.env.NODE_ENV === "production";
}

/** Name, path and flags shared by the set and the clear, so they always match. */
export function oauthHandoffCookie() {
  return {
    name: isProduction() ? `__Host-${BASE_NAME}` : BASE_NAME,
    options: {
      httpOnly: true,
      secure: isProduction(),
      // Lax, not Strict: the browser arrives back from Google as a top-level
      // navigation, and Strict would withhold the cookie on exactly that hop.
      sameSite: "lax" as const,
      path: isProduction() ? "/" : "/api/attendee/oauth",
    },
  };
}
