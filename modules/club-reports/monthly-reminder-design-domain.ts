/**
 * A block design for the automatic Monthly Record reminder (#2190): the pure rules. No database and no clock.
 *
 * A design may name five things, written `{{director_name}}`, `{{club_name}}`, `{{month}}`, `{{due_date}}` and
 * `{{record_link}}`. Nothing else is read from anywhere, so no roster data, and no Pathfinder's name, can reach the email.
 *
 * Filling a design: each placeholder is first swapped for a plain marker, the email is rendered, and only then is each
 * marker swapped for its value (escaped in the HTML). A club or person name therefore never passes through the Markdown
 * reader, so nothing in a name can become a link, formatting or markup.
 */

import { checkBlockDocument, type BlockCheckIssue } from "@/modules/content-blocks/block-send-check";
import type { BlockEmailContext } from "@/modules/content-blocks/email-render";
import { renderBlockEmail, renderBlockEmailBody } from "@/modules/content-blocks/email-render";
import { draftDocumentSchema, type DraftBlockDocument } from "@/modules/content-blocks/draft-schemas";
import { blockDocumentSchema, type BlockDocument } from "@/modules/content-blocks/schema";
import { escapeHtml } from "@/modules/communications/email-html";
import { EMAIL_PALETTE } from "@/modules/communications/email-layout";
import { formatDueDate, reportDueDate, reportMonthLabel } from "@/modules/club-reports/domain";
import type { ReminderKind } from "@/modules/club-reports/monthly-reminders-domain";

export type ReminderDesignSlug = "early" | "overdue";

export const REMINDER_DESIGN_SLUGS: readonly ReminderDesignSlug[] = ["early", "overdue"];

export function isReminderDesignSlug(value: string): value is ReminderDesignSlug {
  return (REMINDER_DESIGN_SLUGS as readonly string[]).includes(value);
}

export function reminderDesignSlug(kind: ReminderKind): ReminderDesignSlug {
  return kind === "EARLY" ? "early" : "overdue";
}

export function reminderDesignKey(slug: ReminderDesignSlug) {
  return slug === "early" ? "MONTHLY_RECORD_REMINDER_EARLY" : "MONTHLY_RECORD_REMINDER_OVERDUE";
}

export const REMINDER_DESIGN_TITLES: Record<ReminderDesignSlug, string> = {
  early: "Reminder before the due date",
  overdue: "Overdue reminder",
};

export const REMINDER_PLACEHOLDERS = [
  { name: "director_name", means: "The name of the director or deputy getting the email" },
  { name: "club_name", means: "The club's name" },
  { name: "month", means: "The month of the record, such as October 2026" },
  { name: "due_date", means: "The day the record is due" },
  { name: "record_link", means: "The address of the club's Monthly Record page" },
] as const;

export type ReminderPlaceholder = (typeof REMINDER_PLACEHOLDERS)[number]["name"];
export type ReminderValues = Record<ReminderPlaceholder, string>;

export type ReminderDesignContent = { subject: string; preheader: string; document: DraftBlockDocument };

const SUBJECT_MAX = 220;

/**
 * Letters only, so a marker is never read as formatting; the record link's marker is shaped like an address. No marker is
 * longer than its placeholder, so text that fits a block's limit as written still fits once marked.
 */
const MARKERS: ReminderValues = {
  director_name: "zzqdzz",
  club_name: "zzqczz",
  month: "zzqmzz",
  due_date: "zzquzz",
  record_link: "https://r.zz/",
};
const MARKER_PATTERN = /zzqdzz|zzqczz|zzqmzz|zzquzz|https:\/\/r\.zz\//g;
const PLACEHOLDER_PATTERN = /\{\{\s*([A-Za-z0-9_]*)\s*\}\}/g;

function isPlaceholder(name: string): name is ReminderPlaceholder {
  return REMINDER_PLACEHOLDERS.some((entry) => entry.name === name);
}

/** Every string a person wrote: the subject, the preview line and each block's text and links (never ids or types). */
function writtenStrings(design: ReminderDesignContent): string[] {
  const found = [design.subject, design.preheader];
  const walk = (value: unknown, key: string) => {
    if (typeof value === "string") { if (key !== "id" && key !== "type" && key !== "assetId") found.push(value); }
    else if (Array.isArray(value)) value.forEach((item) => walk(item, key));
    else if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) walk(item, name);
  };
  walk(design.document.blocks, "blocks");
  return found;
}

function mark(value: string) {
  return value.replace(PLACEHOLDER_PATTERN, (whole, name: string) => (isPlaceholder(name) ? MARKERS[name] : whole));
}

