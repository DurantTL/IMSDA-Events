import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource/noto-sans/400.css";
import "@fontsource/noto-sans/500.css";
import "@fontsource/noto-sans/600.css";
import "@fontsource/noto-sans/700.css";
import "./globals.css";
import { SITE_APP_COLOR, SITE_MANIFEST_PATH, siteDescription } from "@/lib/site-web-app";
import { BrandingProvider } from "@/components/branding-provider";
import { loadBranding } from "@/modules/system-admin/branding";
import { PublicWebVitals } from "@/components/public-metrics-beacon";
import { UnsavedChangesDialogHost } from "@/components/unsaved-changes-dialog-host";
import { getRequestNonce } from "@/modules/security/request-nonce";
import { isEventSiteRequest } from "@/modules/events/event-site-request";
import { ScreenWordsProvider } from "@/components/i18n/screen-words";
import { getPageLanguage } from "@/modules/i18n/server";
import { sharedWordsFor } from "@/modules/i18n/ui-words";
import { LANGUAGE_COOKIE } from "@/modules/i18n/translate";
import { TRANSLATED_PAGE_HEADER } from "@/modules/i18n/paths";
import { zodJitlessInitScript } from "@/modules/security/zod-jitless";

// The names, description and icons come from Platform settings (#2026). The layout already renders per request (it reads the nonce).
export async function generateMetadata(): Promise<Metadata> {
  const branding = await loadBranding();
  const onEventSite = await isEventSiteRequest();
  return {
    metadataBase: new URL(process.env.APP_BASE_URL ?? "http://localhost:3000"),
    title: {
      default: branding.productName,
      template: `%s | ${branding.productName}`,
    },
    description: siteDescription(branding),
    applicationName: branding.productName,
    icons: { icon: "/brand/favicon.ico", apple: branding.logo.appleTouchSrc },
    // The installable web app (#1713). The staff workspace layout replaces the manifest with its own (#1567) and the embed
    // layout removes it, so each page links exactly one manifest, or none inside another site's frame.
    // Not on an event website's own address (#2330): the app and its manifest belong to the main site.
    manifest: onEventSite ? undefined : SITE_MANIFEST_PATH,
    appleWebApp: { capable: true, title: branding.productName, statusBarStyle: "default" },
  };
}

// The page runs edge to edge (viewport-fit=cover) so the safe-area insets are real: a notch, rounded corners and the home
// indicator give `env(safe-area-inset-*)` a value, and the shell's fixed bars and sheets pad by it (#1566, docs/RESPONSIVE.md).
// The keyboard keeps the browser's default (it overlays, the layout stays put); the staff phone bar steps aside while a field has focus.
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: SITE_APP_COLOR };

// Reading the request nonce makes every page render per request, which the
// nonce-based Content-Security-Policy from proxy.ts needs (#1401).
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = await getRequestNonce();
  const branding = await loadBranding();
  // An event website's own address takes no posts, page timings included (#2330).
  const onEventSite = await isEventSiteRequest();
  // Only a translated page can be anything but English (#2057); `proxy.ts` marks those requests.
  const requestHeaders = await headers();
  const language = requestHeaders.get(TRANSLATED_PAGE_HEADER) ? (await getPageLanguage()).language : "en";
  // Loading and error screens draw outside the page, so a visitor who chose Spanish gets their words here.
  const chose = requestHeaders.get("cookie")?.includes(`${LANGUAGE_COOKIE}=es`);
  const screenWords = chose ? sharedWordsFor((await getPageLanguage()).language) : null;
  const content = <>{children}{!onEventSite && <PublicWebVitals />}<UnsavedChangesDialogHost /></>;
  return (
    <html lang={language} suppressHydrationWarning>
      <head><script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: zodJitlessInitScript }} /></head>
      <body><BrandingProvider branding={branding}>{screenWords ? <ScreenWordsProvider words={screenWords}>{content}</ScreenWordsProvider> : content}</BrandingProvider></body>
    </html>
  );
}
