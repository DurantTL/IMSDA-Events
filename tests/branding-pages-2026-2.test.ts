// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/security/request-nonce", () => ({ getRequestNonce: vi.fn() }));
vi.mock("@/components/public-metrics-beacon", () => ({ PublicWebVitals: () => null }));
vi.mock("@/components/unsaved-changes-dialog-host", () => ({ UnsavedChangesDialogHost: () => null }));

const state = vi.hoisted(() => ({ row: null as Record<string, string | null> | null }));
vi.mock("@/modules/system-admin/branding", async () => {
  const domain = await import("@/modules/system-admin/branding-domain");
  return { loadBranding: async () => domain.resolveBranding(state.row) };
});

import { BrandContactLink } from "@/components/brand-contact-link";
import { BrandLink } from "@/components/brand-link";
import { BrandingProvider, BrandOrganizationName, BrandProductName, BrandShortName } from "@/components/branding-provider";
import { generateMetadata as rootMetadata } from "@/app/layout";
import { generateMetadata as homeMetadata } from "@/app/page";
import { GET as siteManifest } from "@/app/site.webmanifest/route";
import { GET as staffManifest } from "@/app/staff.webmanifest/route";
import { buildSiteManifest, siteDescription } from "@/lib/site-web-app";
import { platformSettingsInputSchema } from "@/modules/system-admin/platform-settings";
import { buildStaffManifest } from "@/lib/staff-web-app";
import {
  brandingContactLink,
  brandingEventsLink,
  DEFAULT_BRANDING,
  resolveBranding,
  websiteHost,
  withThe,
} from "@/modules/system-admin/branding-domain";

// Synthetic organization: nothing here names a real one.
const synthetic = resolveBranding({
  organizationName: "Synthetic Conference of Churches",
  shortName: "Synthetic",
  productName: "Synthetic Events",
  productDescriptor: "Events and Clubs",
  regionLine: "North and South",
  logoUrl: "https://example.test/logo.png",
  publicWebsiteUrl: "https://www.example.test",
  publicHelpEmail: "help@example.test",
});

const validInput = { organizationName: "Synthetic", defaultTimezone: "America/Chicago" };

const inProvider = (branding: typeof synthetic, node: Parameters<typeof createElement>[0] | ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(BrandingProvider, { branding }, node as never));

describe("the logo link and its text follow the stored branding (#2026)", () => {
  it("shows the stored product name, descriptor, logo and accessible name", () => {
    const html = inProvider(synthetic, createElement(BrandLink, { wordmark: true }));
    expect(html).toContain("Synthetic Events");
    expect(html).toContain("Events and Clubs");
    expect(html).toContain('aria-label="Synthetic Events calendar"');
    expect(decodeURIComponent(html)).toContain("https://example.test/logo.png");
    expect(html).not.toMatch(/IMAdventist|IMSDA/);
  });

  it("names the home link and a section line from the stored product name", () => {
    const home = inProvider(synthetic, createElement(BrandLink, { destination: "home", wordmark: true }));
    expect(home).toContain('aria-label="Synthetic Events home"');
    const section = inProvider(synthetic, createElement(BrandLink, { labelSuffix: "Club portal, calendar", section: { text: "Club portal" } }));
    expect(section).toContain('aria-label="Synthetic Events Club portal, calendar"');
    expect(section).toMatch(/<small>Synthetic Events<\/small><strong>Club portal<\/strong>/);
    const product = inProvider(synthetic, createElement(BrandLink, { section: { text: "Events", productFirst: true } }));
    expect(product).toMatch(/<strong>Synthetic Events<\/strong><small>Events<\/small>/);
  });

  it("hides a blank descriptor and falls back to the neutral name and the product symbol", () => {
    const html = inProvider(DEFAULT_BRANDING, createElement(BrandLink, { wordmark: true }));
    expect(html).toContain("<strong>Events</strong>");
    expect(html).not.toContain("<small>");
    expect(html).toContain('aria-label="Events calendar"');
    expect(decodeURIComponent(html)).toContain("imadventist-symbol.png");
    expect(html).not.toMatch(/IMAdventist calendar|IMSDA/);
  });

  it("draws names as text for copy inside other components", () => {
    expect(inProvider(synthetic, createElement("p", null, createElement(BrandShortName), " | ", createElement(BrandProductName), " | ", createElement(BrandOrganizationName))))
      .toBe("<p>Synthetic | Synthetic Events | Synthetic Conference of Churches</p>");
  });
});

