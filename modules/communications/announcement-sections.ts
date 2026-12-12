/**
 * Ready-made sections for an event announcement (#837).
 *
 * An announcement can be written as one Markdown message (the original way, unchanged) or built from a short list of
 * sections: text, schedule cards, a photo with a caption, a scripture verse, a message from a leader and a highlighted
 * callout. The list is stored as a small versioned payload next to the announcement, and is compiled to ordinary
 * Markdown by `compileSectionsToMarkdown`. That Markdown is what the announcement's `body` holds, so the email's HTML
 * part, its plain-text part, the send check, the outbox snapshot and the public feed all keep using the one renderer
 * and the one escaping path they already use. Staff never type HTML, and a section cannot carry markup.
 *
 * The one new piece of syntax is the callout fence (`:::callout` ... `:::`), which `email-html.ts` understands.
 *
 * Pure: no database and no server-only imports, so the composer, the API and the display code share these rules.
 */

import { z } from "zod";
import { isApprovedImageSource, isApprovedLinkTarget } from "@/modules/communications/send-check";
import { MESSAGE_FILE_ID_PATTERN, MESSAGE_FILE_SCHEME, unwrapCalloutFences } from "@/modules/communications/message-file-rules";
import { markdownToPlainText } from "@/modules/communications/email-html";

export const ANNOUNCEMENT_SECTIONS_VERSION = 1;

export const SECTION_TYPES = ["text", "schedule", "photo", "scripture", "leader", "callout"] as const;
export type AnnouncementSectionType = (typeof SECTION_TYPES)[number];

export const SECTION_TYPE_LABELS: Readonly<Record<AnnouncementSectionType, string>> = {
  text: "Text",
  schedule: "Schedule or event cards",
  photo: "Photo with caption",
  scripture: "Scripture verse",
  leader: "Message from a leader",
  callout: "Highlighted callout",
};

export const SECTION_LIMITS = {
  /** Sections in one announcement. */
  sections: 20,
  /** Cards in one schedule section. */
  cards: 12,
  /** A name, title, date, place, reference or caption. */
  short: 160,
  /** A longer text: a paragraph, a message, a card description. */
  long: 1200,
  url: 500,
  /** The compiled Markdown. The plain message keeps its own, smaller limit (2000). */
  compiledBody: 6000,
} as const;

/** The message limit when an announcement is written as plain Markdown, unchanged by sections. */
export const LEGACY_ANNOUNCEMENT_BODY_MAX = 2000;

const idField = z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/);
const short = z.string().max(SECTION_LIMITS.short * 4).default("");
const long = z.string().max(SECTION_LIMITS.long * 4).default("");
const url = z.string().max(SECTION_LIMITS.url * 2).default("");

const cardSchema = z.object({
  id: idField,
  name: short,
  when: short,
  place: short,
  description: long,
  linkUrl: url,
  linkLabel: short,
});

const sectionSchema = z.discriminatedUnion("type", [
  z.object({ id: idField, type: z.literal("text"), text: long }),
  z.object({ id: idField, type: z.literal("schedule"), title: short, cards: z.array(cardSchema).max(SECTION_LIMITS.cards * 2) }),
  z.object({ id: idField, type: z.literal("photo"), src: url, alt: short, caption: short }),
  z.object({ id: idField, type: z.literal("scripture"), text: long, reference: short }),
  z.object({ id: idField, type: z.literal("leader"), name: short, title: short, message: long, photoSrc: url }),
  z.object({ id: idField, type: z.literal("callout"), title: short, text: long }),
]);

/**
 * The stored payload. `version` is checked on read: a payload from a newer build is refused rather than guessed at,
 * and the announcement's compiled `body` still renders.
 */
export const announcementSectionsSchema = z.object({
  version: z.literal(ANNOUNCEMENT_SECTIONS_VERSION),
  sections: z.array(sectionSchema).max(SECTION_LIMITS.sections * 2),
});

export type AnnouncementSection = z.infer<typeof sectionSchema>;
export type AnnouncementScheduleCard = z.infer<typeof cardSchema>;
export type AnnouncementSectionsPayload = z.infer<typeof announcementSectionsSchema>;

