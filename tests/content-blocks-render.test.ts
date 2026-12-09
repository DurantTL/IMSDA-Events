import { describe, expect, it } from "vitest";
import { blockDocumentSchema, renderBlockEmail, type BlockDocument } from "@/modules/content-blocks";

const ctx = {
  subject: "June <news> & more",
  preheader: "A <b>peek</b>",
  resolveImageUrl: (id: string) => (id === "missing" ? null : `https://cdn.example.org/${id}.png`),
};
const parse = (blocks: unknown[]): BlockDocument => blockDocumentSchema.parse({ schemaVersion: 1, blocks });

describe("renderBlockEmail", () => {
  const doc = parse([
    { id: "h", type: "header", title: "Hello <script>alert(1)</script>" },
    { id: "b", type: "banner", assetId: "a1", alt: "A \"quoted\" <alt>" },
    { id: "m", type: "message", markdown: "Hi **there** <img src=x onerror=alert(1)> [site](https://example.org) [bad](javascript:alert(1))\n\n- one\n- two" },
    { id: "g", type: "gallery", images: [{ assetId: "a2", alt: "Two" }, { assetId: "a3", alt: "Three" }] },
    { id: "sc", type: "scripture", text: "Be still & know", reference: "Psalm 46:10" },
    { id: "e", type: "eventList", heading: "Soon", items: [{ title: "Rally", dateText: "June 5", url: "https://example.org/r" }] },
    { id: "bt", type: "button", label: "Register <now>", url: "https://example.org/register?a=1&b=2" },
    { id: "d", type: "divider" },
    { id: "sp", type: "spacer", size: "large" },
    { id: "f", type: "footer", text: "From <us>" },
  ]);
  const { html, text } = renderBlockEmail(doc, ctx);

  it("escapes authored text and never writes script, iframe or event attributes", () => {
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<iframe/i);
    expect(html).not.toMatch(/<[^>]*\son\w+\s*=/i);
    expect(html).not.toContain("javascript:");
    expect(html).toContain("Hello &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("June &lt;news&gt; &amp; more");
    expect(html).toContain("Register &lt;now&gt;");
    expect(html).toContain("a=1&amp;b=2");
  });

  it("uses table layout, a 600px column and resolved image addresses", () => {
    expect(html).toContain("max-width:600px");
    expect(html).toContain('<table role="presentation"');
    expect(html).toContain('src="https://cdn.example.org/a1.png"');
    expect(html).toContain('alt="A &quot;quoted&quot; &lt;alt&gt;"');
    expect(html).toContain('<a href="https://example.org"');
  });

  it("leaves out an image it cannot resolve", () => {
    const out = renderBlockEmail(parse([{ id: "b", type: "banner", assetId: "missing", alt: "x" }]), ctx);
    expect(out.html).not.toContain("<img src=\"https://cdn");
    expect(out.html).not.toContain("missing");
  });

  it("builds a plain-text version from the same blocks", () => {
    expect(text).toContain("Hello <script>alert(1)</script>");
    expect(text).toContain("site (https://example.org)");
    expect(text).toContain("- one\n- two");
    expect(text).toContain('"Be still & know" - Psalm 46:10');
    expect(text).toContain("Register <now>: https://example.org/register?a=1&b=2");
    expect(text).toContain("[A \"quoted\" <alt>]");
    expect(text).not.toMatch(/\*\*|<strong>/);
    expect(text.endsWith("--\n\nFrom <us>")).toBe(true);
  });
});
