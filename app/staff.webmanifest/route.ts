import { buildStaffManifest } from "@/lib/staff-web-app";
import { loadBranding } from "@/modules/system-admin/branding";

// Reads the stored branding on each request, so it is never built once and cached.
export const dynamic = "force-dynamic";

/**
 * The staff saved-app manifest (#1567). Linked only from the staff workspace layout, so public pages
 * do not offer it. Public brand data only; it sets no cookie and reads no session.
 */
export async function GET() {
  return new Response(JSON.stringify(buildStaffManifest(await loadBranding())), {
    headers: { "content-type": "application/manifest+json; charset=utf-8" },
  });
}
