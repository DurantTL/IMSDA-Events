import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { DEFAULT_BRANDING, type Branding } from "@/modules/system-admin/branding-domain";

/** Logos a club certificate can print in its head (#2052). The choice lives in the URL; nothing is stored. The printed image is decorative (alt=""), since the club name is printed beside it. */
export type CertificateLogo = "imadventist" | "pathfinder" | "adventurer" | "tlt";

export type CertificateLogoChoice = { value: CertificateLogo; label: string; path: string };

type LogoBranding = Pick<Branding, "productName" | "logo">;

/**
 * The four logos. The first, whose stored value stays "imadventist" so saved links keep working, is the product's own: its
 * label is the product name from Platform settings, and it prints the stored logo when that is served from this site
 * (an address on another host is not allowed in the page's image sources, so the symbol prints instead).
 */
export function certificateLogos(branding: LogoBranding = DEFAULT_BRANDING): readonly CertificateLogoChoice[] {
  const stored = !branding.logo.isDefault && branding.logo.src.startsWith("/") && !branding.logo.src.startsWith("//") ? branding.logo.src : null;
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
export function resolveCertificateLogo(choice: CertificateLogo | null, clubKind: string | null | undefined, branding: LogoBranding = DEFAULT_BRANDING): CertificateLogoChoice {
  const value = choice ?? defaultCertificateLogo(clubKind);
  const logos = certificateLogos(branding);
  return logos.find((entry) => entry.value === value) ?? logos[0]!;
}
