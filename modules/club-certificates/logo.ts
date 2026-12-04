import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { DEFAULT_BRANDING, type Branding } from "@/modules/system-admin/branding-domain";

/** Logos a club certificate can print in its head (#2052). The choice lives in the URL; nothing is stored. The printed image is decorative (alt=""), since the club name is printed beside it. */
export type CertificateLogo = "imadventist" | "pathfinder" | "adventurer" | "tlt";

export type CertificateLogoChoice = { value: CertificateLogo; label: string; path: string };

type LogoBranding = Pick<Branding, "productName" | "logo">;

/**
 * The stored logo's address as a path on this site, or null when it is not one. A stricter same-site check: a value with a
 * control character or a backslash is refused outright; otherwise a site path is kept only when resolving it against a
 * placeholder origin stays on that origin, and an absolute http(s) address is kept only when its origin is this site's own
 * (`siteOrigin`), in which case just its path and query are returned. Any other host prints the product symbol instead.
 */
export function sameSiteLogoPath(src: string, siteOrigin?: string): string | null {
  if (/[\u0000-\u001f\u007f\\]/.test(src)) return null;
  const placeholder = "https://x.invalid";
  try {
    if (src.startsWith("/")) return new URL(src, placeholder).origin === placeholder ? src : null;
    if (!siteOrigin) return null;
    const address = new URL(src);
    if ((address.protocol !== "https:" && address.protocol !== "http:") || address.origin !== new URL(siteOrigin).origin) return null;
    return `${address.pathname}${address.search}`;
  } catch {
    return null;
  }
}

/**
 * The four logos. The first, whose stored value stays "imadventist" so saved links keep working, is the product's own: its
 * label is the product name from Platform settings, and it prints the stored logo when that is served from this site
 * (`siteOrigin` is this site's own origin; see `sameSiteLogoPath`), else the product symbol.
 */
export function certificateLogos(branding: LogoBranding = DEFAULT_BRANDING, siteOrigin?: string): readonly CertificateLogoChoice[] {
  const stored = branding.logo.isDefault ? null : sameSiteLogoPath(branding.logo.src, siteOrigin);
  return [
    { value: "imadventist", label: branding.productName, path: stored ?? BRAND_SYMBOL_PATH },
    { value: "pathfinder", label: "Pathfinder", path: "/club-logos/pathfinder.png" },
    { value: "adventurer", label: "Adventurer", path: "/club-logos/adventurer.png" },
    { value: "tlt", label: "Teen Leadership Training", path: "/club-logos/tlt.png" },
  ];
}

const DEFAULT_LOGO: CertificateLogo = "imadventist";

/** The logo from the query value, or null when it is missing or unknown (the club's own logo is then used). */
export function parseCertificateLogo(value: string | string[] | undefined): CertificateLogo | null {
  const first = Array.isArray(value) ? value[0] : value;
  return certificateLogos().find((entry) => entry.value === first)?.value ?? null;
}

/** A club's own logo: Pathfinder or Adventurer by its kind; the product's symbol when the kind is missing or unknown. */
export function defaultCertificateLogo(clubKind: string | null | undefined): CertificateLogo {
  if (clubKind === "PATHFINDER") return "pathfinder";
  if (clubKind === "ADVENTURER") return "adventurer";
  return DEFAULT_LOGO;
}

/** The logo to print: the explicit choice when there is one, otherwise the club's own. */
export function resolveCertificateLogo(choice: CertificateLogo | null, clubKind: string | null | undefined, branding: LogoBranding = DEFAULT_BRANDING, siteOrigin?: string): CertificateLogoChoice {
  const value = choice ?? defaultCertificateLogo(clubKind);
  const logos = certificateLogos(branding, siteOrigin);
  return logos.find((entry) => entry.value === value) ?? logos[0]!;
}

/** True when the logo to print is the stored one (not the product symbol or a club logo): only that image is shown as it is, without resizing. */
export function isStoredLogo(logo: CertificateLogoChoice): boolean {
  return logo.value === "imadventist" && logo.path !== BRAND_SYMBOL_PATH;
}
