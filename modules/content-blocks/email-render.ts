/**
 * Renders a block document as an email (slice 1 of the shared block builder). Pure: no database, no network. Image
 * asset ids are turned into absolute addresses by a function the caller supplies, so a missing or unapproved image is
 * left out rather than guessed.
 *
 * The page shell (header bar, card, dark-mode palette, preheader, footer) is the shared email layout, so a block email
 * looks like every other email the site sends. The blocks themselves are table-based with inline styles, written here.
 * Every value is escaped with `escapeHtml`; the Markdown a message or story carries is read by the same constrained
 * reader the event pages use, and only its tree is written out, so no authored text can become a tag or an attribute.
 */

import { escapeHtml } from "@/modules/communications/email-html";
import { DEFAULT_EMAIL_LAYOUT_SETTINGS, emailHelpLine } from "@/modules/communications/email-layout-domain";
import { EMAIL_PALETTE, emailPlainTextFooter, renderEmailLayoutDocument } from "@/modules/communications/email-layout";
import {
  parseMarkdown,
  type MarkdownBlock,
  type MarkdownInline,
} from "@/modules/events/content-markdown";
import { isAllowedBlockLink, type Block, type BlockDocument, type BlockImage } from "@/modules/content-blocks/schema";

export type BlockEmailContext = {
  /** Resolves an image asset id to an absolute http(s) address, or null when there is none. */
  resolveImageUrl: (assetId: string) => string | null;
  /** Plain text: the email's subject, used as the document title. */
  subject: string;
  /** Plain text: the inbox preview line. */
  preheader?: string | null;
  /** Plain text: the header bar name. Defaults to the platform name. */
  headerName?: string;
  /** Footer inputs, passed to the shared email layout. Absent, the layout's defaults are used. */
  organizationName?: string;
  /** "Why you got this". */
  whyLine?: string | null;
  /** The help sentence. Undefined takes the platform default; null leaves it out. */
  helpLine?: string | null;
  /** The unsubscribe page; only an http(s) address is used. */
  unsubscribeUrl?: string | null;
  /** The site's public calendar, as an absolute address. */
  calendarUrl?: string | null;
};

export type BlockEmailOutput = { html: string; text: string };

const P = EMAIL_PALETTE.light;
const FONT = "'Segoe UI', Arial, Helvetica, sans-serif";
const CONTENT_WIDTH = 544;
const SPACER_HEIGHT = { small: 12, medium: 24, large: 40 } as const;

