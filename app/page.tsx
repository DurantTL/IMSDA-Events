import type { Metadata } from "next";
import { PublicHomePage } from "@/components/public-home-page";
import { getPublishedHubContent } from "@/modules/site-content/hub-content";
import { loadBranding } from "@/modules/system-admin/branding";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  return {
    // Absolute: the root template would add a second "| <product name>". A blank descriptor leaves the name alone.
    title: { absolute: branding.productDescriptor ? `${branding.productName} | ${branding.productDescriptor}` : branding.productName },
    description: `Explore ${branding.shortName} events, find a club, and plan your season with the conference calendar.`,
    icons: { icon: "/brand/favicon.ico" },
    alternates: { canonical: "/" },
    robots: { index: true, follow: true },
  };
}

/**
 * The public front door (#373, #1251, #111). It draws the published hub content through `PublicHomePage`, the same
 * component the staff preview draws the draft with. With nothing published the content is the built-in default.
 */
export default async function Home() {
  // Called as a function (not rendered as an element) so the page stays one plain async component.
  return PublicHomePage({ content: await getPublishedHubContent() });
}
