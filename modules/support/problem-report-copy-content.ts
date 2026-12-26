import { escapeHtml } from "@/modules/communications/email-html";
import type { SupportKind } from "@/modules/support/problem-report-domain";

/**
 * The emailed copy of a problem report (#1715): our own short text, the reference, and the person's own words in ONE quoted
 * block. Nothing else: no page, no browser, no ids, no technical details.
 *
 * The person's words are untrusted. They are never run through the plain-text-to-HTML renderer (which would turn blank-line
 * paragraphs into our styled paragraphs, a short line over text into a note box, and `Label: <our address>` into a button),
 * so the HTML is built here: their text is escaped, line breaks become `<br>`, and it sits inside a single bordered quote
 * block with no link, button, note or heading processing. The plain-text part prefixes every line with "> " so it reads as
 * a quote too; delivery leaves that text part word for word.
 */
const INK = "#22333b";
const MUTED = "#4a5b63";
const PARAGRAPH = `margin:0 0 14px;font-size:15px;line-height:1.6;color:${INK};`;

function normalizeMessage(message: string) {
  return message.replace(/\r\n?/g, "\n").trim();
}

const COPY_WORDS: Record<SupportKind, { thanks: string; subject: string; has: string }> = {
  PROBLEM: { thanks: "telling us about a problem", subject: "Your problem report", has: "your report" },
  QUESTION: { thanks: "your question", subject: "Your question", has: "your question" },
  IDEA: { thanks: "your idea", subject: "Your feature idea", has: "your idea" },
};

export function problemReportCopyEmailContent(input: { reference: string; message: string; productName: string; kind?: SupportKind }) {
  const kindWords = COPY_WORDS[input.kind ?? "PROBLEM"];
  const words = normalizeMessage(input.message);
  const intro = `Thank you for ${kindWords.thanks}. Your reference number is ${input.reference}. Keep it if you write to us about this.`;
  const outro = `The IT team has ${kindWords.has}. If we need more, we will write to this address.`;
  const bodyText = [
    "Hello,",
    "",
    intro,
    "",
    "What you wrote:",
    "",
    ...words.split("\n").map((line) => (line ? `> ${line}` : ">")),
    "",
    outro,
    "",
    input.productName,
  ].join("\n");
  const bodyHtml = [
    `<p style="${PARAGRAPH}">Hello,</p>`,
    `<p style="${PARAGRAPH}">${escapeHtml(intro)}</p>`,
    `<p style="margin:0 0 6px;font-size:14px;line-height:1.4;color:${MUTED};">What you wrote:</p>`,
    `<blockquote style="margin:0 0 16px;padding:10px 14px;border:1px solid #c9d3d8;border-left:4px solid #8aa0ab;border-radius:6px;font-size:15px;line-height:1.5;color:${INK};white-space:normal;word-break:break-word;">${escapeHtml(words).replace(/\n/g, "<br>")}</blockquote>`,
    `<p style="${PARAGRAPH}">${escapeHtml(outro)}</p>`,
    `<p style="${PARAGRAPH}">${escapeHtml(input.productName)}</p>`,
  ].join("\n");
  return { subject: `${kindWords.subject} ${input.reference}`, bodyText, bodyHtml };
}

/**
 * The team's reply, emailed to the one person who sent the request. Same plain build as the copy above: our own short
 * text and the reply in one quoted block, with no Markdown processing. The sender's own words are not repeated, so this
 * can't be used to mail text to a stranger. `link` is given only to someone who can read the request while signed in.
 */
export type CopiedAdult = "parent" | "director" | "adult";

const copiedAdultText: Record<CopiedAdult, string> = { parent: "your parent or guardian", director: "your club director", adult: "another adult" };

