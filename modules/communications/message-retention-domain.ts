/**
 * Message history retention (#179), the parts a screen or a test may import. Sent messages are kept for one year; an
 * event's messages are kept until the event also ended more than a year ago, so each event runs on its own clock.
 */

export const MESSAGE_RETENTION_YEARS = 1;

/** Told to staff on every message history screen. */
export const MESSAGE_RETENTION_NOTE = "Messages are deleted after one year, and never sooner than one year after their event ends.";

/** A club's messages belong to no event. */
export const CLUB_MESSAGE_RETENTION_NOTE = "Sent messages are deleted after one year.";

/** Shown in place of the text of a row whose content was removed. */
export const REMOVED_CONTENT_NOTE = "The content was deleted after one year";

/**
 * The subject of a row whose content was removed while the row itself has to stay (an invoice's send record, or the
 * only record of a bounce or spam complaint). Such a row is never sent again.
 */
export const REMOVED_MESSAGE_SUBJECT = "Removed after one year";
export const REMOVED_RECIPIENT = "address removed";

export function isRemovedMessage(message: { subject?: string; subjectSnapshot?: string }) {
  return (message.subjectSnapshot ?? message.subject) === REMOVED_MESSAGE_SUBJECT;
}

/**
 * The calendar day, in `timeZone`, one year before `now`. Something dated before this day is more than a year old.
 * February 29 counts back to February 28, which keeps the record a day longer.
 */
export function messageRetentionCutoffDay(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)!.value;
  const day = value("month") === "02" && value("day") === "29" ? "28" : value("day");
  return `${Number(value("year")) - MESSAGE_RETENTION_YEARS}-${value("month")}-${day}`;
}
