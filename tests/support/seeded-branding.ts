import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrandingProvider } from "@/components/branding-provider";
import { resolveBranding } from "@/modules/system-admin/branding-domain";

/**
 * The seeded site's branding values (prisma/seed.ts, synthetic) for tests that render a public page the way the running
 * site draws it (#2026). Use as `vi.mock("@/modules/system-admin/branding", () => import("./support/seeded-branding").then((m) => m.seededBrandingModule()))`
 * and wrap client-rendered markup in `withSeededBranding`.
 */
export const SEEDED_BRANDING_ROW = {
  organizationName: "Iowa-Missouri Conference of Seventh-day Adventists",
  shortName: "Iowa-Missouri Conference",
  productName: "IMAdventist",
  productDescriptor: "Events & Club Ministry",
  defaultSenderName: "IMSDA Events",
  regionLine: "Iowa and Missouri",
  publicWebsiteUrl: "https://imsda.org",
  youthOfficeMailingAddress: "Youth Department, PO Box 65665, West Des Moines, IA 50265",
  clubHelpEmail: "youth@imsda.org",
  conferenceAbbreviation: "IA-MO",
};

export const seededBranding = resolveBranding(SEEDED_BRANDING_ROW);

export function seededBrandingModule() {
  return { loadBranding: async () => seededBranding };
}

export function withSeededBranding(node: ReactElement) {
  return createElement(BrandingProvider, { branding: seededBranding }, node);
}

/** `renderToStaticMarkup` inside the seeded branding. */
export function renderWithSeededBranding(node: ReactElement) {
  return renderToStaticMarkup(withSeededBranding(node));
}