/** The address an image is written with, or null when the renderer would leave it out (not an absolute https address). */
export function resolveEmailImageUrl(ctx: Pick<BlockEmailContext, "resolveImageUrl">, assetId: string) {
  const url = ctx.resolveImageUrl(assetId)?.trim() ?? "";
  return /^https:\/\/[^\s<>"'`\\]+$/i.test(url) ? url : null;
}

function safeHref(value: string) {
  return isAllowedBlockLink(value) ? escapeHtml(value.trim()) : null;
}

function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

// ---- Markdown tree to HTML and text ------------------------------------------------------------------------------

function inlineHtml(nodes: MarkdownInline[]): string {
  return nodes.map((node) => {
    if (node.type === "text") return escapeHtml(node.text);
    if (node.type === "strong") return `<strong>${inlineHtml(node.children)}</strong>`;
    if (node.type === "em") return `<em>${inlineHtml(node.children)}</em>`;
    const href = safeHref(node.href);
    const inner = inlineHtml(node.children);
    return href ? `<a href="${href}" class="em-link" style="color:${P.link};text-decoration:underline;">${inner}</a>` : inner;
  }).join("");
}

function inlineText(nodes: MarkdownInline[]): string {
  return nodes.map((node) => {
    if (node.type === "text") return node.text;
    if (node.type === "link") {
      const label = inlineText(node.children);
      return label === node.href ? label : `${label} (${node.href})`;
    }
    return inlineText(node.children);
  }).join("");
}

const PARAGRAPH_STYLE = `margin:0 0 14px;font-family:${FONT};font-size:16px;line-height:1.6;color:${P.ink};`;

function markdownHtml(source: string, headingLevel: "h2" | "h3" = "h2"): string {
  return parseMarkdown(source).map((block: MarkdownBlock) => {
    if (block.type === "heading") {
      const tag = block.level === 2 ? headingLevel : "h3";
      return `<${tag} class="em-head" style="margin:0 0 10px;font-family:${FONT};font-size:${tag === "h2" ? 20 : 17}px;line-height:1.3;color:${P.head};">${inlineHtml(block.children)}</${tag}>`;
    }
    if (block.type === "paragraph") return `<p class="em-ink" style="${PARAGRAPH_STYLE}">${inlineHtml(block.children)}</p>`;
    const tag = block.type;
    const start = block.type === "ol" && block.start !== 1 ? ` start="${block.start}"` : "";
    const items = block.items.map((item) => `<li style="margin:0 0 6px;">${inlineHtml(item)}</li>`).join("");
    return `<${tag}${start} class="em-ink" style="margin:0 0 14px;padding-left:24px;font-family:${FONT};font-size:16px;line-height:1.6;color:${P.ink};">${items}</${tag}>`;
  }).join("\n");
}

function markdownText(source: string): string {
  return parseMarkdown(source).map((block) => {
    if (block.type === "heading" || block.type === "paragraph") return inlineText(block.children);
    return block.items.map((item, index) => `${block.type === "ol" ? `${block.start + index}.` : "-"} ${inlineText(item)}`).join("\n");
  }).join("\n\n");
}

// ---- Blocks -------------------------------------------------------------------------------------------------------

const row = (inner: string, padding = "0 0 16px") =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:${padding};">${inner}</td></tr></table>`;

function imageHtml(ctx: BlockEmailContext, image: BlockImage, width: number, href?: string | null) {
  const src = resolveEmailImageUrl(ctx, image.assetId);
  if (!src) return "";
  const tag = `<img src="${escapeHtml(src)}" alt="${escapeHtml(oneLine(image.alt))}" width="${width}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;border-radius:8px;" />`;
  return href ? `<a href="${href}">${tag}</a>` : tag;
}

function buttonHtml(label: string, href: string) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${P.btnBg}" class="em-btn" style="background:${P.btnBg};border-radius:8px;"><a href="${href}" style="display:inline-block;padding:14px 26px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:bold;color:${P.btnInk};text-decoration:none;">${escapeHtml(oneLine(label))}</a></td></tr></table>`;
}

