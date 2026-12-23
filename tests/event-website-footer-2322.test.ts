import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** The event website's footer (#2322). Synthetic data only. */

vi.mock("server-only", () => ({}));

import { EventWebsiteFooter } from "@/components/event-website-footer";
import { defaultHubContent } from "@/modules/site-content/hub-content-domain";

type Props = Parameters<typeof EventWebsiteFooter>[0];

describe("event website footer", () => {
  const html = renderToStaticMarkup(createElement(EventWebsiteFooter, {
    event: { name: "Public Retreat", dateLabel: "August 14 – 16, 2027", location: "Fictitious Center", supportContact: "events@example.test" } as Props["event"],
    detailsUrl: "https://example.org/details",
    links: [{ label: "Meals", href: "/meals", external: false }],
    register: { label: "Register", href: "#registration-options" },
    contact: { label: "Contact the office", href: "https://example.org/contact" },
    hubContent: defaultHubContent(),
  }));

  it("names the event, its dates and place", () => {
    expect(html).toContain("<footer");
    for (const text of ["Public Retreat", "August 14 – 16, 2027", "Fictitious Center", "events@example.test", "Hebrews 10:25"]) expect(html).toContain(text);
  });

  it("links the menu, Register, contact, full details and all events", () => {
    for (const href of ["/meals", "#registration-options", "https://example.org/contact", "https://example.org/details", "/events"]) expect(html).toContain(`href="${href}"`);
  });
});
