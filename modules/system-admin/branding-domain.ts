/**
 * The organization's branding (#2026): the values an administrator sets in Platform settings and the rules for filling a
 * blank one. Pure and free of I/O, so a client component, an email, a PDF and a test all apply the same rules.
 *
 * - One source per value: pages and emails read this, they never write the organization's name themselves.
 * - A blank optional value hides its line, or falls back to the organization name. No fallback names a specific
 *   organization; the only code defaults are the neutral name below and, for the logo, the product's own symbol.
 */
import {
  BRAND_APPLE_TOUCH_PATH,
  BRAND_EMAIL_SYMBOL_PATH,
  BRAND_ICON_192_PATH,
  BRAND_ICON_512_PATH,
  BRAND_ICON_MASKABLE_512_PATH,
  BRAND_SYMBOL_PATH,
} from "@/lib/brand";

/** The name used only when nothing is stored (no settings row, or the database cannot be read). It names no organization. */
export const NEUTRAL_ORGANIZATION_NAME = "Events";

/** The stored columns the branding reads. A column that is absent (undefined) is treated like a blank one. */
export type BrandingRow = {
  organizationName?: string | null;
  shortName?: string | null;
  productName?: string | null;
  productDescriptor?: string | null;
  regionLine?: string | null;
  logoUrl?: string | null;
  publicWebsiteUrl?: string | null;
  clubHelpEmail?: string | null;
  publicHelpEmail?: string | null;
  emailHelpEmail?: string | null;
  publicHelpPhone?: string | null;
  emailHelpPhone?: string | null;
};

/** The Prisma `select` that loads exactly the columns above. */
export const BRANDING_SELECT = {
  organizationName: true,
  shortName: true,
  productName: true,
  productDescriptor: true,
  regionLine: true,
  logoUrl: true,
  publicWebsiteUrl: true,
  clubHelpEmail: true,
  publicHelpEmail: true,
  emailHelpEmail: true,
  publicHelpPhone: true,
  emailHelpPhone: true,
} as const satisfies Record<keyof BrandingRow, true>;

export type Branding = {
  /** The full name, never blank. */
  organizationName: string;
  /** The short form ("IMSDA"); the organization name when none is set. Never blank. */
  shortName: string;
  /** The product's name ("IMAdventist"); the organization name when none is set. Never blank. */
  productName: string;
  /** The line under the product name ("Events & Club Ministry"); null hides it. */
  productDescriptor: string | null;
  /** Where the organization works ("Iowa and Missouri"); null hides it. */
  regionLine: string | null;
  /** The stored logo address, or null when none is set. */
  logoUrl: string | null;
  publicWebsiteUrl: string | null;
  /** The general help address: the homepage one, else the email footer one. Null when neither is set. */
  generalHelpEmail: string | null;
  generalHelpPhone: string | null;
  /** The club help address; the general help address when none is set; null when neither is. */
  clubHelpEmail: string | null;
  /** "<product name> calendar" and "<product name> home", for link labels and the calendar feed name. */
  calendarLabel: string;
  homeLabel: string;
  /**
   * Logo files. A stored logo is used at every size; with none set the product's own symbol (`lib/brand.ts`) is, in the
   * size each place needs. `isDefault` says which.
   */
  logo: {
    isDefault: boolean;
    /** The page header and loading screens. */
    src: string;
    /** The email header (a small copy for the default symbol). */
    emailSrc: string;
    /** The saved-app icons. */
    appleTouchSrc: string;
    icon192Src: string;
    icon512Src: string;
    iconMaskable512Src: string;
  };
};

function clean(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, " ").trim();
  return text ? text : null;
}

function cleanAddress(value: string | null | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/** A stored row (or none) to the branding every page, email and PDF uses. Never throws. */
export function resolveBranding(row: BrandingRow | null | undefined): Branding {
  const organizationName = clean(row?.organizationName) ?? NEUTRAL_ORGANIZATION_NAME;
  const productName = clean(row?.productName) ?? organizationName;
  const logoUrl = cleanAddress(row?.logoUrl);
  const generalHelpEmail = cleanAddress(row?.publicHelpEmail) ?? cleanAddress(row?.emailHelpEmail);
  return {
    organizationName,
    shortName: clean(row?.shortName) ?? organizationName,
    productName,
    productDescriptor: clean(row?.productDescriptor),
    regionLine: clean(row?.regionLine),
    logoUrl,
    publicWebsiteUrl: cleanAddress(row?.publicWebsiteUrl),
    generalHelpEmail,
    generalHelpPhone: clean(row?.publicHelpPhone) ?? clean(row?.emailHelpPhone),
    clubHelpEmail: cleanAddress(row?.clubHelpEmail) ?? generalHelpEmail,
    calendarLabel: `${productName} calendar`,
    homeLabel: `${productName} home`,
    logo: logoUrl
      ? {
        isDefault: false,
        src: logoUrl,
        emailSrc: logoUrl,
        appleTouchSrc: logoUrl,
        icon192Src: logoUrl,
        icon512Src: logoUrl,
        iconMaskable512Src: logoUrl,
      }
      : {
        isDefault: true,
        src: BRAND_SYMBOL_PATH,
        emailSrc: BRAND_EMAIL_SYMBOL_PATH,
        appleTouchSrc: BRAND_APPLE_TOUCH_PATH,
        icon192Src: BRAND_ICON_192_PATH,
        icon512Src: BRAND_ICON_512_PATH,
        iconMaskable512Src: BRAND_ICON_MASKABLE_512_PATH,
      },
  };
}

/** The branding when nothing can be read. */
export const DEFAULT_BRANDING: Branding = resolveBranding(null);
