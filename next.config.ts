import type { NextConfig } from "next";

const buildTsconfigPath = process.env.NEXT_BUILD_TSCONFIG?.trim() || "tsconfig.json";
// The Docker image sets this because the check needs more memory than the
// production server has, and the CI workflows set it to save about 3 minutes a
// build. CI type-checks every pull request in its own job; deploy only green ones.
const skipBuildTypecheck = process.env.NEXT_SKIP_BUILD_TYPECHECK === "1";

const sharedSecurityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Google Pay opens a wallet window. `same-origin` breaks that handoff on
  // iOS; Square documents this value for Web Payments SDK wallet support.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
];

const privateRegistrationHeaders = [
  { key: "Cache-Control", value: "private, no-store, max-age=0" },
  { key: "Pragma", value: "no-cache" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
];

// The staff session cookie name this environment reads (#1402): the `__Host-`
// name in production, the plain name otherwise.
const SESSION_COOKIE_MISSING = [
  { type: "cookie" as const, key: process.env.NODE_ENV === "production" ? "__Host-imsda_session" : "imsda_session" },
];

const nextConfig: NextConfig = {
  // Build hosts can expose many CPUs without enough memory for one worker per
  // CPU. Keep page-generation memory bounded on Render and in local builds.
  experimental: {
    cpus: 2,
    staticGenerationMaxConcurrency: 2,
  },
  // No "X-Powered-By: Next.js" (#1401).
  poweredByHeader: false,
  // The Content-Security-Policy is not set here: proxy.ts sends it per
  // request with a nonce (modules/security/content-security-policy.ts).
  // Docker's production build checks only code that can ship in the app. The
  // normal local/CI build keeps using tsconfig.json, which also covers tests,
  // import helpers, and operator scripts.
  typescript: {
    tsconfigPath: buildTsconfigPath,
    ignoreBuildErrors: skipBuildTypecheck,
  },
  async redirects() {
    return [
      // "/dashboard" is a guessed address for the staff home, which is
      // "/overview" (#567 F-27). Not permanent, so a real page could take it.
      {
        source: "/dashboard",
        destination: "/overview",
        permanent: false,
      },
      // A signed-out visitor to check-in goes to staff sign-in and comes
      // back here afterwards (#470). The staff workspace layout redirects
      // signed-out requests to a bare "/login" and, since layouts render in
      // parallel with pages, wins over the page's own redirect; this rule
      // runs before rendering. It only checks that the session cookie is
      // absent under both the plain and the production `__Host-` name (every
      // `missing` entry must be absent for the rule to fire; the names match
      // modules/security/session-cookies, asserted in
      // tests/route-fallbacks.test.ts); the page and layout still verify
      // any session that is present. Not permanent: it depends on a cookie.
      {
        source: "/check-in",
        has: [{ type: "query", key: "event", value: "(?<event>[A-Za-z0-9_-]{1,64})" }],
        missing: SESSION_COOKIE_MISSING,
        destination: "/login?next=/check-in%3Fevent%3D:event",
        permanent: false,
      },
      {
        source: "/check-in",
        missing: SESSION_COOKIE_MISSING,
        destination: "/login?next=/check-in",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          ...sharedSecurityHeaders,
          ...(process.env.NODE_ENV === "production"
            ? [{
                key: "Strict-Transport-Security",
                value: "max-age=31536000; includeSubDomains",
              }]
            : []),
        ],
      },
      {
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/embed/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/manage/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/manage/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A parent's private link, including reading their child's club groups: never cached, never indexed.
        source: "/youth-approval/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/youth-approval/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // An event page preview link (#1514) shows unpublished changes: never cached, never indexed, no referrer.
        source: "/event-preview/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/event-preview/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // An emailed private document link (#178): never cached, never indexed, no referrer.
        source: "/documents/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/documents/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // An announcement's unsubscribe link (#838) names one address: never cached, never indexed, no referrer.
        source: "/unsubscribe/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/unsubscribe/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A printed certificate's check page (#2052): the number is on paper, not a secret, but the pages are never cached, indexed or sent in a referrer.
        source: "/verify/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A club form's single-use private link (#610): never cached, never indexed, no referrer.
        source: "/club-forms/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/club-forms/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A parent sign-up link and status link (#485): never cached, never indexed, no referrer.
        source: "/parent-signup/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/parent-signups/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // An exhibitor's booth link (#87): never cached, never indexed, no referrer.
        source: "/account/booth/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A church's private constituency session link (#2047): never cached, never indexed, no referrer.
        source: "/constituency/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/constituency/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A club charge's private pay link (#2094): never cached, never indexed, no referrer.
        source: "/pay/club/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/club-charges/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/club-autopay/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A club-made form's single-use private link (#2098): never cached, never indexed, no referrer.
        source: "/club-made-forms/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/club-made-forms/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A club quiz link (#1702): never cached, never indexed, no referrer.
        source: "/quiz/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/quiz/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A training course link (#493): never cached, never indexed, no referrer.
        source: "/course/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/course/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A club form's public open application (#1229): a shared page, but its answers are private, so never cached or sent in a referrer.
        source: "/api/public/club-form-applications/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // The private link from a registration staff started for someone (#1510): never cached, never indexed, no referrer.
        source: "/register/finish/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A new club application's single-use private link (#817): never cached, never indexed, no referrer.
        source: "/clubs/register/:token",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/club-applications",
        headers: privateRegistrationHeaders,
      },
      {
        // A personal staff invitation link (#804) is a credential: never cached, never indexed, no referrer.
        source: "/staff-invite/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/staff-invitations/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // The staff-run check-in station (#892) shows a registration's names: never cached, never indexed, no referrer.
        source: "/check-in-station",
        headers: privateRegistrationHeaders,
      },
      {
        // Applications carry a director's contact details and a private attachment (#817).
        source: "/account/area-clubs/applications",
        headers: privateRegistrationHeaders,
      },
      {
        // Pages that open a health record (#611): never cached, never indexed, no referrer.
        source: "/account/clubs/:organizationId/roster/:memberId/health",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/account/area-clubs/health/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/more/health-records/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // A Health Record's single-use private link (#611): never cached, never indexed, no referrer.
        source: "/health-records/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/api/public/health-records/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // Health information for club events (#658): never cached, never indexed, no referrer.
        source: "/account/area/health/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/account/clubs/:organizationId/health/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        source: "/more/event-health/:path*",
        headers: privateRegistrationHeaders,
      },
      {
        // "Near me" on Find a club (#2056) asks the browser for the visitor's
        // location; the page alone may ask, and the location never leaves
        // the browser (components/club-distance.ts).
        source: "/clubs",
        headers: [
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(self), browsing-topics=()",
          },
        ],
      },
      {
        source: "/check-in",
        headers: [
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=(), browsing-topics=()",
          },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
    ];
  },
};

export default nextConfig;
