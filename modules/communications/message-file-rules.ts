/**
 * The rules for files that travel with an email (#824), kept free of server-only imports so the editor, the upload
 * route and the delivery worker all apply the same ones.
 *
 * A file's type is decided by its bytes (`message-file-sniff.ts`, server side). The type a browser sends with an
 * upload is a claim, so it is never consulted.
 */

import { splitIntoWords } from "@/modules/form-uploads/policy";

const MB = 1024 * 1024;

/** One attachment. */
export const MAX_MESSAGE_FILE_BYTES = 10 * MB;
/** Every attachment on one message, together. */
export const MAX_MESSAGE_ATTACHMENTS_TOTAL_BYTES = 20 * MB;
/** A downloadable attachment count, so a message stays a message. */
export const MAX_MESSAGE_ATTACHMENT_COUNT = 10;
/** An image placed in a message body is a small picture, not a photo library. */
export const MAX_INLINE_IMAGE_BYTES = 2 * MB;
/** Embedded images on one message, together, and how many. Past either, an image is sent as its remote link. */
export const MAX_INLINE_IMAGES_TOTAL_BYTES = 6 * MB;
export const MAX_INLINE_IMAGES_PER_MESSAGE = 30;

/**
 * Real email whose files (attachments and embedded pictures) total more than this is sent by the background mailer
 * rather than inside the request that queued it (#847). Smaller sets, such as a template's logo, send inline.
 */
export const BACKGROUND_MAILER_FILE_BYTES_THRESHOLD = 2 * MB;

/** The one decision: do these files together make a message heavy enough to leave to the background mailer? */
export function filesNeedBackgroundMailer(files: ReadonlyArray<{ sizeBytes: number }>) {
  return files.reduce((sum, file) => sum + file.sizeBytes, 0) > BACKGROUND_MAILER_FILE_BYTES_THRESHOLD;
}

export const MESSAGE_FILE_TYPES = {
  "application/pdf": { extension: "pdf", label: "PDF" },
  "image/png": { extension: "png", label: "PNG image" },
  "image/jpeg": { extension: "jpg", label: "JPEG image" },
  "image/webp": { extension: "webp", label: "WebP image" },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { extension: "docx", label: "Word document" },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { extension: "xlsx", label: "Excel workbook" },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { extension: "pptx", label: "PowerPoint presentation" },
} as const;

export type MessageFileType = keyof typeof MESSAGE_FILE_TYPES;

export const MESSAGE_FILE_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx";
export const MESSAGE_IMAGE_ACCEPT = "image/png,image/jpeg,image/webp";

export function isMessageImageType(type: string) {
  return type === "image/png" || type === "image/jpeg" || type === "image/webp";
}

/**
 * A display name, stripped of everything that gives a file name power. It is shown, put in a `Content-Disposition`
 * header, and used as the attachment name in the email, never as a path. The extension is made to match the sniffed
 * type, so a PDF uploaded as "notes.exe" is offered as "notes.pdf".
 */
