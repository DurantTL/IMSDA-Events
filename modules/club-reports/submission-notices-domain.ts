import { reportMonthLabel } from "@/modules/club-reports/domain";

/**
 * The morning summary of submitted Monthly Records: the pure rules and the wording. It names clubs and months only,
 * never a child, a member or anything written on a report.
 */

/** The summary goes on the first sweep from this hour (conference time) and covers what was submitted before it. */
export const SUBMISSION_NOTICE_HOUR = 6;

/** Whether a submission made on this conference date and hour belongs in today's summary. */
export function dueThisMorning(submitted: { date: string; hour: number }, today: string) {
  return submitted.date < today || (submitted.date === today && submitted.hour < SUBMISSION_NOTICE_HOUR);
}

export type SubmittedRecordLine = {
  organizationId: string;
  clubName: string;
  reportMonth: string;
  onTime: boolean;
  resubmitted: boolean;
};

export function staffRecordUrl(baseUrl: string, organizationId: string, reportMonth: string) {
  return new URL(`/admin/clubs/reports/${encodeURIComponent(organizationId)}/${encodeURIComponent(reportMonth)}`, baseUrl).toString();
}

export function submissionSummaryEmail(input: { lines: readonly SubmittedRecordLine[]; baseUrl: string }) {
  const lines = [...input.lines].sort((a, b) => a.clubName.localeCompare(b.clubName, "en-US") || a.reportMonth.localeCompare(b.reportMonth));
  const count = lines.length;
  const noun = count === 1 ? "Monthly Record" : "Monthly Records";
  return {
    subject: `${count} ${noun} submitted`,
    bodyText: [
      `${count} ${noun} ${count === 1 ? "was" : "were"} submitted since the last summary.`,
      "",
      ...lines.flatMap((line) => [
        `${line.clubName}: ${reportMonthLabel(line.reportMonth)}, ${line.onTime ? "on time" : "late"}, ${line.resubmitted ? "resubmitted" : "new"}`,
        staffRecordUrl(input.baseUrl, line.organizationId, line.reportMonth),
        "",
      ]),
      "Sign in with a staff account to open a record.",
    ].join("\n"),
  };
}
