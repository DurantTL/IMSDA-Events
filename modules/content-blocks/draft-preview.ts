import "server-only";

import { getPrisma } from "@/lib/prisma";
import { emailLayoutContent } from "@/modules/communications/email-layout";
import { loadEmailLayoutSettings } from "@/modules/communications/email-layout-settings";
import { loadBranding } from "@/modules/system-admin/branding";
import { checkBlockDocument, type BlockCheckIssue } from "@/modules/content-blocks/block-send-check";
import { renderBlockEmail, type BlockEmailContext } from "@/modules/content-blocks/email-render";
import type { BlockDocument } from "@/modules/content-blocks/schema";

/** Shown in the preview where each recipient's own link and reason go. Fixed text; it points nowhere. */
export const PREVIEW_UNSUBSCRIBE_URL = "https://example.org/unsubscribe-preview";
export const PREVIEW_WHY_LINE = "You are receiving this because you are on the list of people the sender chose. Each person's own reason is written here when it is sent.";

/**
 * Images are not resolved in this step: no image picker exists yet, so an image block that is already in a document
 * shows no picture and the Send Check says so, rather than guessing an address.
 */
export const noImageUrl = () => null;

export type DraftPreview = { html: string; text: string; issues: BlockCheckIssue[]; hasErrors: boolean };

/** The shared layout's footer facts (header name, help line, organization), as a test or a preview would carry them. */
export async function loadBlockEmailContext(input: { subject: string; preheader: string }): Promise<BlockEmailContext> {
  const branding = await loadBranding();
  const settings = await loadEmailLayoutSettings(getPrisma(), branding);
  const layout = emailLayoutContent({ templateKey: "BLOCK_EMAIL_TEST", settings });
  return {
    resolveImageUrl: noImageUrl,
    subject: input.subject,
    preheader: input.preheader.trim() || null,
    headerName: layout.headerName,
    organizationName: layout.organizationName,
    whyLine: PREVIEW_WHY_LINE,
    helpLine: layout.helpLine,
    unsubscribeUrl: PREVIEW_UNSUBSCRIBE_URL,
  };
}

/** The email as a recipient would see it, with the unsubscribe link and the "why you got this" line the sender cannot remove. */
export async function previewBlockEmail(input: { subject: string; preheader: string; document: BlockDocument }): Promise<DraftPreview> {
  const context = await loadBlockEmailContext(input);
  const issues = checkBlockDocument(input.document, context);
  const { html, text } = renderBlockEmail(input.document, context);
  return { html, text, issues, hasErrors: issues.some((issue) => issue.level === "error") };
}
