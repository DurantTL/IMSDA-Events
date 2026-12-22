import { beforeEach, describe, expect, it, vi } from "vitest";

const landingMocks = vi.hoisted(() => ({
  getPublicEventLanding: vi.fn(),
}));

vi.mock("@/components/public-bar-help", () => ({ PublicBarHelp: () => null }));
vi.mock("@/components/public-site-bar", async () => {
  const { createElement } = await import("react");
  return { PublicSiteBar: () => createElement("header", { "data-site-bar": "" }), publicTopBarSlots: () => ({ help: null, account: null }) };
});
vi.mock("@/modules/system-admin/branding", () => import("./support/seeded-branding").then((m) => m.seededBrandingModule()));
vi.mock("@/modules/events/public-repository", () => ({
  getPublicEventLanding: landingMocks.getPublicEventLanding,
}));
// The page reads auto info cards only for club events (#651); this file's events are not.
vi.mock("@/modules/event-info-cards/repository", () => ({
  getAutoEventInfoCards: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  useParams: () => ({ eventSlug: "public-retreat" }),
}));
// The page sanitizes custom HTML (#816) through a server-only module.
vi.mock("server-only", () => ({}));
// The header's session links read cookies and the database (#1009); they have their own tests.
vi.mock("@/components/public-header-session-links", async () => {
  const { createElement } = await import("react");
  const { PublicHeaderNavLinks } = await import("@/components/public-header-nav-links");
  return { PublicHeaderSessionLinks: ({ navLinks }: { navLinks?: { href: string; label: string }[] }) => createElement(PublicHeaderNavLinks, { links: navLinks ?? [{ href: "/unexpected-category", label: "Unexpected category" }] }) };
});
vi.mock("@/modules/site-content/hub-content", async () => {
  const { defaultHubContent } = await import("@/modules/site-content/hub-content-domain");
  return { getPublishedHubContent: async () => ({ ...defaultHubContent(), navLinks: [{ href: "/unexpected-category", label: "Unexpected category" }] }) };
});

import { PLATFORM_DEFAULT_THEME } from "@/modules/registration-themes/tokens";
import PublicEventPage from "@/app/(public)/events/[eventSlug]/page";
import { renderWithSeededBranding } from "./support/seeded-branding";

const landing = {
  event: {
    slug: "public-retreat",
    name: "Public Retreat",
    startsAt: "2026-08-14T21:00:00.000Z",
    endsAt: "2026-08-16T17:00:00.000Z",
    timezone: "America/Chicago",
    location: "Fictitious Conference Center",
    capacity: 100,
    supportContact: "events@example.test",
    dateLabel: "August 14 – 16, 2026",
    timeLabel: "Friday, 4:00 PM CDT – Sunday, 12:00 PM CDT",
  },
  lifecycle: {
    phase: "OPEN",
    state: "OPEN",
    statusLabel: "Registration open",
    detail: "Choose the form that matches your registration.",
    ctaLabel: "Register", action: "REGISTER",
    ctaEnabled: true,
    ended: false,
    formsHeading: "Choose how you’re registering",
    remainingSpots: 96,
  },
  forms: [],
  // The page filters these by kind, so an empty list is the neutral case.
  contentSections: [],
  links: {
    detailsUrl: "https://imsda.org/events/",
  },
  announcements: [{
    id: "announcement-db-id-is-not-public",
    audience: { type: "ALL_ATTENDEES" },
    title: "Arrival information",
    body: "Use the south entrance. <script>alert('unsafe')</script>",
    placement: "HOME_BANNER",
    placementLabel: "Featured notice",
    priority: "IMPORTANT",
    priorityLabel: "Important",
    publishedAt: "2026-07-22T13:30:00.000Z",
    publishedLabel: "Jul 22, 2026, 8:30 AM CDT",
    isFeatured: true,
  }],
};

const look = { status: "PUBLISHED", tokens: { ...PLATFORM_DEFAULT_THEME, primary: "#14532d", headingFont: "classic-serif", logoAlt: "Retreat logo", heroAlt: "Pine trees" }, logoAssetId: "logo1", heroAssetId: "hero1" };
const website = {
  isEnabled: true,
  theme: look,
  menu: [
    { label: "Register now", type: "REGISTER", value: "" },
    { label: "Weekend plan", type: "SECTION", value: "Schedule" },
    { label: "Conference office", type: "URL", value: "https://example.org/office" },
  ],
};
const sections = [{ id: "s1", kind: "RICH_TEXT", title: "Schedule", body: "Supper at six.", placement: "PUBLIC_PAGE", links: [], items: [], data: {}, tone: null }];

async function render(extra: Record<string, unknown>) {
  landingMocks.getPublicEventLanding.mockResolvedValue({ ...landing, contentSections: sections, ...extra });
  return renderWithSeededBranding(await PublicEventPage({ params: Promise.resolve({ eventSlug: "public-retreat" }) }));
}

describe("event website on the public page (#2288)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("leaves the page unchanged with no website settings", async () => {
    const html = await render({});
    expect(await render({ website: null })).toBe(html);
    expect(html).toContain("data-site-bar");
    expect(html).not.toContain("Event menu");
    expect(html).not.toContain("page-section-");
    expect(html).not.toContain("--imsda-navy");
  });

  it("draws the event header, menu and published look when on", async () => {
    const html = await render({ website });
    expect(html).not.toContain("data-site-bar");
    expect(html).toContain('aria-label="Event menu"');
    expect(html).toContain('href="#event-status-title"');
    expect(html).toContain('href="#page-section-s1"');
    expect(html).toContain('id="page-section-s1"');
    expect(html).toMatch(/<a href="https:\/\/example\.org\/office" target="_blank" rel="noopener noreferrer">Conference office .*?<span class="sr-only"> \(opens in a new tab\)<\/span><\/a>/);
    expect(html).toContain("--imsda-navy:#14532d");
    expect(html).toContain("Public Retreat: Retreat logo");
    expect(html).toContain('alt="Pine trees"');
  });

  it("uses the event name and standard colors with no published look", async () => {
    const html = await render({ website: { ...website, theme: null } });
    expect(html).toContain('aria-label="Event menu"');
    expect(html).not.toContain("--imsda-navy");
    expect(html).not.toContain("registration-logo");
    expect(html).not.toContain("<img alt=");
  });
});