function markDocument<T>(value: T): T {
  if (typeof value === "string") return mark(value) as T;
  if (Array.isArray(value)) return value.map((item) => markDocument(item)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "id" ? item : markDocument(item)])) as T;
  }
  return value;
}

function fill(value: string, values: ReminderValues, encode: (text: string) => string = (text) => text) {
  const byMarker = new Map((Object.keys(MARKERS) as ReminderPlaceholder[]).map((name) => [MARKERS[name], values[name]]));
  // An empty value (an account with no name) takes the space before it with it, so "Hello {{director_name}}," reads "Hello,".
  const spaced = new RegExp(`( ?)(${MARKER_PATTERN.source})`, "g");
  return value.replace(spaced, (_whole, space: string, marker: string) => {
    const filled = byMarker.get(marker) ?? marker;
    return filled ? `${space}${encode(filled)}` : "";
  });
}

/** Whether the email has a link to the record that a person can see: a blank label does not count. */
function hasVisibleRecordLink(html: string, values: ReminderValues) {
  const anchors = html.matchAll(/<a\s[^>]*href="https:\/\/r\.zz\/"[^>]*>([\s\S]*?)<\/a>/g);
  return [...anchors].some((anchor) => fill(anchor[1]!.replace(/<[^>]*>/g, ""), values).replace(/[\s\p{Cf}\u2800\u3164\uffa0]/gu, "") !== "");
}

/** Every link address a person wrote: buttons, linked banners, event list items and links inside message and story text. */
function writtenLinks(document: DraftBlockDocument): string[] {
  // Read from the marked document, so a placeholder written across two lines is seen as the one it will be filled as.
  return document.blocks.flatMap((block) => {
    if (block.type === "button") return [block.url];
    if (block.type === "banner") return [block.linkUrl ?? ""];
    if (block.type === "eventList") return block.items.map((item) => item.url ?? "");
    if (block.type === "message" || block.type === "story") return [...block.markdown.matchAll(/\]\(([^)]*)\)/g)].map((match) => match[1]!);
    return [];
  });
}

/** Link addresses that use a placeholder any other way than `{{record_link}}` on its own. */
function misusedLinks(document: DraftBlockDocument) {
  return writtenLinks(markDocument(document)).map((link) => link.trim())
    .filter((link) => link !== MARKERS.record_link && (link.includes("{{") || link.search(MARKER_PATTERN) >= 0));
}

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

export function reminderDesignValues(input: { directorName: string; clubName: string; reportMonth: string; recordsUrl: string }): ReminderValues {
  return {
    director_name: oneLine(input.directorName),
    club_name: oneLine(input.clubName),
    month: reportMonthLabel(input.reportMonth),
    due_date: formatDueDate(reportDueDate(input.reportMonth)),
    record_link: input.recordsUrl,
  };
}

/** Made-up values for the preview, the Send Check and a test. */
export const SAMPLE_REMINDER_VALUES: ReminderValues = reminderDesignValues({
  directorName: "Jordan Sample",
  clubName: "Sample Pathfinder Club",
  reportMonth: "2026-10",
  recordsUrl: "https://example.org/account/clubs/sample/records",
});

export type RenderedReminderDesign = { subject: string; preheader: string | null; bodyHtml: string; bodyText: string };

const FOOTER_STYLE = `margin:0 0 8px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:${EMAIL_PALETTE.light.muted};`;

const NO_IMAGES: BlockEmailContext["resolveImageUrl"] = () => null;

/**
 * The email one person gets from a design, as the outbox stores it: the blocks without the page shell (delivery adds the
 * header, the "why you got this" line and the help line). Null when the design cannot be used as it stands, or the result
 * does not link to the record, so the caller sends the built-in wording instead.
 */
