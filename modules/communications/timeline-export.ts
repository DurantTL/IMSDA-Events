import { toCsv } from "@/modules/reporting/csv";
import { formatInTimeZone } from "@/modules/calendar/conference-format";
import { messageDeliverySummary } from "@/modules/communications/timeline-domain";
import type { RegistrationTimeline } from "@/modules/communications/timeline-repository";
import type { PersonCommunications } from "@/modules/system-admin/person-communications";

/**
 * Communication history as spreadsheet files (#179). Each takes rows the permission-checked loader already shaped, so a
 * withheld subject stays withheld, and no column holds message text. `toCsv` guards every text cell against being read as
 * a formula.
 */
const more = (limit: number) => [`Only the newest ${limit} messages are in this file. Narrow the dates to get older ones.`];

export function registrationTimelineCsv(timeline: RegistrationTimeline, timeZone: string) {
  const at = (value: string | null) => (value ? formatInTimeZone(value, timeZone, { dateStyle: "medium", timeStyle: "short" }) : "");
  const rows: Array<Array<string | number>> = [[
    "Created", "Message type", "Subject", "Recipient", "Email", "Recipient role", "Template", "Scheduled email", "Sent as",
    "Replies go to", "Delivery", "Attempts", "Sent", "Delivered", "Failed", "Resend of message", "Message ID", "Documents",
  ]];
  for (const row of timeline.rows) {
    rows.push([
      at(row.createdAt), row.messageType, row.subject, row.recipientName ?? "", row.recipientEmail, row.recipientRole,
      row.templateVersionLabel, row.batch?.name ?? "", row.senderName, row.replyTo ?? "", messageDeliverySummary(row).label,
      row.attemptCount, at(row.sentAt), at(row.deliveredAt), at(row.failedAt), row.retryOfMessageId ?? "", row.id,
      row.documents.map((item) => `${item.filename} (version ${item.versionNumber}, ${item.sentAs}${item.linkExpiresAt ? ` until ${at(item.linkExpiresAt)}` : ""})`).join("; "),
    ]);
  }
  if (timeline.hasMore) rows.push(more(timeline.limit));
  return toCsv(rows);
}

export function personCommunicationsCsv(communications: PersonCommunications, timeZone: string) {
  const at = (value: string | null) => (value ? formatInTimeZone(value, timeZone, { dateStyle: "medium", timeStyle: "short" }) : "");
  const rows: Array<Array<string | number>> = [["Created", "Event", "Message type", "Subject", "Email", "Recipient role", "Delivery", "Delivery date", "Attempts"]];
  for (const row of communications.rows) {
    rows.push([at(row.createdAt), row.eventName, row.messageType, row.subject, row.recipientEmail, row.recipientRole, row.deliveryLabel, at(row.deliveryDate), row.attemptCount]);
  }
  if (communications.hasMore) rows.push(more(communications.limit));
  return toCsv(rows);
}
