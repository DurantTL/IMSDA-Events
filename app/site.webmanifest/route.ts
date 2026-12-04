import { buildSiteManifest } from "@/lib/site-web-app";
import { loadBranding } from "@/modules/system-admin/branding";

// Reads the stored branding on each request, so it is never built once and cached.
export const dynamic = "force-dynamic";

/**
 * The installable-app manifest for public and account pages (#1713). Linked from the root layout; the staff workspace links
 * its own (`/staff.webmanifest`) and embed pages link none. Public brand data only; it sets no cookie and reads no session.
 */
export async function GET() {
  return new Response(JSON.stringify(buildSiteManifest(await loadBranding())), {
    headers: { "content-type": "application/manifest+json; charset=utf-8" },
  });
}