export function safeMessageFileName(rawName: string, type: MessageFileType) {
  const extension = MESSAGE_FILE_TYPES[type].extension;
  const base = rawName
    .replace(/[\\/]/g, " ")
    .replace(/["\\\x00-\x1f\x7f<>:*?|]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\s]+/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const dot = base.lastIndexOf(".");
  const stem = (dot > 0 ? base.slice(0, dot) : base).trim().slice(0, 100);
  return `${stem || "attachment"}.${extension}`;
}

/** The expiry choices for a file sent as a private link (#178). */
export const DOCUMENT_LINK_EXPIRY_DAYS = [7, 30, 90] as const;

/**
 * A name that plainly says it is a blank or instructions, not somebody's record. The wording has to sit where a title
 * would ("How to ...", "Blank medical ...", "... form blank", "Insurance guide"), so that a surname such as Blank or
 * Guide does not clear the whole name. A year, version or "final" may come before or after.
 */
const HOW_TO_DOCUMENT_NAME = new RegExp(
  [
    String.raw`^(?:\d+ )?(?:how to|instructions for|guide to|template)\b`,
    String.raw`^(?:\d+ )?blank (?:medical|health|immunization|vaccination|consent|insurance|incident|background|sterling|release|form)\b`,
    String.raw`(?:\bform blank|\b(?:templates?|instructions?)|\b(?:record|history|histories|report|check|insurance|consent|release) (?:guides?|guidelines))(?: (?:\d+|v ?\d+|rev ?\d+|draft|final|updated|revised|copy))*$`,
    String.raw`\binstructions for (?:volunteers|staff|parents|clubs|directors)$`,
  ].join("|"),
);
/** "Master Guide" is a club class, not a guide. */
const MASTER_GUIDE = /\bmaster ?guides?\b/g;

const PROTECTED_DOCUMENT_NAMES = [
  /\b(?:medical|health|immunization|vaccination) (?:record|history|histories|report)s?\b/,
  /\bconsent (?:evidence|record)s?\b/,
  // "Sterling Volunteers" results and the checks behind them; the incident and note records.
  /\b(?:background ?check|sterling volunteers (?:report|result)|incident report|restricted note)s?\b/,
  /\binsurance\b/,
];

/** "Signed" anywhere with consent, medical or release, in either order. */
const SIGNED = /\bsigned\b/;
const SIGNED_SUBJECT = /\b(?:consent|medical|release)s?\b/;

/**
 * A file name that says it is a protected record (#178): medical or health records, signed consent, Sterling Volunteers
 * results, insurance, incident reports and restricted notes are never sent by email. Names only: a file's contents are
 * not read. A blank form or a how-to ("Blank medical history form", "How to file an insurance claim") is not one of
 * these, but a name that says "signed" is never treated as a blank.
 */
export function isProtectedDocumentName(name: string) {
  const words = splitIntoWords(name.replace(/\.[A-Za-z0-9]{1,5}$/, ""))
    .replace(/([a-z])([0-9])|([0-9])([a-z])/gi, "$1$3 $2$4")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(MASTER_GUIDE, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  const signed = SIGNED.test(words);
  if (!signed && HOW_TO_DOCUMENT_NAME.test(words)) return false;
  return PROTECTED_DOCUMENT_NAMES.some((pattern) => pattern.test(words)) || (signed && SIGNED_SUBJECT.test(words));
}

export type MessageFileRecord = {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  isInlineImage: boolean;
  /** Null or absent when the file is attached; otherwise it is sent as a private link that lasts this many days. */
  linkExpiryDays?: number | null;
  versionNumber?: number;
  createdAt: string;
  /** The staff-only route that serves the file. */
  url: string;
};

export function messageFileUrl(eventId: string, fileId: string, disposition: "inline" | "attachment" = "attachment") {
  return `/api/events/${encodeURIComponent(eventId)}/message-files/${encodeURIComponent(fileId)}${disposition === "inline" ? "?disposition=inline" : ""}`;
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}

/** The scheme an uploaded image uses in a body: `![alt](msgfile:<id>)`. Delivery swaps it for a `cid:` part. */
export const MESSAGE_FILE_SCHEME = "msgfile:";
export const MESSAGE_FILE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Every uploaded image a rendered HTML body embeds, in order, without repeats. */
export function messageFileIdsInHtml(html: string) {
  const ids: string[] = [];
  for (const match of html.matchAll(/<img src="msgfile:([A-Za-z0-9_-]{8,64})"/g)) {
    if (!ids.includes(match[1])) ids.push(match[1]);
  }
  return ids;
}

/** Every uploaded image a Markdown body refers to, in order, without repeats. */
export function messageFileIdsInMarkdown(markdown: string) {
  const ids: string[] = [];
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(msgfile:([A-Za-z0-9_-]{8,64})\)/g)) {
    if (!ids.includes(match[1])) ids.push(match[1]);
  }
  return ids;
}

/**
 * A highlighted callout (#837) is written as a `:::callout` line, its Markdown, and a closing `:::` line. In plain text
 * the fence lines carry nothing, so only the paired lines are dropped and the text between them is kept. A line that
 * is not part of such a pair is left exactly as written.
 */
export function unwrapCalloutFences(value: string) {
  // Line by line, each line trimmed before it is matched, exactly as the HTML renderer decides what a callout is.
  const lines = value.split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() === ":::callout") {
      const close = lines.findIndex((candidate, at) => at > index && candidate.trim() === ":::");
      if (close > index) {
        kept.push(...lines.slice(index + 1, close));
        index = close;
        continue;
      }
    }
    kept.push(lines[index]);
  }
  return kept.join("\n");
}

/**
 * The plain-text form of a body source. An embedded image has no text equivalent but its description, and a button
 * link is an ordinary link; neither marker syntax should reach someone reading the fallback part.
 */
export function plainTextFromMessageSource(text: string) {
  return text
    .replace(/!\[([^\]]*)\]\(msgfile:[A-Za-z0-9_-]{8,64}\)/g, (match, alt: string) => (alt.trim() ? `[Image: ${alt.trim()}]` : ""))
    .replace(/(\[[^\]]+\]\([^()\s]+\))\{\.button\}/g, "$1");
}