/** A payload read from storage or a request, or null when it is absent or not a version this build understands. */
export function parseAnnouncementSections(value: unknown): AnnouncementSectionsPayload | null {
  if (value === null || value === undefined) return null;
  const parsed = announcementSectionsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

let idCounter = 0;
export function newSectionId() {
  idCounter += 1;
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `s${random}${idCounter}`;
}

export function blankCard(): AnnouncementScheduleCard {
  return { id: newSectionId(), name: "", when: "", place: "", description: "", linkUrl: "", linkLabel: "" };
}

export function blankSection(type: AnnouncementSectionType): AnnouncementSection {
  const id = newSectionId();
  switch (type) {
    case "text": return { id, type, text: "" };
    case "schedule": return { id, type, title: "", cards: [blankCard()] };
    case "photo": return { id, type, src: "", alt: "", caption: "" };
    case "scripture": return { id, type, text: "", reference: "" };
    case "leader": return { id, type, name: "", title: "", message: "", photoSrc: "" };
    case "callout": return { id, type, title: "", text: "" };
  }
}

/** Moves one section; out of range or no-op moves return the same array. Used by the Up and Down buttons. */
export function moveSection<T>(items: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from === to) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

// ---------------------------------------------------------------------------------------------------------------------
// Compiling to Markdown
// ---------------------------------------------------------------------------------------------------------------------

function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

/** Paragraphs separated by blank lines, each line trimmed; line breaks inside a paragraph are kept. */
function paragraphsOf(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.split("\n").map((line) => line.trim()).filter(Boolean).join("\n"))
    .filter(Boolean);
}

/** Emphasis markers are only wrapped around text that has none of its own, so they cannot pair up wrongly. */
function italic(value: string) {
  return /[*_]/.test(value) ? value : `_${value}_`;
}

export function leaderPhotoAlt(name: string) {
  const person = oneLine(name);
  return person ? `Photo of ${person}` : "Photo";
}

function compileSection(section: AnnouncementSection): string {
  switch (section.type) {
    case "text":
      return paragraphsOf(section.text).join("\n\n");
    case "schedule": {
      const title = oneLine(section.title);
      const cards = section.cards.map((card) => {
        const name = oneLine(card.name);
        const whenPlace = [oneLine(card.when), oneLine(card.place)].filter(Boolean).join(" · ");
        const description = oneLine(card.description);
        const link = card.linkUrl.trim();
        const label = oneLine(card.linkLabel) || "More information";
        return [name ? `**${name}**` : "", whenPlace, description, link ? `[${label}](${link})` : ""].filter(Boolean).join("\n");
      }).filter(Boolean);
      return [title ? `### ${title}` : "", ...cards].filter(Boolean).join("\n\n");
    }
    case "photo": {
      const src = section.src.trim();
      const caption = oneLine(section.caption);
      return [src ? `![${oneLine(section.alt)}](${src})` : "", caption ? italic(caption) : ""].filter(Boolean).join("\n\n");
    }
    case "scripture": {
      const verse = oneLine(section.text);
      const reference = oneLine(section.reference);
      return [verse ? italic(`“${verse}”`) : "", reference ? `— ${reference}` : ""].filter(Boolean).join("\n");
    }
    case "leader": {
      const name = oneLine(section.name);
      const photo = section.photoSrc.trim();
      const signature = [name ? `**${name}**` : "", oneLine(section.title)].filter(Boolean).join("\n");
      return [
        photo ? `![${leaderPhotoAlt(name)}](${photo})` : "",
        paragraphsOf(section.message).join("\n\n"),
        signature,
      ].filter(Boolean).join("\n\n");
    }
    case "callout": {
      const title = oneLine(section.title);
      const inner = [title ? `**${title}**` : "", ...paragraphsOf(section.text)].filter(Boolean).join("\n\n");
      return inner ? `:::callout\n${inner}\n:::` : "";
    }
  }
}

/** The announcement's Markdown message: each section compiled, one blank line between them. */
export function compileSectionsToMarkdown(payload: AnnouncementSectionsPayload) {
  return payload.sections.map(compileSection).filter(Boolean).join("\n\n");
}

/**
 * The message as one plain Markdown message, for "Switch to plain text": the compiled text without the callout fence
 * lines (the callout's own text is kept). `tooLong` is set when the result is over the plain message's limit, in which
 * case the switch would leave a draft that cannot be saved.
 */
export function sectionsToPlainMessage(payload: AnnouncementSectionsPayload) {
  const body = unwrapCalloutFences(compileSectionsToMarkdown(payload));
  const length = Array.from(body).length;
  return { body, length, tooLong: length > LEGACY_ANNOUNCEMENT_BODY_MAX };
}

/**
 * What a public page or an account banner shows: the compiled message as plain text, the same flattening the email's
 * text part gets, with picture markup reduced to its description.
 */
export function sectionsDisplayText(payload: AnnouncementSectionsPayload) {
  const withoutPictureMarkup = compileSectionsToMarkdown(payload).replace(
    /!\[([^\]\n]*)\]\(([^)\s]+)\)/g,
    (_match, alt: string) => (alt.trim() ? `[Image: ${alt.trim()}]` : ""),
  );
  return markdownToPlainText(withoutPictureMarkup).replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * The text a feed shows for an announcement: the sections as plain text when it has them, otherwise its body exactly as
 * before. An unreadable payload falls back to the body, which is always the compiled message.
 */
