import type { Branding } from "@/modules/system-admin/branding-domain";

/**
 * The installable web app for public and account pages (#1713). Like the staff saved app (#1567) it holds the brand name,
 * colors, icons and one fixed launch address, and nothing else: no record IDs, tokens, user data or query string.
 * It is not a service worker, offline cache or push setup: the saved app needs an internet connection.
 */
export const SITE_MANIFEST_PATH = "/site.webmanifest";
/** Where the saved app opens: a small route that sends each signed-in role to the right place (app/launch/route.ts). */
export const SITE_LAUNCH_PATH = "/launch";
/** The public page paper color (`--paper` in app/globals.css), for the status bar and splash. */
export const SITE_APP_COLOR = "#f4f7f8";

/** The description of the site (page metadata and the saved app): the product, and the region when one is set (#2026). */
export function siteDescription(branding: Pick<Branding, "organizationName" | "regionLine">): string {
  return branding.regionLine
    ? `Events and club ministry for ${branding.organizationName} in ${branding.regionLine}: your registrations, clubs and event information.`
    : `Events and club ministry for ${branding.organizationName}: your registrations, clubs and event information.`;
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