/**
 * An announcement body for a public or attendee page, which shows text and never the files (they resolve only on the
 * staff route). A picture shows as its description, "[Image: alt]", or nothing when it has none; a `{.button}` marker
 * is dropped. Safe on any text, so it can be applied wherever a body is shown as plain text.
 */
export function announcementBodyForDisplay(text: string) {
  return unwrapCalloutFences(plainTextFromMessageSource(text)).replace(/\n{3,}/g, "\n\n").trim();
}

export type AttachmentTotalsIssue = { code: "TOO_MANY" | "TOTAL_TOO_LARGE"; message: string };

/** Whether a set of attachments fits the per-message limits. Inline images are checked separately. */
export function attachmentSetIssue(files: ReadonlyArray<{ sizeBytes: number }>): AttachmentTotalsIssue | null {
  if (files.length > MAX_MESSAGE_ATTACHMENT_COUNT) {
    return { code: "TOO_MANY", message: `Attach at most ${MAX_MESSAGE_ATTACHMENT_COUNT} files to one message.` };
  }
  const total = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  if (total > MAX_MESSAGE_ATTACHMENTS_TOTAL_BYTES) {
    return {
      code: "TOTAL_TOO_LARGE",
      message: `Attachments may total ${formatFileSize(MAX_MESSAGE_ATTACHMENTS_TOTAL_BYTES)} or less; these total ${formatFileSize(total)}.`,
    };
  }
  return null;
}

/** The most attachments and pictures one event may store, so an upload loop cannot fill the disk (#824). */
export const MAX_MESSAGE_FILES_PER_EVENT = 200;

/**
 * The default size, in MB, of everything one event may keep as message files (#845). This is an operating choice, not a
 * rule of the system, so `MESSAGE_FILE_EVENT_QUOTA_MB` changes it; this is only what a deployment gets when it sets nothing.
 */
export const DEFAULT_MESSAGE_FILE_EVENT_QUOTA_MB = 200;
/** How long an unreferenced file is left alone before the sweep may remove it. `MESSAGE_FILE_SWEEP_GRACE_HOURS` changes it. */
export const DEFAULT_MESSAGE_FILE_SWEEP_GRACE_HOURS = 72;
/** The shortest grace period any setting can produce, so a form someone has had open overnight keeps its uploads. */
export const MIN_MESSAGE_FILE_SWEEP_GRACE_HOURS = 24;
/** How long an upload may hold its reservation before the sweep treats it as abandoned. */
export const MESSAGE_FILE_RESERVATION_TTL_MS = 60 * 60 * 1000;

/** The grace period a setting asks for, never below the floor. A missing or unusable value gives the default. */
export function effectiveSweepGraceHours(configured: number | null | undefined) {
  if (configured === null || configured === undefined || !Number.isFinite(configured)) return DEFAULT_MESSAGE_FILE_SWEEP_GRACE_HOURS;
  return Math.max(MIN_MESSAGE_FILE_SWEEP_GRACE_HOURS, Math.floor(configured));
}

/** Whether the pictures a body embeds fit the per-message count and total. Checked when staff save, so delivery never drops one. */
export function inlineImageSetIssue(files: ReadonlyArray<{ sizeBytes: number }>): AttachmentTotalsIssue | null {
  if (files.length > MAX_INLINE_IMAGES_PER_MESSAGE) {
    return { code: "TOO_MANY", message: `A message may embed at most ${MAX_INLINE_IMAGES_PER_MESSAGE} pictures.` };
  }
  const total = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  if (total > MAX_INLINE_IMAGES_TOTAL_BYTES) {
    return {
      code: "TOTAL_TOO_LARGE",
      message: `The pictures in a message may total ${formatFileSize(MAX_INLINE_IMAGES_TOTAL_BYTES)} or less; these total ${formatFileSize(total)}.`,
    };
  }
  return null;
}

/**
 * A stored file could not be read for delivery. The message is generic on purpose: it reaches the delivery log and
 * must never carry a filesystem path. `retryable` is true only for a transient I/O condition (EIO, EMFILE, ...);
 * a missing file or a hash mismatch is final.
 */
export class MessageFileDeliveryError extends Error {
  constructor(
    public readonly code: "ATTACHMENT_MISSING" | "ATTACHMENT_CHANGED" | "ATTACHMENT_UNREADABLE",
    public readonly retryable: boolean,
  ) {
    super(code === "ATTACHMENT_UNREADABLE"
      ? "A file attached to this message could not be read, so it was not sent."
      : code === "ATTACHMENT_MISSING"
        ? "A file attached to this message is no longer available, so it was not sent."
        : "A file attached to this message no longer matches what was uploaded, so it was not sent.");
    this.name = "MessageFileDeliveryError";
  }
}
