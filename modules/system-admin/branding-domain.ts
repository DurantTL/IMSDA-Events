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
  defaultSenderName?: string | null;
  regionLine?: string | null;
  youthOfficeMailingAddress?: string | null;
  conferenceAbbreviation?: string | null;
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
  defaultSenderName: true,
  regionLine: true,
  youthOfficeMailingAddress: true,
  conferenceAbbreviation: true,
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
  /** The central sender's display name; the account email's sender name when `ACCOUNT_EMAIL_SENDER_NAME` is unset. Null when blank. */
  defaultSenderName: string | null;
  /** Where the organization works ("Iowa and Missouri"); null hides it. */
  regionLine: string | null;
  /** One line for paper forms such as the team form ("Youth Department, PO Box 1, City, ST 00000"); null leaves it off. */
  youthOfficeMailingAddress: string | null;
  /**
   * The short abbreviation the conference's printed forms use ("IA-MO"), at most 12 characters when stored. Never blank: with none
   * stored it is the short name without a trailing "Conference" (so "<abbreviation> Conference" reads as the short name) when
   * that is up to 17 characters, else the capitals of its words.
   */
  conferenceAbbreviation: string;
  /** The stored logo address, or null when none is set. */
  logoUrl: string | null;
  publicWebsiteUrl: string | null;
  /** The general help address: the homepage one, else the email footer one. Null when neither is set. */
  generalHelpEmail: string | null;
  generalHelpPhone: string | null;
  /** The club help address; the general help address when none is set; null when neither is. */
  clubHelpEmail: string | null;
  /** "<product name> calendar" and "<product name> home", for link labels. (The calendar feed is named from the short name: `calendarFeedName`.) */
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

/** The longest abbreviation a form's wording takes: some built-in form text has a length limit that a long one would pass. */
export const MAX_CONFERENCE_ABBREVIATION_LENGTH = 12;

/** The longest abbreviation worked out from the short name. Beyond it the form text would pass its 500-character limit. */
const MAX_DERIVED_ABBREVIATION_LENGTH = 17;

/**
 * "Iowa-Missouri" from "Iowa-Missouri Conference": the short name without a trailing "Conference", when that is up to 17
 * characters. A longer name becomes the capitals of its words ("Southwestern Missouri Valley" is "SMV"), and failing that its
 * first letters.
 */
function abbreviationFromName(name: string): string {
  const base = name.replace(/\s+Conference$/i, "").trim() || name;
  if (base.length <= MAX_DERIVED_ABBREVIATION_LENGTH) return base;
  const initials = base.split(/[\s-]+/).map((word) => word.charAt(0)).join("").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return (initials || base).slice(0, MAX_CONFERENCE_ABBREVIATION_LENGTH);
}

function storedAbbreviation(value: string | null | undefined): string | null {
  const text = clean(value);
  return text && text.length <= MAX_CONFERENCE_ABBREVIATION_LENGTH ? text : null;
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
    defaultSenderName: clean(row?.defaultSenderName),
    regionLine: clean(row?.regionLine),
    youthOfficeMailingAddress: clean(row?.youthOfficeMailingAddress),
    conferenceAbbreviation: storedAbbreviation(row?.conferenceAbbreviation) ?? abbreviationFromName(clean(row?.shortName) ?? organizationName),
    logoUrl,
    publicWebsiteUrl: websiteHost(row?.publicWebsiteUrl) ? cleanAddress(row?.publicWebsiteUrl) : null,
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

/**
 * A name ready to follow "from", "for" or "with": "the" is added in front of a name that ends like a body ("Iowa-Missouri
 * Conference" becomes "the Iowa-Missouri Conference"), and never doubled. A product or brand name ("Events") is left alone.
 */
export function withThe(name: string): string {
  if (/^the\s/i.test(name)) return name;
  return /\b(Conference|Union|Mission|Association|Division|Field|Church|Churches|Ministries|Department)$/i.test(name) ? `the ${name}` : name;
}

/** "imsda.org" from "https://www.imsda.org/x": the host a visitor would recognise, or null when the address is not a web address. */
export function websiteHost(url: string | null | undefined): string | null {
  try {
    const parsed = new URL(url ?? "");
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * The "Contact <short name>" link on public event and manage pages: the general help address when one is set, else the
 * organization's website, else null (the link is hidden). It never names an organization the settings do not.
 */
export function brandingContactLink(branding: Pick<Branding, "shortName" | "generalHelpEmail" | "publicWebsiteUrl">): { href: string; label: string } | null {
  const label = `Contact ${branding.shortName}`;
  if (branding.generalHelpEmail) return { href: `mailto:${branding.generalHelpEmail}`, label };
  if (branding.publicWebsiteUrl && websiteHost(branding.publicWebsiteUrl)) return { href: branding.publicWebsiteUrl, label };
  return null;
}

/**
 * Where "browse events" goes when an event is not found: the organization's own events page when a website is set,
 * else this site's list of events.
 */
export function brandingEventsLink(branding: Pick<Branding, "publicWebsiteUrl">): { href: string; label: string; external: boolean } {
  const host = websiteHost(branding.publicWebsiteUrl);
  if (host && branding.publicWebsiteUrl) {
    try {
      return { href: new URL("/events/", branding.publicWebsiteUrl).toString(), label: `Browse events on ${host}`, external: true };
    } catch {
      // Falls through to this site's own list.
    }
  }
  return { href: "/events", label: "Browse upcoming events", external: false };
}

/** The branding when nothing can be read. */
export const DEFAULT_BRANDING: Branding = resolveBranding(null);
