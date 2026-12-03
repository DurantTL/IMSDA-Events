"use client";

import { createContext, useContext, type ReactNode } from "react";
import { DEFAULT_BRANDING, type Branding } from "@/modules/system-admin/branding-domain";

const BrandingContext = createContext<Branding>(DEFAULT_BRANDING);

/**
 * Hands the organization's branding (#2026) to client components, such as the staff header, which cannot read Platform
 * settings themselves. The root layout loads it once per request with `loadBranding()`; with no provider (a test, an
 * isolated render) the neutral defaults apply. Server components call `loadBranding()` directly.
 */
export function BrandingProvider({ branding, children }: { branding: Branding; children?: ReactNode }) {
  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>;
}

export function useBranding(): Branding {
  return useContext(BrandingContext);
}

/** The short name ("IMSDA") as text, for copy inside a server-rendered component that does not load the branding itself. */
export function BrandShortName() {
  return <>{useBranding().shortName}</>;
}

/** The product name ("IMAdventist") as text. */
export function BrandProductName() {
  return <>{useBranding().productName}</>;
}

/** The organization's full name as text. */
export function BrandOrganizationName() {
  return <>{useBranding().organizationName}</>;
}
