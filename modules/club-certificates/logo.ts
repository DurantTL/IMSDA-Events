import { BRAND_SYMBOL_PATH, PRODUCT_NAME } from "@/lib/brand";

/** Logos a club certificate can print in its head (#2052). The choice lives in the URL; nothing is stored. */
export type CertificateLogo = "imadventist" | "pathfinder" | "adventurer" | "tlt";

export type CertificateLogoChoice = { value: CertificateLogo; label: string; path: string; alt: string };

export const CERTIFICATE_LOGOS: readonly CertificateLogoChoice[] = [
  { value: "imadventist", label: "IMAdventist", path: BRAND_SYMBOL_PATH, alt: `${PRODUCT_NAME} symbol` },
  { value: "pathfinder", label: "Pathfinder", path: "/club-logos/pathfinder.png", alt: "Pathfinder logo" },
  { value: "adventurer", label: "Adventurer", path: "/club-logos/adventurer.png", alt: "Adventurer logo" },
  { value: "tlt", label: "Teen Leadership Training", path: "/club-logos/tlt.png", alt: "Teen Leadership Training logo" },
];

const DEFAULT_LOGO: CertificateLogo = "imadventist";

/** The logo from the query value, or null when it is missing or unknown (the club's own logo is then used). */
export function parseCertificateLogo(value: string | string[] | undefined): CertificateLogo | null {
  const first = Array.isArray(value) ? value[0] : value;
  return CERTIFICATE_LOGOS.find((entry) => entry.value === first)?.value ?? null;
}

/** A club's own logo: Pathfinder or Adventurer by its kind; the IMAdventist symbol when the kind is missing or unknown. */
export function defaultCertificateLogo(clubKind: string | null | undefined): CertificateLogo {
  if (clubKind === "PATHFINDER") return "pathfinder";
  if (clubKind === "ADVENTURER") return "adventurer";
  return DEFAULT_LOGO;
}

/** The logo to print: the explicit choice when there is one, otherwise the club's own. */
export function resolveCertificateLogo(choice: CertificateLogo | null, clubKind: string | null | undefined): CertificateLogoChoice {
  const value = choice ?? defaultCertificateLogo(clubKind);
  return CERTIFICATE_LOGOS.find((entry) => entry.value === value) ?? CERTIFICATE_LOGOS[0]!;
}
