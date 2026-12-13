/**
 * What the event web page needs to draw a shared block document (#2190, slice 3). Pure: no database, no React.
 * The component in `components/shared-blocks.tsx` draws; this file decides what is allowed to be drawn.
 *
 * The page reads a stored document back with `readSharedBlocks`, which runs the same strict schema the save used, so a
 * malformed row hides the section instead of breaking the page. Links are http, https, mailto or tel only. An image
 * is an uploaded asset id that the caller turns into an address; an id with no usable address is left out.
 */

import { blockDocumentSchema, isAllowedBlockLink, type Block, type BlockDocument } from "@/modules/content-blocks/schema";

/** The stored document, or null when it is missing or does not pass the schema. */
export function readSharedBlocks(value: unknown): BlockDocument | null {
  const parsed = blockDocumentSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : null;
}

/** An href for a stored link, or null when it is not an allowed link. */
export function webLinkHref(value: string | null | undefined): string | null {
  return value && isAllowedBlockLink(value) ? value.trim() : null;
}

/** Whether a link leaves the site in a new tab (http and https); mailto and tel stay in place. */
export function opensInNewTab(href: string) {
  return /^https?:/i.test(href);
}

/** The address an image is drawn from: a path on this site or an https address. Anything else is left out. */
export function webImageSrc(resolveImageUrl: (assetId: string) => string, assetId: string): string | null {
  const url = resolveImageUrl(assetId).trim();
  if (!url || /[\s<>"'`\\]/.test(url)) return null;
  return (url.startsWith("/") && !url.startsWith("//")) || /^https:\/\//i.test(url) ? url : null;
}

/**
 * Whether one block has something to draw, by the same rules the page uses: text blocks need real text, a button needs
 * a label and an allowed link, an event list needs an item with a title, and an image block needs an asset (whether the
 * asset has an address is only known when the page is drawn). Dividers and spacers never count.
 */
export function blockHasVisibleContent(block: Block): boolean {
  switch (block.type) {
    case "header": return block.title.trim() !== "";
    case "message": return block.markdown.trim() !== "";
    case "story": return block.heading.trim() !== "" || block.markdown.trim() !== "" || Boolean(block.image);
    case "scripture": return block.text.trim() !== "";
    case "footer": return block.text.trim() !== "";
    case "button": return block.label.trim() !== "" && webLinkHref(block.url) !== null;
    case "eventList": return block.items.some((item) => item.title.trim() !== "");
    case "banner": return block.assetId !== "";
    case "gallery": return block.images.length > 0;
    case "divider":
    case "spacer": return false;
  }
}

/** Whether the document has anything to draw: a document of only dividers, spacers and empty blocks hides its section. */
export function hasVisibleContent(doc: BlockDocument): boolean {
  return doc.blocks.some(blockHasVisibleContent);
}
