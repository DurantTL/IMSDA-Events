import { createHash } from "node:crypto";
import { z } from "zod";
import {
  hasControlCharacters,
  normalizeClubMessageBody,
  normalizeClubMessageSubject,
} from "@/modules/club-messages/domain";
import { CLUB_MESSAGE_BODY_MAX, CLUB_MESSAGE_REQUEST_ID_MAX, CLUB_MESSAGE_SUBJECT_MAX } from "@/modules/club-messages/labels";
import { YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY } from "@/modules/communications/email-preferences";
import { parseYouthQuery, type YouthFilters } from "@/modules/youth-directory/domain";

/**
 * Messages from the conference youth director to families (#1685), as pure rules. A Youth Admin picks a group with the
 * directory's own filters and writes one plain-text message; it goes only to the families who agreed to direct contact,
 * through the ordinary email outbox, after a preview that shows how many families it reaches and the words as sent.
 * Every send is a person pressing Send: nothing here sends, schedules or repeats anything.
 *
 * The body is the sender's own words as plain text. It is never read as markup: the email layout escapes it.
 */

export { YOUTH_DIRECTOR_MESSAGE_TEMPLATE_KEY };
export const YOUTH_MESSAGE_SUBJECT_MAX = CLUB_MESSAGE_SUBJECT_MAX;
export const YOUTH_MESSAGE_BODY_MAX = CLUB_MESSAGE_BODY_MAX;
export const YOUTH_MESSAGE_REQUEST_ID_MAX = CLUB_MESSAGE_REQUEST_ID_MAX;

/**
 * The one switch for messages to families. OFF unless `YOUTH_DIRECTOR_MESSAGING` is exactly "on" (any other value, or unset,
 * is off). While off the page says so and the preview and send routes refuse and send nothing. Turned on only after Caleb
 * approves the email wording (docs/SITE-RULES.md A13).
 */
export function youthDirectorMessagingEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.YOUTH_DIRECTOR_MESSAGING === "on";
}

export const YOUTH_MESSAGING_OFF_NOTE = "Messaging to families is not switched on yet.";

/** At most this many youth director messages in any 24 hours, however many requests; the routes also rate-limit. */
export const YOUTH_MESSAGES_PER_DAY = 5;

/** A count of people left out is shown only from this many up, so a small number cannot point at one person. */
export const YOUTH_LEFT_OUT_DISPLAY_MINIMUM = 3;

export function displayYouthLeftOut(count: number) {
  return count >= YOUTH_LEFT_OUT_DISPLAY_MINIMUM ? count : 0;
}

/** The directory's filters without the consent filter: a message always goes to agreed families only, whatever is chosen. */
export function messageFilters(filters: YouthFilters): YouthFilters {
  return { ...filters, directContact: null };
}

/** The fixed choices a message was sent for, for its record: only values the directory offers (or a club id), never free text. */
export function messageFilterRecord(filters: YouthFilters): Record<string, string> {
  return Object.fromEntries(Object.entries(messageFilters(filters)).filter(([, value]) => Boolean(value))) as Record<string, string>;
}

const filtersSchema = z.record(z.string(), z.string().max(64)).default({}).transform((value) => messageFilters(parseYouthQuery(value).filters));

export const youthMessagePreviewSchema = z.object({
  filters: filtersSchema,
  subject: z.string().max(YOUTH_MESSAGE_SUBJECT_MAX * 4, `The subject can be at most ${YOUTH_MESSAGE_SUBJECT_MAX} characters.`).default(""),
  body: z.string().max(YOUTH_MESSAGE_BODY_MAX * 2, `The message can be at most ${YOUTH_MESSAGE_BODY_MAX} characters.`).default(""),
}).strict().superRefine((value, ctx) => {
  if (normalizeClubMessageSubject(value.subject).length > YOUTH_MESSAGE_SUBJECT_MAX) ctx.addIssue({ code: "custom", path: ["subject"], message: `The subject can be at most ${YOUTH_MESSAGE_SUBJECT_MAX} characters.` });
  if (normalizeClubMessageBody(value.body).length > YOUTH_MESSAGE_BODY_MAX) ctx.addIssue({ code: "custom", path: ["body"], message: `The message can be at most ${YOUTH_MESSAGE_BODY_MAX} characters.` });
  if (hasControlCharacters(value.subject)) ctx.addIssue({ code: "custom", path: ["subject"], message: "The subject can't hold line breaks or control characters." });
  if (hasControlCharacters(value.body)) ctx.addIssue({ code: "custom", path: ["body"], message: "The message can't hold control characters." });
});