export function supportReplyEmailContent(input: { reference: string; reply: string; productName: string; completed: boolean; link: string | null; copiedTo?: CopiedAdult | null }) {
  const words = normalizeMessage(input.reply);
  const intro = `We have replied about ${input.reference}.${input.completed ? " We have marked it completed." : ""}`;
  const outro = input.link
    ? "To answer, sign in and open your requests:"
    : "To answer, write to the help address and include the reference above.";
  const copied = input.copiedTo ? `A copy of this reply is also being sent to ${copiedAdultText[input.copiedTo]}.` : null;
  const bodyText = [
    "Hello,", "", intro, "",
    ...quoted(words),
    "", ...(copied ? [copied, ""] : []), outro, ...(input.link ? [input.link] : []), "", input.productName,
  ].join("\n");
  const bodyHtml = [
    `<p style="${PARAGRAPH}">Hello,</p>`,
    `<p style="${PARAGRAPH}">${escapeHtml(intro)}</p>`,
    quoteHtml(words),
    ...(copied ? [`<p style="${PARAGRAPH}">${escapeHtml(copied)}</p>`] : []),
    `<p style="${PARAGRAPH}">${escapeHtml(outro)}</p>`,
    ...(input.link ? [`<p style="${PARAGRAPH}"><a href="${escapeHtml(input.link)}">See your requests</a></p>`] : []),
    `<p style="${PARAGRAPH}">${escapeHtml(input.productName)}</p>`,
  ].join("\n");
  return { subject: `Reply to your request ${input.reference}`, bodyText, bodyHtml };
}

const quoted = (words: string) => words.split("\n").map((line) => (line ? `> ${line}` : ">"));

const quoteHtml = (words: string) => `<blockquote style="margin:0 0 16px;padding:10px 14px;border:1px solid #c9d3d8;border-left:4px solid #8aa0ab;border-radius:6px;font-size:15px;line-height:1.5;color:${INK};white-space:normal;word-break:break-word;">${escapeHtml(words).replace(/\n/g, "<br>")}</blockquote>`;

/** The same reply, to the parent or club director of a sender under 18. It names the sender and no one else. */
export function supportReplyCopyContent(input: { reference: string; reply: string; productName: string; name: string | null; recognized?: boolean }) {
  const words = normalizeMessage(input.reply);
  // With only an address to go on, it says no more than the records show.
  const intro = input.name
    ? `${input.name} is under 18 and wrote to the conference youth director. You are getting a copy of the reply about ${input.reference}.`
    : input.recognized === false
      // Chosen by the replier, with nothing on file about the sender.
      ? `The conference youth director is copying you on the reply about ${input.reference}.`
      : `A request to the conference youth director came from an address listed for a young person. You are getting a copy of the reply about ${input.reference}.`;
  const outro = "If you have questions, write to the help address and include the reference above.";
  const bodyText = ["Hello,", "", intro, "", ...quoted(words), "", outro, "", input.productName].join("\n");
  const bodyHtml = [
    `<p style="${PARAGRAPH}">Hello,</p>`,
    `<p style="${PARAGRAPH}">${escapeHtml(intro)}</p>`,
    quoteHtml(words),
    `<p style="${PARAGRAPH}">${escapeHtml(outro)}</p>`,
    `<p style="${PARAGRAPH}">${escapeHtml(input.productName)}</p>`,
  ].join("\n");
  return { subject: input.name ? `Copy of a reply to ${input.name}: ${input.reference}` : `Copy of a reply: ${input.reference}`, bodyText, bodyHtml };
}

/** Tells a youth director or Clubs Administrator that a request is waiting. It holds none of the sender's words. */
export function supportAssignedEmailContent(input: { reference: string; productName: string; link: string }) {
  const intro = `A support request for you is waiting: ${input.reference}. There may be others.`;
  const bodyText = ["Hello,", "", intro, "", "Sign in to read and answer it:", input.link, "", input.productName].join("\n");
  const bodyHtml = [
    `<p style="${PARAGRAPH}">Hello,</p>`,
    `<p style="${PARAGRAPH}">${escapeHtml(intro)}</p>`,
    `<p style="${PARAGRAPH}"><a href="${escapeHtml(input.link)}">Sign in to read and answer it</a></p>`,
    `<p style="${PARAGRAPH}">${escapeHtml(input.productName)}</p>`,
  ].join("\n");
  return { subject: `A support request is waiting: ${input.reference}`, bodyText, bodyHtml };
}
