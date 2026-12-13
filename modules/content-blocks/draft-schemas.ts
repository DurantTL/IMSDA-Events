import { z } from "zod";
import { isClubBlockType } from "@/modules/content-blocks/block-catalog";
import {
  MAX_BLOCKS, MAX_EVENT_LIST_ITEMS, BLOCK_DOCUMENT_SCHEMA_VERSION,
  bannerBlockSchema, buttonBlockSchema, eventListBlockSchema, eventListItemSchema, headerBlockSchema, messageBlockSchema,
  storyBlockSchema, galleryBlockSchema, scriptureBlockSchema, dividerBlockSchema, spacerBlockSchema, footerBlockSchema,
} from "@/modules/content-blocks/schema";

export const DRAFT_TITLE_MAX = 120;
export const DRAFT_SUBJECT_MAX = 200;
export const DRAFT_PREHEADER_MAX = 200;

/**
 * A draft may hold a link that is not finished yet (a new button with no address). The block schema's link rule is
 * relaxed to "a string" here and nowhere else; everything else is the shared schema. The renderer drops a link it does
 * not allow, the Send Check reports it as an error, and a test send is refused while any error stands, so an unfinished
 * link is never written into an email. Sending to real people (a later step) checks the strict schema again.
 */
const draftLink = z.string().max(500);
/** An optional link the person cleared is "not set", not an empty address. */
const optionalDraftLink = z.preprocess((value) => (value === "" ? undefined : value), draftLink.optional());
const draftBlockSchema = z.discriminatedUnion("type", [
  headerBlockSchema,
  bannerBlockSchema.extend({ linkUrl: optionalDraftLink }),
  messageBlockSchema, storyBlockSchema, galleryBlockSchema, scriptureBlockSchema,
  buttonBlockSchema.extend({ url: draftLink }),
  eventListBlockSchema.extend({ items: z.array(eventListItemSchema.extend({ url: optionalDraftLink })).max(MAX_EVENT_LIST_ITEMS) }),
  dividerBlockSchema, spacerBlockSchema, footerBlockSchema,
]);

export const draftDocumentSchema = z.object({
  schemaVersion: z.literal(BLOCK_DOCUMENT_SCHEMA_VERSION),
  blocks: z.array(draftBlockSchema).max(MAX_BLOCKS),
}).strict().superRefine((doc, ctx) => {
  const seen = new Set<string>();
  doc.blocks.forEach((block, index) => {
    if (seen.has(block.id)) ctx.addIssue({ code: "custom", path: ["blocks", index, "id"], message: "Block ids must be unique." });
    seen.add(block.id);
  });
});

/**
 * A club's document (#2190): the same shared shapes, limited to the club block set, and a story with no photo (a club has
 * no image picker). Everything else about a document is unchanged, so a club draft is never more than a staff draft.
 */
export const clubDraftDocumentSchema = draftDocumentSchema.superRefine((doc, ctx) => {
  doc.blocks.forEach((block, index) => {
    if (!isClubBlockType(block.type)) {
      ctx.addIssue({ code: "custom", path: ["blocks", index, "type"], message: "That kind of block is not available for club emails." });
    } else if (block.type === "story" && block.image) {
      ctx.addIssue({ code: "custom", path: ["blocks", index, "image"], message: "Photos are not available for club emails yet." });
    }
  });
});

const oneLine = (max: number) => z.string().max(max).refine((value) => !/[\r\n\u0000-\u001f\u007f]/.test(value), "Use one line of plain text.");

/** What a save carries. The document is checked here and again by the repository before it is written. */
export const messageDraftInputSchema = z.object({
  title: oneLine(DRAFT_TITLE_MAX).transform((value) => value.trim()).refine((value) => value.length > 0, "Give the draft a name."),
  subject: oneLine(DRAFT_SUBJECT_MAX),
  preheader: oneLine(DRAFT_PREHEADER_MAX),
  document: draftDocumentSchema,
}).strict();

/** An update also names the version it was made from, so two people saving the same draft cannot overwrite each other. */
export const messageDraftUpdateSchema = messageDraftInputSchema.extend({ baseUpdatedAt: z.string().datetime() }).strict();

/** Creating a draft needs only a name; the first save fills in the rest. */
export const messageDraftCreateSchema = z.object({ title: messageDraftInputSchema.shape.title }).strict();

export const previewInputSchema = z.object({
  subject: oneLine(DRAFT_SUBJECT_MAX),
  preheader: oneLine(DRAFT_PREHEADER_MAX),
  document: draftDocumentSchema,
}).strict();

/** The same save, preview and create shapes for a club's draft: only the document differs. */
export const clubMessageDraftInputSchema = messageDraftInputSchema.extend({ document: clubDraftDocumentSchema }).strict();
export const clubMessageDraftUpdateSchema = clubMessageDraftInputSchema.extend({ baseUpdatedAt: z.string().datetime() }).strict();
export const clubPreviewInputSchema = previewInputSchema.extend({ document: clubDraftDocumentSchema }).strict();

export type MessageDraftInput = z.infer<typeof messageDraftInputSchema>;
/** A draft's document: the shared block shapes, except that a link may still be unfinished. Never sent as it is; see `toSendableDocument`. */
export type DraftBlockDocument = z.infer<typeof draftDocumentSchema>;
