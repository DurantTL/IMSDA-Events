import { describe, expect, it } from "vitest";
import { blockDocumentSchema, checkBlockDocument, type BlockDocument } from "@/modules/content-blocks";

const opts = { subject: "Camp news", resolveImageUrl: (id: string) => (id === "gone" ? null : `https://cdn.example.org/${id}.png`) };
const parse = (blocks: unknown[]): BlockDocument => blockDocumentSchema.parse({ schemaVersion: 1, blocks });
const check = (blocks: unknown[], o = opts) => checkBlockDocument(parse(blocks), o);
const msg = { id: "m", type: "message", markdown: "Hello" };

describe("checkBlockDocument", () => {
  it("passes a clean email", () => {
    expect(check([msg, { id: "b", type: "button", label: "Go", url: "https://example.org" }])).toEqual([]);
  });

  it("errors on a document with no blocks", () => {
    expect(check([])).toEqual([expect.objectContaining({ level: "error", message: expect.stringContaining("no blocks") })]);
  });

  it("errors on missing alt text for banner, story and gallery images", () => {
    const issues = check([
      { id: "b", type: "banner", assetId: "a1", alt: " " },
      { id: "s", type: "story", heading: "H", markdown: "T", image: { assetId: "a2", alt: "" } },
      { id: "g", type: "gallery", images: [{ assetId: "a3", alt: "ok" }, { assetId: "a4", alt: "" }] },
    ]).filter((issue) => issue.level === "error");
    expect(issues.map((issue) => issue.blockId)).toEqual(["b", "s", "g"]);
    expect(issues.every((issue) => /alt text/.test(issue.message))).toBe(true);
  });

  it("errors on an image that cannot be found", () => {
    expect(check([{ id: "b", type: "banner", assetId: "gone", alt: "x" }])).toEqual([
      expect.objectContaining({ level: "error", blockId: "b", message: expect.stringContaining("could not be found") }),
    ]);
  });

  it("errors on a button with no text and warns on an empty message", () => {
    const issues = check([{ id: "m", type: "message", markdown: "  " }, { id: "b", type: "button", label: "", url: "https://example.org" }]);
    expect(issues).toContainEqual(expect.objectContaining({ level: "warning", blockId: "m" }));
    expect(issues).toContainEqual(expect.objectContaining({ level: "error", blockId: "b", message: expect.stringContaining("no text") }));
  });

  it("warns on a subject over 60 characters and errors on a blank subject", () => {
    expect(check([msg], { ...opts, subject: "x".repeat(61) })).toContainEqual(expect.objectContaining({ level: "warning", message: expect.stringContaining("61 characters") }));
    expect(check([msg], { ...opts, subject: "x".repeat(60) })).toEqual([]);
    expect(check([msg], { ...opts, subject: " " })).toContainEqual(expect.objectContaining({ level: "error" }));
  });

  it("warns on http links, in buttons and in text", () => {
    const issues = check([{ id: "b", type: "button", label: "Go", url: "http://example.org" }, { id: "m", type: "message", markdown: "[a](http://example.org)" }]);
    expect(issues.filter((issue) => issue.level === "warning").map((issue) => issue.blockId)).toEqual(["b", "m"]);
  });

  it("warns when the rendered email is over 100 KB", () => {
    const big = Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, type: "message", markdown: "word ".repeat(900) }));
    expect(check(big)).toContainEqual(expect.objectContaining({ level: "warning", message: expect.stringContaining("100 KB") }));
  });

  it("suggests a scripture reference", () => {
    expect(check([msg, { id: "s", type: "scripture", text: "Be still", reference: "" }])).toContainEqual(expect.objectContaining({ level: "suggestion", blockId: "s" }));
  });

  it("errors on an image the renderer would drop (not an absolute https address)", () => {
    const relative = { ...opts, resolveImageUrl: () => "/uploads/a1.png" };
    const issues = check([
      { id: "b", type: "banner", assetId: "a1", alt: "x" },
      { id: "s", type: "story", heading: "H", markdown: "T", image: { assetId: "a2", alt: "x" } },
      { id: "g", type: "gallery", images: [{ assetId: "a3", alt: "x" }, { assetId: "a4", alt: "x" }] },
    ], relative).filter((issue) => issue.level === "error");
    expect(issues.map((issue) => issue.blockId)).toEqual(["b", "s", "g", "g"]);
  });

  it("warns on links in text that the page reader would drop", () => {
    const warn = (markdown: string) => check([{ id: "m", type: "message", markdown }]).filter((issue) => issue.level === "warning");
    expect(warn("[call](tel:+15155550100)")).toHaveLength(1);
    expect(warn("[mail](mailto:a@example.org?subject=Hi)")).toHaveLength(1);
    expect(warn("[mail](mailto:a@example.org) [site](https://example.org)")).toEqual([]);
  });

  it("warns when a button label or link text is a web address", () => {
    const issues = check([
      { id: "b", type: "button", label: "https://example.org", url: "https://example.org" },
      { id: "m", type: "message", markdown: "[www.example.org](https://example.org)" },
      { id: "e", type: "eventList", items: [{ title: "https://example.org/r", dateText: "June 5", url: "https://example.org/r" }] },
    ]);
    expect(issues.filter((issue) => /web address/.test(issue.message)).map((issue) => issue.blockId)).toEqual(["b", "e", "m"]);
  });
});
