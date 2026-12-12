import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { EventContentBlocks } from "@/components/event-content-blocks";
import { SharedBlocks } from "@/components/shared-blocks";
import { readSharedBlocks, webImageSrc, webLinkHref } from "@/modules/content-blocks/web-render";
import {
  blockAssetIds,
  canPlaceOnRegistrationForm,
  eventContentSectionInputSchema,
  parseBlockData,
} from "@/modules/events/content-schemas";

const assetUrl = (id: string) => `/api/public/events/synthetic-event/assets/${encodeURIComponent(id)}`;

const doc = {
  schemaVersion: 1,
  blocks: [
    { id: "h", type: "header", title: "Welcome <b>friends</b>", subtitle: "Fall weekend" },
    { id: "m", type: "message", markdown: "## Hello\n\nSome **bold** and [a link](https://example.org).\n\n<script>alert(1)</script>" },
    { id: "s", type: "story", heading: "Our story", markdown: "Text", image: { assetId: "img_1", alt: "Chapel" } },
    { id: "g", type: "gallery", images: [{ assetId: "img_2", alt: "A" }, { assetId: "img_3", alt: "B" }] },
    { id: "sc", type: "scripture", text: "The Lord is my shepherd.", reference: "Psalm 23:1" },
    { id: "e", type: "eventList", heading: "Next up", items: [{ title: "Rally", dateText: "Oct 3", url: "https://example.org/rally" }, { title: "Plain", dateText: "Oct 4" }] },
    { id: "b", type: "button", label: "Register", url: "https://example.org/register" },
    { id: "d", type: "divider" },
    { id: "sp", type: "spacer", size: "large" },
    { id: "f", type: "footer", text: "Small print" },
  ],
};

function html(data: unknown) {
  const parsed = readSharedBlocks(data);
  if (!parsed) throw new Error("document did not parse");
  return renderToStaticMarkup(createElement(SharedBlocks, { document: parsed, assetUrl }));
}

describe("shared blocks on the event web page (#2190)", () => {
  it("draws every block type from validated values", () => {
    const out = html(doc);
    expect(out).toContain("<h3>Welcome &lt;b&gt;friends&lt;/b&gt;</h3>");
    expect(out).toContain("Fall weekend");
    expect(out).toContain("<strong>bold</strong>");
    expect(out).toContain('href="https://example.org/register"');
    expect(out).toContain("Psalm 23:1");
    expect(out).toContain("Rally");
    expect(out).toContain('src="/api/public/events/synthetic-event/assets/img_1"');
    expect(out).toContain('alt="Chapel"');
    expect(out).toContain("Small print");
    expect(out.match(/<img /g)).toHaveLength(3);
    expect(out).toContain("<hr");
  });

  it("escapes text and never writes raw HTML", () => {
    const out = html(doc);
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<b>friends");
    expect(out).toContain("&lt;script&gt;");
  });

  it("refuses links that are not http, https, mailto or tel", () => {
    expect(readSharedBlocks({ schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "x", url: "javascript:alert(1)" }] })).toBeNull();
    expect(readSharedBlocks({ schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "x", url: "data:text/html,hi" }] })).toBeNull();
    expect(webLinkHref("javascript:alert(1)")).toBeNull();
    expect(webLinkHref("https://example.org")).toBe("https://example.org");
    expect(webLinkHref("tel:+15155550100")).toBe("tel:+15155550100");
    expect(webLinkHref("mailto:office@example.org")).toBe("mailto:office@example.org");
    const out = html({ schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "Call", url: "tel:+15155550100" }] });
    expect(out).toContain('href="tel:+15155550100"');
    expect(out).not.toContain("noopener");
    expect(html({ schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "Go", url: "https://example.org" }] })).toContain('rel="noopener noreferrer"');
  });

  it("draws images only from asset ids with a usable address", () => {
    expect(webImageSrc(() => "javascript:alert(1)", "x")).toBeNull();
    expect(webImageSrc(() => "//evil.example/x.png", "x")).toBeNull();
    expect(webImageSrc(() => "http://example.org/x.png", "x")).toBeNull();
    expect(webImageSrc(() => "", "x")).toBeNull();
    expect(webImageSrc(() => "/api/x", "x")).toBe("/api/x");
    const out = renderToStaticMarkup(createElement(SharedBlocks, {
      document: readSharedBlocks({ schemaVersion: 1, blocks: [{ id: "b", type: "banner", assetId: "img_1", alt: "A" }] })!,
      assetUrl: () => "",
    }));
    expect(out).not.toContain("<img");
    expect(readSharedBlocks({ schemaVersion: 1, blocks: [{ id: "b", type: "banner", assetId: "https://evil.example/x.png", alt: "A" }] })).toBeNull();
  });

  it("hides a malformed or extra-key document instead of breaking", () => {
    expect(readSharedBlocks({})).toBeNull();
    expect(readSharedBlocks({ schemaVersion: 1, blocks: [{ id: "x", type: "message", markdown: "a", onclick: "x" }] })).toBeNull();
    expect(readSharedBlocks({ schemaVersion: 1, blocks: [{ id: "x", type: "html", markdown: "<p>" }] })).toBeNull();
  });

  describe("as an event page section", () => {
    const section = { id: "sec1", kind: "SHARED_BLOCKS" as const, title: "More about us", body: "", placement: "PUBLIC_PAGE" as const, data: doc };
    const draw = (sections: Parameters<typeof EventContentBlocks>[0]["sections"], placement: "page" | "registration" = "page") =>
      renderToStaticMarkup(createElement(EventContentBlocks, { sections, placement, assetUrl }));

    it("shows under the section heading on the public page", () => {
      const out = draw([section]);
      expect(out).toContain("<h2");
      expect(out).toContain("More about us");
      expect(out).toContain("event-block-shared-blocks");
      expect(out).toContain("Our story");
    });

    it("is off by default: no section means no output, and other sections draw the same with or without it", () => {
      const faq = { id: "f1", kind: "FAQ" as const, title: "Questions", body: "", placement: "PUBLIC_PAGE" as const, data: { entries: [{ question: "Where?", answer: "Here." }] } };
      expect(draw([])).toBe("");
      expect(draw([faq])).toBe(draw([faq, { ...section, data: { schemaVersion: 1, blocks: [] } }]));
      expect(draw([faq])).toBe(draw([faq, { ...section, data: {} }]));
    });

    it("never shows on the registration form", () => {
      expect(canPlaceOnRegistrationForm("SHARED_BLOCKS")).toBe(false);
      expect(draw([{ ...section, placement: "BOTH" }], "registration")).toBe("");
      expect(eventContentSectionInputSchema.safeParse({ kind: "SHARED_BLOCKS", title: "More", placement: "BOTH", data: doc }).success).toBe(false);
    });

    it("saves only a valid document and links its images", () => {
      expect(eventContentSectionInputSchema.safeParse({ kind: "SHARED_BLOCKS", title: "More", data: doc }).success).toBe(true);
      const bad = eventContentSectionInputSchema.safeParse({ kind: "SHARED_BLOCKS", title: "More", data: { schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "x", url: "javascript:1" }] } });
      expect(bad.success).toBe(false);
      const empty = eventContentSectionInputSchema.safeParse({ kind: "SHARED_BLOCKS", title: "More", data: { schemaVersion: 1, blocks: [] } });
      expect(empty.success).toBe(false);
      expect(blockAssetIds("SHARED_BLOCKS", doc)).toEqual(["img_1", "img_2", "img_3"]);
      expect(parseBlockData("SHARED_BLOCKS", { schemaVersion: 1, blocks: [], extra: 1 })).toBeNull();
    });
  });
});