function renderBlock(block: Block, ctx: BlockEmailContext, headerTag: "h1" | "h2" = "h1"): { html: string; text: string } {
  switch (block.type) {
    case "header": {
      if (!block.title.trim()) return { html: "", text: "" };
      const subtitle = block.subtitle?.trim();
      return {
        html: row(`<${headerTag} class="em-head" style="margin:0;font-family:${FONT};font-size:${headerTag === "h1" ? 26 : 22}px;line-height:1.25;color:${P.head};">${escapeHtml(oneLine(block.title))}</${headerTag}>${subtitle ? `<p class="em-muted" style="margin:6px 0 0;font-family:${FONT};font-size:16px;line-height:1.5;color:${P.muted};">${escapeHtml(oneLine(subtitle))}</p>` : ""}`),
        text: [block.title.trim(), subtitle].filter(Boolean).join("\n"),
      };
    }
    case "banner": {
      const html = imageHtml(ctx, block, CONTENT_WIDTH, block.linkUrl ? safeHref(block.linkUrl) : null);
      if (!html) return { html: "", text: "" };
      const label = block.alt.trim() ? `[${oneLine(block.alt)}]` : "";
      const link = block.linkUrl && isAllowedBlockLink(block.linkUrl) ? block.linkUrl.trim() : "";
      return { html: row(html), text: label && link ? `${label} (${link})` : label };
    }
    case "message":
      return { html: row(markdownHtml(block.markdown), "0 0 2px"), text: markdownText(block.markdown) };
    case "story": {
      const image = block.image ? imageHtml(ctx, block.image, CONTENT_WIDTH) : "";
      const heading = block.heading.trim()
        ? `<h2 class="em-head" style="margin:0 0 10px;font-family:${FONT};font-size:20px;line-height:1.3;color:${P.head};">${escapeHtml(oneLine(block.heading))}</h2>`
        : "";
      return {
        html: row(`${image ? `<div style="margin:0 0 12px;">${image}</div>` : ""}${heading}${markdownHtml(block.markdown, "h3")}`, "0 0 2px"),
        text: [block.heading.trim(), block.image?.alt.trim() ? `[${oneLine(block.image.alt)}]` : "", markdownText(block.markdown)].filter(Boolean).join("\n\n"),
      };
    }
    case "gallery": {
      const columns = block.images.length % 3 === 0 ? 3 : 2;
      const cellWidth = Math.floor((CONTENT_WIDTH - 8 * (columns - 1)) / columns);
      const rows: string[] = [];
      for (let start = 0; start < block.images.length; start += columns) {
        const cells = block.images.slice(start, start + columns).map((image) =>
          `<td width="${Math.floor(100 / columns)}%" valign="top" style="padding:0 4px 8px;">${imageHtml(ctx, image, cellWidth)}</td>`).join("");
        rows.push(`<tr>${cells}</tr>`);
      }
      return {
        html: row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join("")}</table>`),
        text: block.images.map((image) => (image.alt.trim() ? `[${oneLine(image.alt)}]` : "")).filter(Boolean).join("\n"),
      };
    }
    case "scripture":
      return {
        html: row(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${P.noteBg}" class="em-callout" style="background:${P.noteBg};border-left:4px solid ${P.eyebrow};border-radius:8px;padding:16px 18px;font-family:${FONT};"><p class="em-ink" style="margin:0 0 6px;font-size:17px;line-height:1.6;font-style:italic;color:${P.ink};">${escapeHtml(oneLine(block.text))}</p><p class="em-muted" style="margin:0;font-size:14px;line-height:1.4;font-weight:bold;color:${P.muted};">${escapeHtml(oneLine(block.reference))}</p></td></tr></table>`),
        text: `"${oneLine(block.text)}" - ${oneLine(block.reference)}`,
      };
    case "eventList": {
      const heading = block.heading?.trim();
      const items = block.items.map((item) => {
        const href = item.url ? safeHref(item.url) : null;
        const title = escapeHtml(oneLine(item.title));
        return `<tr><td style="padding:10px 0;border-top:1px solid ${P.line};font-family:${FONT};"><div style="font-size:16px;line-height:1.4;font-weight:bold;color:${P.head};">${href ? `<a href="${href}" class="em-link" style="color:${P.link};text-decoration:underline;">${title}</a>` : title}</div><div class="em-muted" style="font-size:14px;line-height:1.4;color:${P.muted};">${escapeHtml(oneLine(item.dateText))}</div></td></tr>`;
      }).join("");
      return {
        html: row(`${heading ? `<h2 class="em-head" style="margin:0 0 6px;font-family:${FONT};font-size:20px;line-height:1.3;color:${P.head};">${escapeHtml(oneLine(heading))}</h2>` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${items}</table>`),
        text: [heading, ...block.items.map((item) => `- ${oneLine(item.title)}, ${oneLine(item.dateText)}${item.url && isAllowedBlockLink(item.url) ? ` (${item.url.trim()})` : ""}`)].filter(Boolean).join("\n"),
      };
    }
    case "button": {
      const href = safeHref(block.url);
      if (!href || !block.label.trim()) return { html: "", text: "" };
      return { html: row(buttonHtml(block.label, href)), text: `${oneLine(block.label)}: ${block.url.trim()}` };
    }
    case "divider":
      return { html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:4px 0 20px;"><div style="border-top:1px solid ${P.line};font-size:1px;line-height:1px;">&nbsp;</div></td></tr></table>`, text: "----------" };
    case "spacer": {
      const height = SPACER_HEIGHT[block.size];
      return { html: `<div style="height:${height}px;line-height:${height}px;font-size:1px;">&nbsp;</div>`, text: "" };
    }
    case "footer":
      // Written by the layout's footer area, not in the card.
      return { html: "", text: oneLine(block.text) };
  }
}