describe("the contact and events links come from the settings (#2026)", () => {
  it("prefers the help address, then the website, then hides the link", () => {
    expect(brandingContactLink(synthetic)).toEqual({ href: "mailto:help@example.test", label: "Contact Synthetic" });
    expect(brandingContactLink(resolveBranding({ organizationName: "Synthetic", shortName: "Syn", publicWebsiteUrl: "https://example.test" })))
      .toEqual({ href: "https://example.test", label: "Contact Syn" });
    expect(brandingContactLink(DEFAULT_BRANDING)).toBeNull();
    expect(renderToStaticMarkup(createElement(BrandContactLink, { branding: DEFAULT_BRANDING }))).toBe("");
    expect(renderToStaticMarkup(createElement(BrandContactLink, { branding: synthetic, className: "x" }))).toContain("Contact Synthetic");
  });

  it("sends browse-events to the organization's events page, or to this site's own list", () => {
    expect(websiteHost("https://www.example.test/x")).toBe("example.test");
    expect(websiteHost("javascript:alert(1)")).toBeNull();
    expect(brandingEventsLink(synthetic)).toEqual({ href: "https://www.example.test/events/", label: "Browse events on example.test", external: true });
    expect(brandingEventsLink(DEFAULT_BRANDING)).toEqual({ href: "/events", label: "Browse upcoming events", external: false });
  });
});

describe("a stored web address is always http or https (#2026)", () => {
  it("never turns a script or data address into a link", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://example.test"]) {
      const branding = resolveBranding({ organizationName: "Synthetic", publicWebsiteUrl: bad });
      expect(branding.publicWebsiteUrl).toBeNull();
      expect(brandingContactLink({ shortName: "Synthetic", generalHelpEmail: null, publicWebsiteUrl: bad })).toBeNull();
      expect(brandingEventsLink({ publicWebsiteUrl: bad }).external).toBe(false);
      const parsed = platformSettingsInputSchema.safeParse({ ...validInput, publicWebsiteUrl: bad });
      expect(parsed.success).toBe(false);
      if (!parsed.success) expect(JSON.stringify(parsed.error.issues)).toContain("http:// or https://");
    }
    expect(platformSettingsInputSchema.safeParse({ ...validInput, publicWebsiteUrl: "https://example.test" }).success).toBe(true);
  });

  it("adds 'the' only where the sentence needs it, and never twice", () => {
    expect(withThe("Iowa-Missouri Conference")).toBe("the Iowa-Missouri Conference");
    expect(withThe("The North Union")).toBe("The North Union");
    expect(withThe("Synthetic Events")).toBe("Synthetic Events");
  });
});

describe("metadata, manifests and the saved app follow the stored branding (#2026)", () => {
  it("builds the site description from the organization and region, with neither literal in code", () => {
    expect(siteDescription(synthetic)).toBe("Events and club ministry for Synthetic: your registrations, clubs and event information.");
    expect(siteDescription(resolveBranding({ organizationName: "Synthetic Conference of Churches", shortName: "Synthetic Conference" })))
      .toBe("Events and club ministry for the Synthetic Conference: your registrations, clubs and event information.");
    expect(siteDescription(DEFAULT_BRANDING)).toBe("Events and club ministry for Events: your registrations, clubs and event information.");
  });

  it("uses the stored names and logo in the manifests", () => {
    const site = buildSiteManifest(synthetic);
    expect(site).toMatchObject({ name: "Synthetic Events", short_name: "Synthetic Events" });
    expect(site.icons.every((icon) => icon.src === "https://example.test/logo.png")).toBe(true);
    const staff = buildStaffManifest(synthetic);
    expect(staff).toMatchObject({ name: "Synthetic Events Staff", short_name: "Synthetic Events Staff" });
    const fallback = buildSiteManifest(DEFAULT_BRANDING);
    expect(fallback.icons.map((icon) => icon.src).every((src) => src.startsWith("/brand/"))).toBe(true);
  });

  it("serves the manifests and page metadata from the stored row on each request", async () => {
    state.row = { organizationName: "Synthetic Conference of Churches", productName: "Synthetic Events", productDescriptor: "Events and Clubs", logoUrl: "https://example.test/logo.png" };
    expect(await (await siteManifest()).json()).toMatchObject({ name: "Synthetic Events" });
    expect(await (await staffManifest()).json()).toMatchObject({ name: "Synthetic Events Staff" });
    const root = await rootMetadata();
    expect(root.title).toEqual({ default: "Synthetic Events", template: "%s | Synthetic Events" });
    expect(root.applicationName).toBe("Synthetic Events");
    expect(JSON.stringify(root.icons)).toContain("https://example.test/logo.png");
    expect((await homeMetadata()).title).toEqual({ absolute: "Synthetic Events | Events and Clubs" });

    state.row = { organizationName: "Synthetic Conference of Churches", productDescriptor: "" };
    expect((await homeMetadata()).title).toEqual({ absolute: "Synthetic Conference of Churches" });
    state.row = null;
    expect((await rootMetadata()).title).toEqual({ default: "Events", template: "%s | Events" });
  });
});