export const youthMessageSendSchema = z.object({
  /** The browser's own id for this press of Send; a repeat of the same id returns the first result instead of sending again. */
  requestId: z.string().trim().min(8, "Reload the page and try again.").max(YOUTH_MESSAGE_REQUEST_ID_MAX, "Reload the page and try again.").regex(/^[A-Za-z0-9_-]+$/, "Reload the page and try again."),
  /** The number of families the preview showed. A send that would reach more families than this is refused: preview again. */
  familyCount: z.number().int("Preview again.").min(0, "Preview again.").max(1_000_000, "Preview again."),
  filters: filtersSchema,
  subject: z.string()
    .transform(normalizeClubMessageSubject)
    .pipe(z.string()
      .min(1, "Enter a subject.")
      .max(YOUTH_MESSAGE_SUBJECT_MAX, `The subject can be at most ${YOUTH_MESSAGE_SUBJECT_MAX} characters.`)
      .refine((value) => !hasControlCharacters(value), "The subject can't hold line breaks or control characters.")),
  body: z.string()
    .transform(normalizeClubMessageBody)
    .pipe(z.string()
      .min(1, "Write a message.")
      .max(YOUTH_MESSAGE_BODY_MAX, `The message can be at most ${YOUTH_MESSAGE_BODY_MAX} characters.`)
      .refine((value) => !hasControlCharacters(value), "The message can't hold control characters.")),
}).strict();

export type YouthMessageSendInput = z.infer<typeof youthMessageSendSchema>;

/** A fingerprint of what a send says and which group it is for, so a retry with the same request id but other content is told apart. */
export function youthMessageContentHash(input: { subject: string; body: string; filters: YouthFilters }) {
  const filters = messageFilterRecord(input.filters);
  return createHash("sha256").update(JSON.stringify([
    normalizeClubMessageSubject(input.subject),
    normalizeClubMessageBody(input.body),
    Object.keys(filters).sort().map((key) => [key, filters[key]]),
  ])).digest("hex");
}

/** One outbox key per message and address, so a repeat of the same message cannot queue a second copy to anyone. */
export function youthMessageIdempotencyKey(messageId: string, email: string) {
  return `youth-director-message:${messageId}:${email.trim().toLowerCase()}`;
}

/**
 * The words of one email: the sender's subject and text, then a plain footer that says who sent it and what the unsubscribe link does. The footer wording is a draft for Caleb to approve. Text only; the layout escapes it when it builds the HTML part.
 */
export function youthMessageEmail(input: { subject: string; body: string; senderName: string; productName: string }) {
  const sender = input.senderName.trim();
  // The "why you got this" sentence is the layout's line under the message (email-layout.ts), so it is not repeated here.
  const footer = [
    `Sent by ${sender || "the conference youth director"} for the conference youth ministry through ${input.productName}.`,
    "The unsubscribe link at the end of this email stops all announcements and reminders from the conference, not only these messages. To stop only these messages, ask your club director to remove the direct-contact choice for your child.",
  ].join("\n");
  return {
    subject: `Youth director: ${normalizeClubMessageSubject(input.subject)}`,
    bodyText: `${normalizeClubMessageBody(input.body)}\n\n${footer}`,
  };
}

/** What the page says a send would reach, from the directory's own consent counts. */
export type YouthMessageReach = {
  /** Youth in the chosen group. */
  inGroup: number;
  /** Of those, youth whose family agreed to direct contact. */
  agreed: number;
  /** Youth in the group who are not reached: declined, removed, or never asked. */
  notReached: number;
};

export function youthMessageReach(counts: { agreed: number; declined: number; notAsked: number; total: number }): YouthMessageReach {
  return { inGroup: counts.total, agreed: counts.agreed, notReached: counts.declined + counts.notAsked };
}
