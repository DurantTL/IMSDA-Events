/**
 * The block document (slice 1 of the shared block builder).
 *
 * A document is a versioned list of typed blocks. Everything here is plain data: text is plain text or the small
 * Markdown subset in `modules/events/content-markdown.ts` (never HTML), images are asset ids that a caller resolves
 * to addresses at render time (never URLs), and links may only be http, https, mailto or tel.
 */

import { z } from "zod";
import { isApprovedLinkTarget } from "@/modules/communications/send-check";

export const BLOCK_DOCUMENT_SCHEMA_VERSION = 1;
export const MAX_BLOCKS = 60;
export const GALLERY_MIN_IMAGES = 2;
export const GALLERY_MAX_IMAGES = 6;
export const MAX_EVENT_LIST_ITEMS = 12;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const LINK_START = /^(https?:|mailto:|tel:)/i;

/** A link that survives into an email: http, https, mailto or tel, with nothing that could leave an attribute. */
export function isAllowedBlockLink(value: string) {
  const target = value.trim();
  return target.length <= 500 && !CONTROL_CHARACTERS.test(target) && LINK_START.test(target) && isApprovedLinkTarget(target);
}

const linkSchema = z.string().trim().min(1).max(500).refine(isAllowedBlockLink, {
  message: "Links must start with http://, https://, mailto: or tel:.",
});

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Use letters, numbers, dashes and underscores only.");
const assetIdSchema = idSchema;

/** Plain text on one or more lines. Angle brackets are allowed (they are escaped when written out). */
const text = (max: number) => z.string().max(max);
const altText = z.string().max(200);

const base = { id: idSchema };

const imageSchema = z.object({ assetId: assetIdSchema, alt: altText }).strict();

export const headerBlockSchema = z.object({
  ...base, type: z.literal("header"), title: text(120), subtitle: text(200).optional(),
}).strict();

export const bannerBlockSchema = z.object({
  ...base, type: z.literal("banner"), assetId: assetIdSchema, alt: altText, linkUrl: linkSchema.optional(),
}).strict();

export const messageBlockSchema = z.object({
  ...base, type: z.literal("message"), markdown: text(5000),
}).strict();

export const storyBlockSchema = z.object({
  ...base,
  type: z.literal("story"),
  heading: text(120),
  markdown: text(3000),
  image: imageSchema.optional(),
}).strict();

export const galleryBlockSchema = z.object({
  ...base,
  type: z.literal("gallery"),
  images: z.array(imageSchema).min(GALLERY_MIN_IMAGES).max(GALLERY_MAX_IMAGES),
}).strict();

export const scriptureBlockSchema = z.object({
  ...base, type: z.literal("scripture"), text: text(600), reference: text(80),
}).strict();

export const eventListItemSchema = z.object({
  title: text(120), dateText: text(80), url: linkSchema.optional(),
}).strict();

export const eventListBlockSchema = z.object({
  ...base, type: z.literal("eventList"), heading: text(120).optional(),
  items: z.array(eventListItemSchema).max(MAX_EVENT_LIST_ITEMS),
}).strict();

export const buttonBlockSchema = z.object({
  ...base, type: z.literal("button"), label: text(60), url: linkSchema,
}).strict();

export const dividerBlockSchema = z.object({ ...base, type: z.literal("divider") }).strict();

export const spacerBlockSchema = z.object({
  ...base, type: z.literal("spacer"), size: z.enum(["small", "medium", "large"]).default("medium"),
}).strict();

export const footerBlockSchema = z.object({ ...base, type: z.literal("footer"), text: text(600) }).strict();

export const blockSchema = z.discriminatedUnion("type", [
  headerBlockSchema, bannerBlockSchema, messageBlockSchema, storyBlockSchema, galleryBlockSchema,
  scriptureBlockSchema, eventListBlockSchema, buttonBlockSchema, dividerBlockSchema, spacerBlockSchema, footerBlockSchema,
]);

export const blockDocumentSchema = z.object({
  schemaVersion: z.literal(BLOCK_DOCUMENT_SCHEMA_VERSION),
  blocks: z.array(blockSchema).max(MAX_BLOCKS),
}).strict().superRefine((doc, ctx) => {
  const seen = new Set<string>();
  doc.blocks.forEach((block, index) => {
    if (seen.has(block.id)) ctx.addIssue({ code: "custom", path: ["blocks", index, "id"], message: "Block ids must be unique." });
    seen.add(block.id);
  });
});

export type Block = z.infer<typeof blockSchema>;
export type BlockType = Block["type"];
export type BlockOf<T extends BlockType> = Extract<Block, { type: T }>;
export type BlockDocument = z.infer<typeof blockDocumentSchema>;
export type BlockImage = z.infer<typeof imageSchema>;
