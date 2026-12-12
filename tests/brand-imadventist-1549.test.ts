// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/public-bar-help", () => ({ PublicBarHelp: () => null }));
vi.mock("@/components/public-header-session-links", () => ({ PublicHeaderSessionLinks: () => null }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/security/request-nonce", () => ({ getRequestNonce: vi.fn() }));
vi.mock("@/components/public-metrics-beacon", () => ({ PublicWebVitals: () => null }));
vi.mock("@/components/unsaved-changes-dialog-host", () => ({ UnsavedChangesDialogHost: () => null }));
vi.mock("@/components/sidebar-collapse", () => ({ sidebarCollapseInitScript: "" }));
vi.mock("@/modules/security/zod-jitless", () => ({ zodJitlessInitScript: "" }));

vi.mock("@/modules/system-admin/branding", async () => {
  const domain = await import("@/modules/system-admin/branding-domain");
  return { loadBranding: async () => domain.resolveBranding(seededRow) };
});

import { BrandLink, BRAND_LINK_HREF } from "@/components/brand-link";
import { BrandingProvider } from "@/components/branding-provider";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { generateMetadata } from "@/app/layout";
import { generateMetadata as homeGenerateMetadata } from "@/app/page";
import { resolveBranding } from "@/modules/system-admin/branding-domain";

// The seeded site's values (prisma/seed.ts): the page looks exactly as it did before the names moved into Platform settings (#2026).
const seededRow = {
  organizationName: "Iowa-Missouri Conference of Seventh-day Adventists", shortName: "Iowa-Missouri Conference", productName: "IMAdventist", productDescriptor: "Events & Club Ministry", regionLine: "Iowa and Missouri",
};
const seeded = resolveBranding(seededRow);
const withSeeded = (node: React.ReactElement) => createElement(BrandingProvider, { branding: seeded }, node);
const PRODUCT_NAME = "IMAdventist";
const PRODUCT_DESCRIPTOR = "Events & Club Ministry";
const BRAND_LINK_LABEL = "IMAdventist calendar";

describe("IMAdventist brand link (#1549)", () => {
  it("draws the approved symbol by default, with the calendar destination and an accessible name", () => {
    const html = renderToStaticMarkup(withSeeded(createElement(BrandLink, { className: "auth-brand", wordmark: true })));
    expect(html).toContain(`href="${BRAND_LINK_HREF}"`);
    expect(BRAND_LINK_HREF).toBe("/calendar");
    expect(html).toContain(`aria-label="${BRAND_LINK_LABEL}"`);
    expect(decodeURIComponent(html)).toContain("imadventist-symbol.png");
    expect(BRAND_SYMBOL_PATH).toBe("/brand/imadventist-symbol.png");
    expect(html).toContain('alt=""');
    expect(html).toContain(PRODUCT_NAME);
    expect(html).toContain(PRODUCT_DESCRIPTOR.replace("&", "&amp;"));
    expect(html).not.toContain("brand-flame");
  });

  it("lets a caller replace the label and the wordmark", () => {
    const html = renderToStaticMarkup(withSeeded(createElement(BrandLink, { label: "IMAdventist Club portal, calendar", wordmark: createElement("span", null, "Club portal") })));
    expect(html).toContain('aria-label="IMAdventist Club portal, calendar"');
    expect(html).toContain("Club portal");
  });
});

describe("public Home destination (#1561)", () => {
  it("links to / named IMAdventist home when asked, and keeps /calendar otherwise", () => {
    const home = renderToStaticMarkup(withSeeded(createElement(BrandLink, { destination: "home", wordmark: true })));
    expect(home).toContain('href="/"');
    expect(home).toContain('aria-label="IMAdventist home"');
    const calendar = renderToStaticMarkup(withSeeded(createElement(BrandLink, { wordmark: true })));
    expect(calendar).toContain('href="/calendar"');
    expect(calendar).toContain('aria-label="IMAdventist calendar"');
  });

  it("draws Events, Calendar and Club ministry in the public top bar (Home is the logo) and marks only the current page", async () => {
    const { publicExploreLinks } = await import("@/components/public-explore-nav");
    const { SharedTopBar } = await import("@/components/shared-top-bar");
    const nav = (current?: Parameters<typeof publicExploreLinks>[0], currentKind?: "page" | "location") =>
      /<nav aria-label="Explore".*?<\/nav>/.exec(renderToStaticMarkup(createElement(SharedTopBar, { brand: null, links: publicExploreLinks(current, currentKind) })))![0];
    expect(nav("calendar")).toMatch(/^<nav aria-label="Explore"[^>]*><a href="\/events">Events<\/a><a href="\/calendar" aria-current="page">Calendar<\/a><a href="\/clubs">Club ministry<\/a><\/nav>$/);
    expect(nav("clubs", "location")).toContain('<a href="/clubs" aria-current="location">Club ministry</a>');
    expect(nav()).not.toContain("aria-current");
    expect(nav("home")).not.toContain("aria-current");
  });
});

describe("root metadata (#1549)", () => {
  it("names the product IMAdventist in the default title, template and application name", async () => {
    const metadata = await generateMetadata();
    expect(metadata.title).toEqual({ default: "IMAdventist", template: "%s | IMAdventist" });
    expect(metadata.applicationName).toBe("IMAdventist");
    expect(JSON.stringify(metadata.icons)).toContain("/brand/favicon.ico");
  });

  it("keeps the home title absolute so the template does not add a second suffix", async () => {
    expect((await homeGenerateMetadata()).title).toEqual({ absolute: "IMAdventist | Events & Club Ministry" });
  });
});
