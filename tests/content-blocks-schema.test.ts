import { describe, expect, it } from "vitest";
import { blockDocumentSchema, isAllowedBlockLink, MAX_BLOCKS } from "@/modules/content-blocks";

const doc = (blocks: unknown[]) => ({ schemaVersion: 1, blocks });
const message = (id = "m1", markdown = "Hello **friends**") => ({ id, type: "message", markdown });

describe("block document schema", () => {
  it("accepts every block kind", () => {
    const result = blockDocumentSchema.safeParse(doc([
      { id: "h", type: "header", title: "Camp Meeting", subtitle: "June" },
      { id: "b", type: "banner", assetId: "asset_1", alt: "Pines", linkUrl: "https://example.org/camp" },
      message(),
      { id: "s", type: "story", heading: "Hi", markdown: "Text", image: { assetId: "a2", alt: "Kids" } },
      { id: "g", type: "gallery", images: [{ assetId: "a3", alt: "One" }, { assetId: "a4", alt: "Two" }] },
      { id: "sc", type: "scripture", text: "Be still.", reference: "Psalm 46:10" },
      { id: "e", type: "eventList", items: [{ title: "Rally", dateText: "June 5", url: "mailto:info@example.org" }] },
      { id: "bt", type: "button", label: "Register", url: "https://example.org/register" },
      { id: "d", type: "divider" },
      { id: "sp", type: "spacer" },
      { id: "f", type: "footer", text: "Thanks" },
    ]));
    expect(result.success).toBe(true);
  });

  it("rejects javascript:, data: and other unsafe links", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", "ftp://example.org", "//example.org", "https://a.org/\"onclick=1", "https://a.org/ x"]) {
      expect(blockDocumentSchema.safeParse(doc([{ id: "b", type: "button", label: "Go", url }])).success, url).toBe(false);
    }
    expect(blockDocumentSchema.safeParse(doc([{ id: "b", type: "button", label: "Go", url: "tel:+15155550100" }])).success).toBe(true);
  });

  it("rejects image URLs in place of asset ids", () => {
    expect(blockDocumentSchema.safeParse(doc([{ id: "b", type: "banner", assetId: "https://evil.example/x.png", alt: "x" }])).success).toBe(false);
  });

  it("rejects unknown keys, unknown types and a wrong version", () => {
    expect(blockDocumentSchema.safeParse(doc([{ ...message(), html: "<b>x</b>" }])).success).toBe(false);
    expect(blockDocumentSchema.safeParse({ ...doc([]), extra: 1 }).success).toBe(false);
    expect(blockDocumentSchema.safeParse(doc([{ id: "x", type: "script", src: "x" }])).success).toBe(false);
    expect(blockDocumentSchema.safeParse({ schemaVersion: 2, blocks: [] }).success).toBe(false);
  });

  it("limits gallery size, block count, text length and duplicate ids", () => {
    const img = (n: number) => ({ assetId: `a${n}`, alt: "x" });
    expect(blockDocumentSchema.safeParse(doc([{ id: "g", type: "gallery", images: [img(1)] }])).success).toBe(false);
    expect(blockDocumentSchema.safeParse(doc([{ id: "g", type: "gallery", images: [1, 2, 3, 4, 5, 6, 7].map(img) }])).success).toBe(false);
    expect(blockDocumentSchema.safeParse(doc(Array.from({ length: MAX_BLOCKS + 1 }, (_, i) => message(`m${i}`)))).success).toBe(false);
    expect(blockDocumentSchema.safeParse(doc(Array.from({ length: MAX_BLOCKS }, (_, i) => message(`m${i}`)))).success).toBe(true);
    expect(blockDocumentSchema.safeParse(doc([message("m1", "x".repeat(5001))])).success).toBe(false);
    expect(blockDocumentSchema.safeParse(doc([message("same"), message("same")])).success).toBe(false);
  });

  it("rejects links with control characters", () => {
    expect(isAllowedBlockLink("https://example.org/a")).toBe(true);
    expect(isAllowedBlockLink("https://example.org/a\nb")).toBe(false);
    expect(isAllowedBlockLink("https://example.org/a\u0000b")).toBe(false);
    expect(isAllowedBlockLink("https://example.org/a\u007fb")).toBe(false);
  });
});
