import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { newBlock } from "@/modules/content-blocks/block-catalog";
import { EventContentBlocks } from "@/components/event-content-blocks";
import { SharedBlocks } from "@/components/shared-blocks";
import { hasVisibleContent, readSharedBlocks, webImageSrc, webLinkHref } from "@/modules/content-blocks/web-render";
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

describe("shared blocks look and edge cases (#2190 fix round)", () => {
  const css = readFileSync(path.join(__dirname, "../components/shared-blocks.module.css"), "utf8");
  const globals = readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");

  it("keeps the button label readable: it out-ranks the page link colour and has an ink token for light and dark", () => {
    const button = css.match(/(^|\n)([^\n{]*\.button)\s*\{([^}]*)\}/);
    expect(button?.[2].trim()).toBe(".root .button");
    expect(button?.[3]).toMatch(/color:\s*var\(--block-accent-ink\)/);
    expect(button?.[3]).toMatch(/background:\s*var\(--block-accent/);
    expect(globals.match(/--block-accent-ink:/g)).toHaveLength(3);
    expect(globals).toMatch(/:root \{[^}]*--block-accent:\s*#003b5c;[^}]*--block-accent-ink:\s*#ffffff;/);
    expect(globals.match(/--block-accent-ink:\s*#0b1a22;/g)).toHaveLength(2);
  });

  it("keeps the page's list padding and link colour off the gallery, events and button", () => {
    for (const selector of [".root .gallery", ".root .events", ".root .button"]) {
      expect(css, selector).toContain(`${selector} {`);
    }
    expect(css).not.toMatch(/(^|\n)\.(gallery|events|button) \{/);
  });

  it("starts a new button empty and draws nothing for an empty or label-less button", () => {
    expect(newBlock("button", new Set())).toMatchObject({ label: "", url: "" });
    expect(html({ schemaVersion: 1, blocks: [{ id: "b", type: "button", label: "", url: "https://example.org" }] })).not.toContain("<a");
  });

  it("decides what is visible from real text, the same way for the page and the save", () => {
    const empty = { schemaVersion: 1 as const, blocks: [{ id: "h", type: "header" as const, title: "  " }, { id: "m", type: "message" as const, markdown: "" }, { id: "e", type: "eventList" as const, items: [{ title: "", dateText: "Oct 3" }] }] };
    expect(hasVisibleContent(empty)).toBe(false);
    expect(hasVisibleContent({ ...empty, blocks: [...empty.blocks, { id: "f", type: "footer" as const, text: "Hi" }] })).toBe(true);
    expect(eventContentSectionInputSchema.safeParse({ kind: "SHARED_BLOCKS", title: "More", data: empty }).success).toBe(false);
    expect(eventContentSectionInputSchema.safeParse({ kind: "SHARED_BLOCKS", title: "More", data: { ...empty, blocks: [...empty.blocks, { id: "f", type: "footer", text: "Hi" }] } }).success).toBe(true);
    const section = { id: "s", kind: "SHARED_BLOCKS" as const, title: "More", body: "", placement: "PUBLIC_PAGE" as const, data: empty };
    expect(renderToStaticMarkup(createElement(EventContentBlocks, { sections: [section], placement: "page", assetUrl }))).toBe("");
  });

  it("draws no empty strong for an untitled event", () => {
    const out = html({ schemaVersion: 1, blocks: [{ id: "e", type: "eventList", items: [{ title: "", dateText: "Oct 3" }, { title: "Rally", dateText: "" }] }] });
    expect(out).not.toContain("<strong></strong>");
    expect(out).not.toContain("Oct 3");
    expect(out.match(/<li/g)).toHaveLength(1);
  });

  it("names a linked banner that has no description", () => {
    const out = html({ schemaVersion: 1, blocks: [{ id: "b", type: "banner", assetId: "img_1", alt: "", linkUrl: "https://example.org" }] });
    expect(out).toContain('alt="Banner image (opens a link)"');
    const plain = html({ schemaVersion: 1, blocks: [{ id: "b", type: "banner", assetId: "img_1", alt: "" }] });
    expect(plain).toContain('alt=""');
  });
});
