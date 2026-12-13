/**
 * What the builder can add (#2190). Pure, so the screen and the tests use the same list. Image blocks (banner photo,
 * photo gallery, a story image) are not offered yet: they need an image picker that hands back a public address, which
 * comes in a later step. A document that already holds one still loads, renders and is checked.
 */

import type { Block, BlockType } from "@/modules/content-blocks/schema";

export const BUILDER_BLOCK_TYPES = ["header", "message", "story", "scripture", "eventList", "button", "divider", "spacer", "footer"] as const satisfies readonly BlockType[];
export type BuilderBlockType = (typeof BUILDER_BLOCK_TYPES)[number];

/**
 * The smaller set a club's director may use (#2190): plain words, a verse, a button, spacing. No photo blocks and no
 * event list (the event list is for staff pointing at conference events). The server holds clubs to this list when a
 * draft is saved, previewed or opened, so hiding a button on the screen is never the only guard.
 */
export const CLUB_BLOCK_TYPES = ["header", "message", "story", "scripture", "button", "divider", "spacer", "footer"] as const satisfies readonly BuilderBlockType[];

export function isClubBlockType(type: string): type is (typeof CLUB_BLOCK_TYPES)[number] {
  return (CLUB_BLOCK_TYPES as readonly string[]).includes(type);
}

const LABELS: Record<BlockType, string> = {
  header: "Header",
  banner: "Banner photo",
  message: "Message",
  story: "Story",
  gallery: "Photo gallery",
  scripture: "Scripture",
  eventList: "Event list",
  button: "Button",
  divider: "Divider",
  spacer: "Spacer",
  footer: "Footer",
};

export function blockLabel(type: BlockType) {
  return LABELS[type];
}

/** A short word or two for the list on the left, so the editor can tell two Message blocks apart. */
export function blockSummary(block: Block): string {
  const clip = (value: string) => {
    const text = value.replace(/\s+/g, " ").trim();
    return text.length > 40 ? `${text.slice(0, 40).trimEnd()}…` : text;
  };
  switch (block.type) {
    case "header": return clip(block.title);
    case "message": return clip(block.markdown);
    case "story": return clip(block.heading || block.markdown);
    case "scripture": return clip(block.reference);
    case "button": return clip(block.label);
    case "footer": return clip(block.text);
    case "eventList": return block.heading ? clip(block.heading) : `${block.items.length} event${block.items.length === 1 ? "" : "s"}`;
    case "spacer": return block.size;
    default: return "";
  }
}

/** A new, empty block with an id that is unique in the document. */
export function newBlock(type: BuilderBlockType, existingIds: ReadonlySet<string>): Block {
  let number = existingIds.size + 1;
  let id = `${type}-${number}`;
  while (existingIds.has(id)) id = `${type}-${++number}`;
  switch (type) {
    case "header": return { id, type, title: "" };
    case "message": return { id, type, markdown: "" };
    case "story": return { id, type, heading: "", markdown: "" };
    case "scripture": return { id, type, text: "", reference: "" };
    case "eventList": return { id, type, items: [{ title: "", dateText: "" }] };
    case "button": return { id, type, label: "", url: "" };
    case "divider": return { id, type };
    case "spacer": return { id, type, size: "medium" };
    case "footer": return { id, type, text: "" };
  }
}

export function starterDocument() {
  return { schemaVersion: 1 as const, blocks: [newBlock("header", new Set()), newBlock("message", new Set(["header-1"]))] };
}
