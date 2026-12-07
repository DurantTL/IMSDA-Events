import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { publicExploreLinks } from "@/components/public-explore-nav";
import { SharedTopBar } from "@/components/shared-top-bar";

/** The shared top bar (three headers instead of seven, Dec 7, 2026): public site, sign-in and registration pages. */
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

describe("SharedTopBar", () => {
  const html = renderToStaticMarkup(createElement(SharedTopBar, {
    brand: createElement("a", { href: "/" }, "Logo"),
    brandAddon: createElement("span", null, "Pill"),
    links: publicExploreLinks("events", "location"),
    help: createElement("button", { type: "button" }, "Help"),
    account: createElement("a", { href: "/sign-in" }, "Sign in"),
  }));

  it("puts the logo and pill first, then the tabs, Help and the account link, in one banner", () => {
    expect(html.startsWith('<header class="')).toBe(true);
    expect(html).toContain('data-shared-top-bar=""');
    expect(html.indexOf("Logo")).toBeLessThan(html.indexOf("Pill"));
    expect(html.indexOf("Pill")).toBeLessThan(html.indexOf('aria-label="Explore"'));
    expect(html).toContain('<a aria-current="location" href="/events">Events</a>');
    expect(html).toContain('<a href="/calendar">Calendar</a>');
    expect(html).toContain('<a href="/clubs">Club ministry</a>');
    expect(html).not.toContain(">Home<");
  });

  it("keeps the markup order equal to the screen order: logo, tabs, Help, Menu, then the panel", () => {
    const at = (needle: string) => html.indexOf(needle);
    expect(at("Skip to main content")).toBeLessThan(at("Logo"));
    expect(at("Logo")).toBeLessThan(at('aria-label="Explore"'));
    expect(at('aria-label="Explore"')).toBeLessThan(at(">Help<"));
    expect(at(">Help<")).toBeLessThan(at("<span>Menu</span>"));
    expect(at("<span>Menu</span>")).toBeLessThan(at('data-open="false"'));
    expect(at('data-open="false"')).toBeLessThan(at("Sign in"));
  });

  it("puts the account link and a second copy of the tabs in the Menu panel, and Help outside it", () => {
    const panel = /<div class="[^"]*" data-open="false" id="([^"]+)">([\s\S]*?)<\/div><span id="main-content"/.exec(html);
    expect(panel).not.toBeNull();
    expect(panel![2]).toContain('aria-label="Explore"');
    expect(panel![2]).toContain("Sign in");
    expect(panel![2]).not.toContain("Help");
    expect(html).toContain(`aria-controls="${panel![1]}"`);
    expect(html).toMatch(/aria-expanded="false"[^>]*type="button"><svg[^>]*aria-hidden="true"[\s\S]*<span>Menu<\/span>/);
  });

  it("starts with a skip link to an anchor that exists, and leaves the account out when there is none", () => {
    expect(html).toContain('<a class="skip-link');
    expect(html).toContain('href="#main-content">Skip to main content</a>');
    expect(html).toContain('id="main-content"');
    const noAccount = renderToStaticMarkup(createElement(SharedTopBar, { brand: createElement("a", { href: "/" }, "Logo"), links: publicExploreLinks("events") }));
    expect(noAccount).not.toContain("Sign in");
  });

  it("shows no Menu button when there is nothing to put in the panel", () => {
    const bare = renderToStaticMarkup(createElement(SharedTopBar, { brand: createElement("a", { href: "/" }, "Logo") }));
    expect(bare).not.toContain("Menu");
    expect(bare).not.toContain("<nav");
  });
});

describe("the pages on the shared bar", () => {
  const publicPages = [
    "components/public-home-page.tsx",
    "app/(public)/calendar/page.tsx",
    "app/(public)/clubs/page.tsx",
    "app/(public)/events/page.tsx",
    "components/public-event-landing-view.tsx",
    "components/public-club-forms-view.tsx",
  ];
  it("draw the bar and no header of their own", () => {
    for (const file of publicPages) {
      const source = read(file);
      expect(source, file).toContain("<PublicSiteBar");
      expect(source, file).not.toContain("public-registration-header");
    }
  });

  it("leave out the account button and the card's own logo and Forms help on the sign-in family", () => {
    for (const file of ["app/sign-in/page.tsx", "app/forgot-password/page.tsx", "app/reset-password/page.tsx", "app/(public)/account/sign-in/code/page.tsx", "app/(public)/account/sign-up/page.tsx", "app/(public)/verify/page.tsx", "app/(public)/recover-registration/page.tsx", "app/(public)/unsubscribe/[token]/page.tsx"]) {
      const source = read(file);
      expect(source, file).toContain("<PublicSiteBar hideAccount />");
      expect(source, file).not.toContain("auth-brand");
      expect(source, file).not.toContain("<FormsHelp");
    }
  });

  it("put the bar above the card on sign-in, forgot-password and reset-password, keeping Back to events", () => {
    for (const file of ["app/sign-in/page.tsx", "app/forgot-password/page.tsx", "app/reset-password/page.tsx"]) {
      const source = read(file);
      expect(source.indexOf("<PublicSiteBar"), file).toBeGreaterThan(-1);
      expect(source.indexOf("<PublicSiteBar"), file).toBeLessThan(source.indexOf('<main className="auth-page">'));
      expect(source, file).toContain("<BackToEventsLink />");
    }
  });

  it("put the bar and the pill on the registration form, hidden in the embed", () => {
    const form = read("components/public-registration-form.tsx");
    expect(form).toContain("<SharedTopBar");
    expect(form).toContain("Secure event registration");
    expect(read("app/globals.css")).toContain(".public-registration-embed [data-shared-top-bar]");
    for (const file of ["app/(public)/register/[eventSlug]/[formSlug]/page.tsx", "app/(public)/register/finish/[token]/page.tsx"]) {
      expect(read(file), file).toContain("topBarSlots={publicTopBarSlots()}");
    }
  });
});
