import type { Branding } from "@/modules/system-admin/branding-domain";

/**
 * The staff saved app (#1567): what "Add to Home Screen" stores about the product for staff.
 * It holds the brand name, colors, icons and one fixed launch address, and nothing else: no record
 * IDs, tokens, user data or query string. It is not a service worker, offline cache or push setup (#1713).
 */
export const STAFF_MANIFEST_PATH = "/staff.webmanifest";
export const STAFF_LAUNCH_PATH = "/home";
/** "<product name> Staff": the stored product name (#2026). */
export function staffAppName(branding: Pick<Branding, "productName">): string {
  return `${branding.productName} Staff`;
}
/** The staff page paper color (`--paper` in app/globals.css), for the status bar and splash. */
export const STAFF_APP_COLOR = "#f4f7f8";

export function buildStaffManifest(branding: Branding) {
  const name = staffAppName(branding);
  return {
    id: STAFF_LAUNCH_PATH,
    name,
    // Its own label, so someone who also saves the site app (#1713) can tell the two icons apart.
    short_name: name,
    description: "Staff workspace for events and club ministry.",
    start_url: STAFF_LAUNCH_PATH,
    scope: "/",
    display: "standalone",
    orientation: "any",
    theme_color: STAFF_APP_COLOR,
    background_color: STAFF_APP_COLOR,
    icons: [
      { src: branding.logo.icon192Src, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: branding.logo.icon512Src, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: branding.logo.appleTouchSrc, sizes: "180x180", type: "image/png", purpose: "any" },
      { src: branding.logo.iconMaskable512Src, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
