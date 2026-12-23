import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** The event website's header and footer (#2322). Synthetic data only. */

vi.mock("@/components/public-bar-help", () => ({ PublicBarHelp: () => null }));
vi.mock("@/components/public-site-bar", () => ({ publicTopBarSlots: () => ({ help: null, account: null }) }));
// The footer parts read staff content types only; nothing here touches a database.
vi.mock("server-only", () => ({}));

import { EventWebsiteHeader } from "@/components/event-website-header";
import { eventWebsiteNavigation } from "@/components/event-page-parts";

type Landing = Parameters<typeof eventWebsiteNavigation>[0];

const landing = (over: { action?: string; pages?: Array<{ id: string; slug: string; title: string }>; forms?: Array<{ href: string }> } = {}) => ({
  event: { supportContact: "events@example.test" },
  lifecycle: { action: over.action ?? "REGISTER" },
  forms: over.forms ?? [{ href: "/register/retreat/a" }, { href: "/register/retreat/b" }],
  contentSections: [],
  links: {},
  website: {
    menu: [
      { label: "Sign me up", type: "REGISTER", value: "" },
      { label: "Help", type: "HELP", value: "" },
      { label: "Meals", type: "PAGE", value: "p1" },
    ],
    pages: over.pages ?? [{ id: "p1", slug: "meals", title: "Meals" }],
  },
}) as unknown as Landing;

const pageHref = (slug: string) => `/events/retreat/pages/${slug}`;

describe("event website navigation (#2322)", () => {
  it("makes Register a button, adds Home and calls a second Help Contact", () => {
    const { links, register } = eventWebsiteNavigation(landing(), null, { pageHref });
    expect(register).toEqual({ label: "Sign me up", href: "#registration-options" });
    expect(links.map((link) => link.label)).toEqual(["Home", "Contact", "Meals"]);
    expect(links[0]).toMatchObject({ href: "#main-content", current: "page" });
  });

  it("leads back to the event page from an extra page and marks that page", () => {
    const { links, register } = eventWebsiteNavigation(landing({ forms: [{ href: "/register/retreat/a" }] }), null, { pageHref, base: "/events/retreat", currentPageId: "p1" });
    expect(register?.href).toBe("/register/retreat/a");
    expect(links[0]).toMatchObject({ label: "Home", href: "/events/retreat" });
    expect(links[0]!.current).toBeUndefined();
    expect(links.find((link) => link.label === "Meals")?.current).toBe("page");
  });

  it("renames only the contact item, and leaves it as Help when Contact is already used", () => {
    const base = landing();
    const withMenu = (menu: unknown[]) => ({ ...base, website: { ...base.website!, menu } }) as unknown as Landing;
    const labels = (menu: unknown[]) => eventWebsiteNavigation(withMenu(menu), null, { pageHref }).links.map((link) => link.label);
    expect(labels([{ label: "Help", type: "URL", value: "https://example.org" }])).toEqual(["Home", "Help"]);
    expect(labels([{ label: "Help", type: "HELP", value: "" }, { label: "Contact", type: "PAGE", value: "p1" }])).toEqual(["Home", "Help", "Contact"]);
  });

  it("keeps Register a plain link, with no button, while registration cannot be used, and has no Home with no extra pages", () => {
    const { links, register } = eventWebsiteNavigation(landing({ action: "ADD_TO_CALENDAR", pages: [] }), null, { pageHref });
    expect(register).toBeNull();
    expect(links.map((link) => link.label)).toEqual(["Sign me up", "Contact"]);
  });
});

describe("event website header (#2322)", () => {
  const html = renderToStaticMarkup(createElement(EventWebsiteHeader, {
    eventName: "Public Retreat",
    logo: undefined,
    menu: [{ label: "Meals", href: "/meals", external: false, current: "page" }],
    register: { label: "Register", href: "#registration-options" },
  }));

  it("draws the name, the marked menu, a Menu button, a hidden More menu and the Register button", () => {
    expect(html).toContain("Public Retreat");
    expect(html).toContain('<a href="/meals" aria-current="page">Meals</a>');
    expect(html).toContain("<span>Menu</span>");
    expect(html).toMatch(/<li[^>]*data-more="" hidden=""/);
    expect(html).toContain('href="#registration-options">Register</a>');
    expect(html).toContain('href="#main-content">Skip to main content</a>');
    expect(html).toContain('id="main-content"');
  });
});
