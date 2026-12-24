import { withThe, type Branding } from "@/modules/system-admin/branding-domain";

/**
 * The installable web app for public and account pages (#1713). Like the staff saved app (#1567) it holds the brand name,
 * colors, icons and one fixed launch address, and nothing else: no record IDs, tokens, user data or query string.
 * The manifest is no offline cache: the saved app needs an internet connection. Club group notifications use their own
 * small worker (`public/club-push-worker.js`), which stores nothing.
 */
export const SITE_MANIFEST_PATH = "/site.webmanifest";
/** Where the saved app opens: a small route that sends each signed-in role to the right place (app/launch/route.ts). */
export const SITE_LAUNCH_PATH = "/launch";
/** The public page paper color (`--paper` in app/globals.css), for the status bar and splash. */
export const SITE_APP_COLOR = "#f4f7f8";

/** The description of the site (page metadata and the saved app): the product, named by its short name (#2026). */
export function siteDescription(branding: Pick<Branding, "shortName">): string {
  return `Events and club ministry for ${withThe(branding.shortName)}: your registrations, clubs and event information.`;
}

export function buildSiteManifest(branding: Branding) {
  return {
    id: "/",
    name: branding.productName,
    short_name: branding.productName,
    description: siteDescription(branding),
    start_url: SITE_LAUNCH_PATH,
    scope: "/",
    display: "standalone",
    orientation: "any",
    theme_color: SITE_APP_COLOR,
    background_color: SITE_APP_COLOR,
    icons: [
      { src: branding.logo.icon192Src, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: branding.logo.icon512Src, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: branding.logo.appleTouchSrc, sizes: "180x180", type: "image/png", purpose: "any" },
      { src: branding.logo.iconMaskable512Src, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