/**
 * The body of a block email without the page shell: the blocks as an HTML fragment and as plain text, plus the footer
 * block's lines. The outbox stores this and the delivery step wraps it in the shared layout, so a stored message is
 * wrapped exactly once. The footer lines are not in either part; `renderBlockEmail` and the outbox path place them.
 */
export function renderBlockEmailBody(doc: BlockDocument, ctx: BlockEmailContext): { bodyHtml: string; bodyText: string; footerLines: string[] } {
  let sawHeader = false;
  const rendered = doc.blocks.map((block) => {
    const headerTag = block.type === "header" && block.title.trim() && !sawHeader ? "h1" : "h2";
    if (block.type === "header" && block.title.trim()) sawHeader = true;
    return { block, ...renderBlock(block, ctx, headerTag) };
  });
  return {
    bodyHtml: rendered.map((entry) => entry.html).filter(Boolean).join("\n"),
    bodyText: rendered.filter((entry) => entry.block.type !== "footer").map((entry) => entry.text).filter(Boolean).join("\n\n"),
    footerLines: rendered.filter((entry) => entry.block.type === "footer").map((entry) => entry.text).filter(Boolean),
  };
}

/** The email for a block document: a full HTML document and its plain-text part, both from the same blocks. */
export function renderBlockEmail(doc: BlockDocument, ctx: BlockEmailContext): BlockEmailOutput {
  const { bodyHtml, bodyText, footerLines } = renderBlockEmailBody(doc, ctx);
  const headerName = oneLine(ctx.headerName ?? "") || DEFAULT_EMAIL_LAYOUT_SETTINGS.headerName;
  // Resolved here so the HTML footer and the plain-text footer say the same thing.
  const whyLine = ctx.whyLine?.trim() ? oneLine(ctx.whyLine) : `You got this because of something you did on ${headerName}.`;
  const helpLine = ctx.helpLine === undefined
    ? emailHelpLine({ email: DEFAULT_EMAIL_LAYOUT_SETTINGS.helpEmail, phone: DEFAULT_EMAIL_LAYOUT_SETTINGS.helpPhone })
    : ctx.helpLine;
  const unsubscribeUrl = ctx.unsubscribeUrl && /^https?:\/\/[^\s<>"']+$/i.test(ctx.unsubscribeUrl.trim()) ? ctx.unsubscribeUrl.trim() : null;
  const html = renderEmailLayoutDocument({
    title: oneLine(ctx.subject),
    bodyHtml,
    preheader: ctx.preheader ? oneLine(ctx.preheader) : null,
    headerName: ctx.headerName,
    organizationName: ctx.organizationName,
    whyLine,
    helpLine,
    unsubscribeUrl,
    calendarUrl: ctx.calendarUrl,
    footer: footerLines.join(" ") || null,
  });
  const text = [
    ...(bodyText ? [bodyText] : []),
    ...(footerLines.length ? ["--", ...footerLines] : []),
    emailPlainTextFooter({ headerName, whyLine, helpLine, organizationName: ctx.organizationName?.trim() || undefined }, { separator: footerLines.length === 0 }),
    ...(unsubscribeUrl ? [`Unsubscribe or change your email preferences: ${unsubscribeUrl}`] : []),
  ].join("\n\n");
  return { html, text };
}
