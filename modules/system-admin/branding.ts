import "server-only";

import { logWarn } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { BRANDING_SELECT, DEFAULT_BRANDING, resolveBranding, type Branding, type BrandingRow } from "@/modules/system-admin/branding-domain";

/** The part of Prisma this read needs, so delivery, PDFs and tests can hand in a narrow client. */
export type BrandingReader = {
  platformSettings?: {
    findUnique: (args: { where: { id: string }; select: typeof BRANDING_SELECT }) => Promise<BrandingRow | null>;
  };
};

/**
 * The organization's branding from Platform settings (#2026), the one read every page, email, PDF and calendar feed uses.
 * Never creates the row and never throws: a database problem returns the neutral branding so a page still loads.
 * Pass a client to reuse one (a delivery run, a test); with none it uses the app's own.
 */
export async function loadBranding(client?: BrandingReader): Promise<Branding> {
  try {
    const reader: BrandingReader = client ?? getPrisma();
    if (!reader.platformSettings) return DEFAULT_BRANDING;
    const row = await reader.platformSettings.findUnique({ where: { id: "platform" }, select: BRANDING_SELECT });
    return resolveBranding(row);
  } catch (error) {
    logWarn("The branding settings could not be read; this page uses the neutral defaults.", {
      error: error instanceof Error ? error.message : "unknown",
    });
    return DEFAULT_BRANDING;
  }
}