export function announcementDisplaySource(announcement: { body: string; sections?: unknown }) {
  const payload = parseAnnouncementSections(announcement.sections ?? null);
  return payload ? sectionsDisplayText(payload) : announcement.body;
}

// ---------------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------------

export type AnnouncementSectionIssue = {
  /** Position in the list, or null for the list as a whole. */
  sectionIndex: number | null;
  sectionId: string | null;
  /** The field name inside the section (and card, as `cards.2.name`), for a "Go to" link. */
  field: string;
  message: string;
};

/** A line that starts like Markdown structure would change what the section compiles to. */
const STRUCTURAL_LINE = /^(?:#|[-*>]|\d+[.)]\s|:::|_{3,}$)/;
/** A text section is Markdown (headings, lists, links), so only the callout fence could break its neighbours. */
const FENCE_LINE = /^:::/;

/** Inline picture or link syntax typed into a field that should only hold words. */
const INLINE_MARKUP = /!\[|\]\(/;

/** Brackets end a link or a picture description early. */
const BRACKETS = /[[\]]/;

export type ValidateSectionsOptions = {
  /** The event's uploaded pictures. When given, a `msgfile:` picture not in the list is reported as missing. */
  knownImageIds?: ReadonlySet<string>;
};

function publicHttpsUrl(raw: string) {
  const target = raw.trim();
  if (!target.toLowerCase().startsWith("https://")) return false;
  if (/[\s()<>"']/.test(target)) return false;
  // The same check a photo address gets: https only, no username or password, no private or local host.
  return isApprovedLinkTarget(target) && isApprovedImageSource(target);
}

export function validateAnnouncementSections(
  payload: AnnouncementSectionsPayload,
  options: ValidateSectionsOptions = {},
): AnnouncementSectionIssue[] {
  const issues: AnnouncementSectionIssue[] = [];
  if (payload.sections.length === 0) {
    issues.push({ sectionIndex: null, sectionId: null, field: "sections", message: "Add at least one section, or write the message as plain text." });
  }
  if (payload.sections.length > SECTION_LIMITS.sections) {
    issues.push({ sectionIndex: null, sectionId: null, field: "sections", message: `Use at most ${SECTION_LIMITS.sections} sections in one announcement.` });
  }

  payload.sections.forEach((section, sectionIndex) => {
    const label = `${SECTION_TYPE_LABELS[section.type]} ${sectionIndex + 1}`;
    const add = (field: string, message: string) => issues.push({ sectionIndex, sectionId: section.id, field, message: `${label}: ${message}` });

    const checkText = (field: string, name: string, value: string, options: { required?: boolean; multiline?: boolean; max?: number; brackets?: boolean; markdown?: boolean }) => {
      const max = options.max ?? (options.multiline ? SECTION_LIMITS.long : SECTION_LIMITS.short);
      const trimmed = value.trim();
      if (options.required && !trimmed) {
        add(field, `${name} is empty. Fill it in or remove the section.`);
        return;
      }
      if (!trimmed) return;
      if (Array.from(trimmed).length > max) add(field, `${name} is too long (${Array.from(trimmed).length} characters; the limit is ${max}).`);
      if (!options.multiline && /[\r\n]/.test(trimmed)) add(field, `${name} must be on one line.`);
      if (options.brackets && BRACKETS.test(trimmed)) add(field, `${name} cannot contain [ or ].`);
      else if (!options.markdown && INLINE_MARKUP.test(trimmed)) add(field, `${name} cannot contain ![ or ](. Pictures and links have their own fields.`);
      const startsLikeMarkdown = trimmed.split(/\r?\n/).some((line) => (options.markdown ? FENCE_LINE : STRUCTURAL_LINE).test(line.trim()));
      if (options.markdown && startsLikeMarkdown) add(field, `${name} has a line that starts with :::, which is reserved. Start the line with a word instead.`);
      else if (startsLikeMarkdown) add(field, `${name} has a line that starts with #, -, *, >, a number and a period, or :::. Start the line with a word instead.`);
    };

    const checkImage = (field: string, name: string, src: string, required: boolean) => {
      const target = src.trim();
      if (!target) {
        if (required) add(field, `Choose a picture or paste an https:// address for ${name}.`);
        return;
      }
      if (BRACKETS.test(target) || /[()]/.test(target)) {
        add(field, `The ${name} address cannot contain brackets or parentheses.`);
        return;
      }
      if (target.startsWith(MESSAGE_FILE_SCHEME)) {
        const id = target.slice(MESSAGE_FILE_SCHEME.length);
        if (!MESSAGE_FILE_ID_PATTERN.test(id)) add(field, `The uploaded picture for ${name} is not valid. Choose it again.`);
        else if (options.knownImageIds && !options.knownImageIds.has(id)) add(field, `The uploaded picture for ${name} is no longer available. Choose another or upload it again.`);
        return;
      }
      if (!isApprovedImageSource(target) || !target.toLowerCase().startsWith("https://")) {
        add(field, `The ${name} must be an uploaded picture or a public https:// address.`);
      }
    };

    switch (section.type) {
      case "text":
        checkText("text", "The text", section.text, { required: true, multiline: true, markdown: true, max: LEGACY_ANNOUNCEMENT_BODY_MAX });
        break;
      case "schedule":
        checkText("title", "The heading", section.title, {});
        if (section.cards.length === 0) add("cards", "Add at least one card.");
        if (section.cards.length > SECTION_LIMITS.cards) add("cards", `Use at most ${SECTION_LIMITS.cards} cards in one schedule section.`);
        section.cards.forEach((card, cardIndex) => {
          const cardLabel = `Card ${cardIndex + 1}`;
          const field = (name: string) => `cards.${cardIndex}.${name}`;
          checkText(field("name"), `${cardLabel} name`, card.name, { required: true });
          checkText(field("when"), `${cardLabel} date and time`, card.when, {});
          checkText(field("place"), `${cardLabel} place`, card.place, {});
          checkText(field("description"), `${cardLabel} description`, card.description, {});
          checkText(field("linkLabel"), `${cardLabel} link label`, card.linkLabel, { brackets: true });
          const link = card.linkUrl.trim();
          if (link && !publicHttpsUrl(link)) add(field("linkUrl"), `${cardLabel} link must be a full https:// address with no spaces or parentheses.`);
          if (!link && card.linkLabel.trim()) add(field("linkUrl"), `${cardLabel} has a link label but no address.`);
        });
        break;
      case "photo":
        checkImage("src", "the photo", section.src, true);
        checkText("alt", "The picture description (alt text)", section.alt, { required: true, brackets: true, max: 125 });
        checkText("caption", "The caption", section.caption, {});
        break;
      case "scripture":
        checkText("text", "The verse", section.text, { required: true });
        checkText("reference", "The reference", section.reference, { required: true });
        break;
      case "leader":
        checkText("name", "The name", section.name, { required: true, brackets: true });
        checkText("title", "The title", section.title, {});
        checkText("message", "The message", section.message, { required: true, multiline: true });
        checkImage("photoSrc", "the photo", section.photoSrc, false);
        break;
      case "callout":
        checkText("title", "The callout heading", section.title, {});
        checkText("text", "The callout text", section.text, { required: true, multiline: true });
        break;
    }
  });

  if (issues.length === 0) {
    const compiled = compileSectionsToMarkdown(payload);
    if (Array.from(compiled).length > SECTION_LIMITS.compiledBody) {
      issues.push({
        sectionIndex: null,
        sectionId: null,
        field: "sections",
        message: `The message is too long (${Array.from(compiled).length} characters; the limit is ${SECTION_LIMITS.compiledBody}). Shorten a section or remove one.`,
      });
    }
  }
  return issues;
}

/** The first few issues as one sentence, for an API error. */
export function describeSectionIssues(issues: readonly AnnouncementSectionIssue[]) {
  return issues.slice(0, 3).map((issue) => issue.message).join(" ");
}

export class AnnouncementSectionsError extends Error {
  readonly code = "INVALID_ANNOUNCEMENT_SECTIONS";
  constructor(readonly issues: AnnouncementSectionIssue[]) {
    super(describeSectionIssues(issues));
    this.name = "AnnouncementSectionsError";
  }
}

/**
 * The one place a save decides what an announcement holds. With sections, the stored message is compiled from them on
 * the server (whatever text the client sent is ignored), so the two can never disagree. Without sections, the message
 * is exactly what was typed and is held to the original limits, so a message with no sections behaves as before.
 */
export function resolveAnnouncementContent(input: { body: string; sections?: unknown }): {
  body: string;
  sections: AnnouncementSectionsPayload | null;
} {
  if (input.sections === undefined || input.sections === null) {
    return { body: input.body, sections: null };
  }
  const payload = parseAnnouncementSections(input.sections);
  if (!payload) {
    throw new AnnouncementSectionsError([{ sectionIndex: null, sectionId: null, field: "sections", message: "These sections are not in a format this version understands. Reload the page and try again." }]);
  }
  const issues = validateAnnouncementSections(payload);
  if (issues.length > 0) throw new AnnouncementSectionsError(issues);
  return { body: compileSectionsToMarkdown(payload), sections: payload };
}
