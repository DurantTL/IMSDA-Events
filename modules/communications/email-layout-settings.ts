import { logWarn } from "@/lib/logger";
import { loadBranding } from "@/modules/system-admin/branding";
import type { Branding, BrandingRow } from "@/modules/system-admin/branding-domain";
import {
  DEFAULT_EMAIL_LAYOUT_SETTINGS,
  emailLayoutSettingsFromRow,
  type EmailLayoutSettings,
  type EmailLayoutSettingsRow,
} from "@/modules/communications/email-layout-domain";

/** The part of Prisma this read needs, so delivery and tests can hand in a narrow client. */
export type EmailLayoutSettingsReader = {
  platformSettings?: {
    findUnique: (args: {
      where: { id: string };
      select: Record<string, true>;
    }) => Promise<(EmailLayoutSettingsRow & BrandingRow) | null>;
  };
};

/**
 * The header names, footer help contact (#1443) and organization branding (#2026), read once by a delivery run and used for every message in it.
 * Pass the branding when the caller already has it (one read less). Never throws: a database problem sends the run's email with the defaults rather than stopping the run, and the
 * defaults are the same values a fresh install has.
 */
export async function loadEmailLayoutSettings(prisma: EmailLayoutSettingsReader, branding?: Branding): Promise<EmailLayoutSettings> {
  if (!prisma.platformSettings) return DEFAULT_EMAIL_LAYOUT_SETTINGS;
  try {
    const row = await prisma.platformSettings.findUnique({
      where: { id: "platform" },
      select: { emailHeaderName: true, emailClubHeaderName: true, emailHelpEmail: true, emailHelpPhone: true },
    });
    // The organization name, region line and logo come from the shared branding read (#2026).
    return emailLayoutSettingsFromRow(row, branding ?? await loadBranding(prisma));
  } catch (error) {
    logWarn("The email header and help settings could not be read; this run uses the defaults.", {
      error: error instanceof Error ? error.message : "unknown",
    });
    return DEFAULT_EMAIL_LAYOUT_SETTINGS;
  }
}
