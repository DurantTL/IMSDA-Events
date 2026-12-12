/**
 * Send Check for a block document (slice 1 of the shared block builder). Pure: it reads the document and the rendered
 * email and returns plain-language issues. Errors stop a send; warnings and suggestions do not. The wording follows the
 * email Send Check in `modules/communications/send-check.ts`.
 */

import { isAllowedBlockLink, type BlockDocument } from "@/modules/content-blocks/schema";
import { safeMarkdownHref } from "@/modules/events/content-markdown";
import { renderBlockEmail, resolveEmailImageUrl, type BlockEmailContext } from "@/modules/content-blocks/email-render";

export type BlockCheckLevel = "error" | "warning" | "suggestion";
export type BlockCheckIssue = { level: BlockCheckLevel; blockId?: string; message: string };

/** Subjects longer than this are cut off in most inboxes (the email Send Check uses the same limit). */
export const BLOCK_SUBJECT_WARNING_LENGTH = 60;
/** Gmail clips a message whose HTML is larger than about 102 KB. */
export const BLOCK_HTML_WARNING_BYTES = 100 * 1024;

/** A label that is itself a web address (the email Send Check's LINK_TEXT_IS_URL rule). */
const URL_TEXT_PATTERN = /^(?:https?:\/\/|www\.)\S+$/i;

export type BlockCheckOptions = BlockEmailContext;

export function checkBlockDocument(doc: BlockDocument, opts: BlockCheckOptions): BlockCheckIssue[] {
  const issues: BlockCheckIssue[] = [];
  const add = (level: BlockCheckLevel, message: string, blockId?: string) => issues.push({ level, message, ...(blockId ? { blockId } : {}) });

  if (doc.blocks.length === 0) add("error", "The email has no blocks yet. Add a message or a story to get started.");

  const subject = opts.subject.trim();
  if (!subject) add("error", "The email needs a subject.");
  else if (Array.from(subject).length > BLOCK_SUBJECT_WARNING_LENGTH) {
    add("warning", `The subject is ${Array.from(subject).length} characters. Over ${BLOCK_SUBJECT_WARNING_LENGTH} may be cut off in an inbox.`);
  }

  const missingAlt = (alt: string) => !alt.trim();
  const checkLink = (url: string | undefined, blockId: string, what: string) => {
    if (!url) return;
    if (!isAllowedBlockLink(url)) add("error", `The ${what} does not start with http://, https://, mailto: or tel:, so it cannot be used.`, blockId);
    else if (/^http:/i.test(url.trim())) add("warning", `The ${what} uses http://, not https://. Some mail apps warn people about it.`, blockId);
  };

  for (const block of doc.blocks) {
    switch (block.type) {
      case "banner":
        if (missingAlt(block.alt)) add("error", "The banner image needs alt text, a short description for people who cannot see it.", block.id);
        if (!resolveEmailImageUrl(opts, block.assetId)) add("error", "The banner image could not be found, or its address is not a public https:// address, so it would not show.", block.id);
        checkLink(block.linkUrl, block.id, "banner link");
        break;
      case "story":
        if (!block.heading.trim() && !block.markdown.trim()) add("warning", "A story block has no heading and no text.", block.id);
        if (block.image) {
          if (missingAlt(block.image.alt)) add("error", "The story image needs alt text, a short description for people who cannot see it.", block.id);
          if (!resolveEmailImageUrl(opts, block.image.assetId)) add("error", "The story image could not be found, or its address is not a public https:// address, so it would not show.", block.id);
        }
        break;
      case "gallery":
        block.images.forEach((image, index) => {
          if (missingAlt(image.alt)) add("error", `Gallery image ${index + 1} needs alt text, a short description for people who cannot see it.`, block.id);
          if (!resolveEmailImageUrl(opts, image.assetId)) add("error", `Gallery image ${index + 1} could not be found, or its address is not a public https:// address, so it would not show.`, block.id);
        });
        break;
      case "message":
        if (!block.markdown.trim()) add("warning", "A message block is empty.", block.id);
        break;
      case "header":
        if (!block.title.trim()) add("warning", "The header has no title.", block.id);
        break;
      case "scripture":
        if (!block.text.trim()) add("warning", "The scripture block has no verse text.", block.id);
        else if (!block.reference.trim()) add("suggestion", "Add the Bible reference to the scripture block.", block.id);
        break;
      case "eventList":
        if (block.items.length === 0) add("warning", "The event list has no events.", block.id);
        block.items.forEach((item, index) => {
          if (!item.title.trim()) add("warning", `Event ${index + 1} in the list has no title.`, block.id);
          if (URL_TEXT_PATTERN.test(item.title.trim())) add("warning", `The link text “${item.title.trim()}” for event ${index + 1} is a web address. Say what the event is.`, block.id);
          checkLink(item.url, block.id, `link for event ${index + 1}`);
        });
        break;
      case "button":
        if (!block.label.trim()) add("error", "A button has no text. People need to know what it does.", block.id);
        else if (URL_TEXT_PATTERN.test(block.label.trim())) add("warning", `The button text “${block.label.trim()}” is a web address. Say what the button is for, such as “Register now”.`, block.id);
        if (!block.url.trim()) add("error", "A button has no link. Add the address it should open.", block.id);
        else checkLink(block.url, block.id, "button link");
        break;
      case "footer":
        if (!block.text.trim()) add("warning", "The footer block is empty.", block.id);
        break;
      default:
        break;
    }
  }

  // A message block with only whitespace is already reported above; this covers links written inside Markdown text.
  for (const block of doc.blocks) {
    const source = block.type === "message" || block.type === "story" ? block.markdown : "";
    for (const match of source.matchAll(/\[([^\]\n]*)\]\(([^)\s]*)\)/g)) {
      const [, label, target] = match;
      if (!safeMarkdownHref(target)) add("warning", "A link in the text will be dropped and show as plain text. Links in message and story text must be http://, https:// or a plain mailto: address (no subject or other options); use a button for anything else.", block.id);
      else if (/^http:/i.test(target)) add("warning", "A link in the text uses http://, not https://.", block.id);
      if (URL_TEXT_PATTERN.test(label.trim())) add("warning", `The link text “${label.trim()}” is a web address. Say what the link is for.`, block.id);
    }
  }

  if (doc.blocks.length > 0 && Buffer.byteLength(renderBlockEmail(doc, opts).html, "utf8") > BLOCK_HTML_WARNING_BYTES) {
    add("warning", "This email is large (over 100 KB). Gmail cuts off long emails with a \"View entire message\" link. Remove some blocks or shorten the text.");
  }

  return issues;
}
