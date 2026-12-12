import { itemLabel } from "@/modules/club-reports/area-review-domain";
import { reportMonthLabel, type PointItemKey } from "@/modules/club-reports/domain";

/**
 * The two emails of Area Coordinator review (#1701), as pure text. They carry the club name, the month, the item
 * names, the coordinator's note and a link to the sign-in-protected page, and nothing else: no member, health or contact
 * detail is added by the app. The note is free text written by the coordinator, so the app cannot promise what it holds. The text is plain; the delivery step renders it to HTML with every span escaped.
 */

/** How long a returned-items email waits, so several items returned one after another go out as one message. */
export const RETURN_NOTICE_DELAY_MS = 5 * 60 * 1000;

export const RETURN_NOTICE_TEMPLATE_KEY = "AREA_REVIEW_ITEMS_RETURNED" as const;
export const RESUBMIT_NOTICE_TEMPLATE_KEY = "AREA_REVIEW_RESUBMITTED" as const;

export type ReturnedItem = { itemKey: PointItemKey; note: string };

/** One line: a note with line breaks or runs of spaces is collapsed, so a note cannot start a new paragraph or a link line. */
export function singleLine(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

export function returnedItemsIdempotencyKey(reportId: string, email: string, at: Date) {
  return `area-review-returned:${reportId}:${email}:${at.getTime()}`;
}

export function resubmittedIdempotencyKey(reportId: string, accountId: string, at: Date) {
  return `area-review-resubmitted:${reportId}:${accountId}:${at.getTime()}`;
}

function greeting(name: string) {
  return name.trim() ? `Hello ${singleLine(name)},` : "Hello,";
}

export function returnedItemsEmail(input: { directorName: string; clubName: string; reportMonth: string; items: readonly ReturnedItem[]; recordsUrl: string }) {
  const month = reportMonthLabel(input.reportMonth);
  const count = input.items.length;
  return {
    subject: `${singleLine(input.clubName)}: ${count} ${count === 1 ? "item" : "items"} returned on the ${month} Monthly Record`,
    bodyText: [
      greeting(input.directorName),
      "",
      `Your Area Coordinator returned ${count} ${count === 1 ? "item" : "items"} on the ${month} Monthly Record for ${singleLine(input.clubName)}.`,
      "",
      ...input.items.map((item) => `- ${itemLabel(item.itemKey)}: ${singleLine(item.note)}`),
      "",
      `Open the Monthly Record page: ${input.recordsUrl}`,
      "",
      `Change ${count === 1 ? "it" : "them"} and submit the record again.`,
    ].join("\n"),
  };
}

export function resubmittedEmail(input: { coordinatorName: string; clubName: string; reportMonth: string; itemKeys: readonly PointItemKey[]; reviewUrl: string }) {
  const month = reportMonthLabel(input.reportMonth);
  return {
    subject: `${singleLine(input.clubName)}: ${month} Monthly Record submitted again`,
    bodyText: [
      greeting(input.coordinatorName),
      "",
      `${singleLine(input.clubName)} submitted its ${month} Monthly Record again after you returned ${input.itemKeys.length === 1 ? "an item" : "items"}.`,
      "",
      ...input.itemKeys.map((key) => `- ${itemLabel(key)}`),
      "",
      `Open the record to review it: ${input.reviewUrl}`,
    ].join("\n"),
  };
}

export function returnedRecordsUrl(baseUrl: string, organizationId: string) {
  return new URL(`/account/clubs/${encodeURIComponent(organizationId)}/records`, baseUrl).toString();
}

export function coordinatorRecordUrl(baseUrl: string, organizationId: string, reportMonth: string) {
  return new URL(`/account/area/${encodeURIComponent(organizationId)}/reports/${encodeURIComponent(reportMonth)}`, baseUrl).toString();
}