export function renderReminderDesign(design: ReminderDesignContent, values: ReminderValues): RenderedReminderDesign | null {
  const parsed = blockDocumentSchema.safeParse(markDocument(design.document));
  if (!parsed.success || misusedLinks(design.document).length > 0) return null;
  const markedSubject = mark(design.subject);
  // Checked before filling, so braces inside a club's own name are not mistaken for a placeholder.
  if (/\{\{/.test(markedSubject)) return null;
  const subject = fill(markedSubject, values).replace(/[\r\n]+/g, " ").trim().slice(0, SUBJECT_MAX);
  if (!subject) return null;
  const body = renderBlockEmailBody(parsed.data, { resolveImageUrl: NO_IMAGES, subject });
  if (!hasVisibleRecordLink(body.bodyHtml, values)) return null;
  const footerHtml = body.footerLines.map((line) => `<p class="em-muted" style="${FOOTER_STYLE}">${escapeHtml(line)}</p>`).join("");
  const text = [body.bodyText, ...(body.footerLines.length ? ["--", ...body.footerLines] : [])].filter(Boolean).join("\n\n");
  const preheader = oneLine(fill(mark(design.preheader), values));
  return {
    subject,
    preheader: preheader || null,
    bodyHtml: fill(`${body.bodyHtml}${footerHtml}`, values, escapeHtml),
    bodyText: fill(text, values),
  };
}

/**
 * The Send Check for a design: the builder's own checks plus the reminder's two rules (only the five placeholders, and a
 * link to the record). Any error stops a publish and a test.
 */
export function checkReminderDesign(design: ReminderDesignContent, context: BlockEmailContext): BlockCheckIssue[] {
  const unknown = new Set<string>();
  for (const value of writtenStrings(design)) {
    const rest = value.replace(PLACEHOLDER_PATTERN, (whole, name: string) => (isPlaceholder(name) ? "" : whole));
    for (const match of rest.matchAll(/\{\{[^{}]{0,40}(\}\})?/g)) unknown.add(match[0]);
  }
  const issues: BlockCheckIssue[] = [...unknown].map((token) => ({
    level: "error",
    message: `${token} is not a placeholder this email can fill. Use one from the list on this page, or remove it.`,
  }));
  const marked = markDocument(design.document) as BlockDocument;
  const subject = fill(mark(design.subject), SAMPLE_REMINDER_VALUES);
  // The builder's checks quote the text they object to, so each message is filled too and no marker is ever shown.
  issues.push(...checkBlockDocument(marked, { ...context, subject, preheader: fill(mark(design.preheader), SAMPLE_REMINDER_VALUES) })
    .map((issue) => ({ ...issue, message: fill(issue.message, SAMPLE_REMINDER_VALUES) })));
  if (misusedLinks(design.document).length > 0) {
    issues.push({ level: "error", message: "A link address can use only {{record_link}}, on its own. Remove the other words in curly brackets from the address." });
  }
  const html = renderBlockEmailBody(marked, { ...context, subject }).bodyHtml;
  const nameless = { ...SAMPLE_REMINDER_VALUES, director_name: "" };
  if (!hasVisibleRecordLink(html, nameless)) {
    issues.push({ level: "error", message: "The email must link to the Monthly Record with words people can see. Add a button whose link is {{record_link}}." });
  }
  // Whatever else stops the email being made is reported too, so All clear always means it can be published.
  if (!issues.some((issue) => issue.level === "error")
    && (!renderReminderDesign(design, SAMPLE_REMINDER_VALUES) || !renderReminderDesign(design, nameless))) {
    issues.push({ level: "error", message: "This email cannot be made as it is. Check the subject and each link." });
  }
  return issues;
}

/** The preview: the whole email as a director would see it, with made-up values in the placeholders. */
export function previewReminderDesignContent(design: ReminderDesignContent, context: BlockEmailContext) {
  const issues = checkReminderDesign(design, context);
  const marked = markDocument(design.document) as BlockDocument;
  const shown = renderBlockEmail(marked, {
    ...context,
    subject: fill(mark(design.subject), SAMPLE_REMINDER_VALUES),
    preheader: fill(mark(design.preheader), SAMPLE_REMINDER_VALUES) || null,
  });
  return {
    html: fill(shown.html, SAMPLE_REMINDER_VALUES, escapeHtml),
    text: fill(shown.text, SAMPLE_REMINDER_VALUES),
    issues,
    hasErrors: issues.some((issue) => issue.level === "error"),
  };
}

/**
 * Where a new design starts: today's built-in wording, rebuilt from blocks, with a shorter subject so it passes the Send
 * Check's length warning. Nothing uses it until someone publishes.
 */
export function starterReminderDesign(slug: ReminderDesignSlug): ReminderDesignContent {
  const early = slug === "early";
  return {
    subject: early ? "{{club_name}}: record due {{due_date}}" : "{{club_name}}: {{month}} record is late",
    preheader: "",
    document: draftDocumentSchema.parse({
      schemaVersion: 1,
      blocks: [
        { id: "greeting", type: "message", markdown: "Hello {{director_name}}," },
        {
          id: "reminder", type: "message",
          markdown: early
            ? "A friendly reminder: the {{month}} Monthly Record for {{club_name}} is due on {{due_date}}. It has not been submitted yet."
            : "The {{month}} Monthly Record for {{club_name}} has not been submitted yet. It was due on {{due_date}}.",
        },
        { id: "open", type: "button", label: "Open the Monthly Record", url: "{{record_link}}" },
        { id: "thanks", type: "message", markdown: "If you already submitted it, thank you; it may have just crossed with this reminder." },
      ],
    }),
  };
}
