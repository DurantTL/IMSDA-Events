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
    expect(text).toContain("--\n\nFrom <us>");
  });

  it("writes the footer inputs into both the html and the text", () => {
    const out = renderBlockEmail(parse([{ id: "m", type: "message", markdown: "Hi" }]), {
      ...ctx,
      headerName: "Camp Team",
      organizationName: "Example Conference",
      whyLine: "You got this because you joined the camp list.",
      helpLine: "Questions? Email help@example.org.",
      unsubscribeUrl: "https://example.org/unsubscribe?t=1&u=2",
    });
    for (const part of [out.html, out.text]) expect(part).toContain("You got this because you joined the camp list.");
    expect(out.html).toContain('href="https://example.org/unsubscribe?t=1&amp;u=2"');
    expect(out.text).toContain("https://example.org/unsubscribe?t=1&u=2");
    expect(out.text).toContain("Sent by Camp Team");
    expect(out.text).toContain("Questions? Email help@example.org.");
  });

  it("drops an image whose address is not absolute https", () => {
    const relative = { ...ctx, resolveImageUrl: () => "/uploads/a1.png" };
    const out = renderBlockEmail(parse([{ id: "b", type: "banner", assetId: "a1", alt: "x", linkUrl: "https://example.org" }]), relative);
    expect(out.html).not.toContain("<img");
    expect(out.text).not.toContain("[x]");
  });

  it("writes a linked banner's address in the text", () => {
    const out = renderBlockEmail(parse([{ id: "b", type: "banner", assetId: "a1", alt: "Camp", linkUrl: "https://example.org/camp" }]), ctx);
    expect(out.text).toContain("[Camp] (https://example.org/camp)");
  });

  it("writes no empty heading, and only the first header is an h1", () => {
    const blank = renderBlockEmail(parse([{ id: "h0", type: "header", title: "  " }]), ctx);
    expect(blank.html).not.toMatch(/<h1[^>]*>\s*<\/h1>/);
    const two = renderBlockEmail(parse([{ id: "h0", type: "header", title: " " }, { id: "h1", type: "header", title: "One" }, { id: "h2", type: "header", title: "Two" }]), ctx);
    expect(two.html.match(/<h1\b/g)).toHaveLength(1);
    expect(two.html).toMatch(/<h1[^>]*>One<\/h1>/);
    expect(two.html).toMatch(/<h2[^>]*>Two<\/h2>/);
  });
});
