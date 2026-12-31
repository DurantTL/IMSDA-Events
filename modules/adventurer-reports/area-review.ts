import "server-only";

import { getPrisma } from "@/lib/prisma";
import { getAdventurerReportSetting } from "@/modules/adventurer-reports/coverage";
import { adventurerReviewOn, checkReportDecision, type AdventurerReviewOutcome } from "@/modules/adventurer-reports/domain";
import { monthlyReportKindFor } from "@/modules/adventurer-reports/repository";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubLeaderRecipients, deliverDecisionEmails, queueDecisionEmails } from "@/modules/communications/decision-emails";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { AreaReviewError } from "@/modules/club-reports/area-review-domain";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { coordinatorMinistriesForAccount } from "@/modules/organizations/area-coordinators";

/**
 * Area Coordinator review of the Adventurer monthly report: one decision on the whole report, OK or returned with a
 * note. Only a coordinator whose grant covers the Adventurer ministry may decide, only on a submitted report, and only
 * while the report and the review switch are both on.
 */

export async function isAdventurerAreaReviewOn() {
  return adventurerReviewOn(await getAdventurerReportSetting());
}

export type AdventurerReview = { outcome: AdventurerReviewOutcome; note: string; reviewedOnLabel: string; reviewedByName?: string | null };

/** The decision on a report, or null. `includeReviewer` adds the coordinator's name, for staff only. Callers check access. */
export async function getAdventurerReview(organizationId: string, reportMonth: string, options: { includeReviewer?: boolean } = {}): Promise<AdventurerReview | null> {
  const row = await getPrisma().adventurerMonthlyReport.findUnique({
    where: { organizationId_reportMonth: { organizationId, reportMonth } },
    select: { status: true, reviewOutcome: true, reviewNote: true, reviewedAt: true, reviewedByAccount: { select: { displayName: true } } },
  });
  if (!row || row.status !== "SUBMITTED" || !row.reviewOutcome || !row.reviewedAt) return null;
  return {
    outcome: row.reviewOutcome,
    note: row.reviewNote ?? "",
    reviewedOnLabel: formatInConferenceTime(row.reviewedAt, { month: "short", day: "numeric", year: "numeric" }),
    ...(options.includeReviewer ? { reviewedByName: row.reviewedByAccount?.displayName ?? null } : {}),
  };
}

/** The months of a club year the coordinator returned, while review is on; for the director's month list. */
export async function returnedAdventurerMonths(organizationId: string, clubYear: string): Promise<Set<string>> {
  if (!(await isAdventurerAreaReviewOn())) return new Set();
  const rows = await getPrisma().adventurerMonthlyReport.findMany({
    where: { organizationId, clubYear, status: "SUBMITTED", reviewOutcome: "RETURNED" },
    select: { reportMonth: true },
  });
  return new Set(rows.map((row) => row.reportMonth));
}

/**
 * Sets the coordinator's decision, in one transaction: ministries read fresh, the club must be an active Adventurer club
 * the coordinator covers (anything else answers "not found"), the switches on, the row locked, the report submitted and
 * unchanged since the coordinator saw it. An unchanged decision writes and audits nothing. `updatedAt` is kept, so a
 * review never makes the director's open page stale. The audit entry holds ids and outcomes only, never the note.
 */
export async function reviewAdventurerReport(
  input: { organizationId: string; month: string; version: string; reviewedAt: string | null; outcome: string; note?: string | null; emailReason?: boolean },
  actor: { accountId: string },
  now = new Date(),
) {
  const decision = checkReportDecision(input);
  const notFound = () => new AreaReviewError("NOT_FOUND", "That report could not be found.");
  const { messageIds, ...result } = await getPrisma().$transaction(async (tx) => {
    const ministries = await coordinatorMinistriesForAccount(actor.accountId, now, tx);
    if (!ministries.includes("ADVENTURER")) throw notFound();
    const report = await tx.adventurerMonthlyReport.findFirst({
      where: { organizationId: input.organizationId, reportMonth: input.month, organization: areaClubWhere(["ADVENTURER"]) },
      select: { id: true, organizationId: true, reportMonth: true },
    });
    if (!report) throw notFound();
    if (!adventurerReviewOn(await getAdventurerReportSetting(tx))) throw new AreaReviewError("FEATURE_OFF", "That report could not be found.");
    // A month that uses the Monthly Record has no Adventurer report to review.
    if ((await monthlyReportKindFor(report.organizationId, "ADVENTURER", report.reportMonth, tx)) !== "ADVENTURER") throw notFound();
    // Lock the row, then read it again: a director's resubmission and this decision run one after the other.
    await tx.$queryRaw`SELECT "id" FROM "AdventurerMonthlyReport" WHERE "id" = ${report.id} FOR UPDATE`;
    const locked = await tx.adventurerMonthlyReport.findUnique({ where: { id: report.id }, select: { status: true, updatedAt: true, reviewedAt: true, reviewOutcome: true, reviewNote: true } });
    if (!locked || locked.status !== "SUBMITTED") throw new AreaReviewError("NOT_SUBMITTED", "Only a submitted report can be reviewed.");
    if (locked.updatedAt.toISOString() !== input.version) throw new AreaReviewError("CONFLICT", "This report changed. Reload to see the latest.");
    if ((locked.reviewedAt?.toISOString() ?? null) !== input.reviewedAt) throw new AreaReviewError("CONFLICT", "Someone else just reviewed this report. Reload to see the latest.");
    if (!decision.ok) throw new AreaReviewError("INVALID_DECISION", decision.message);
    if (locked.reviewOutcome === decision.outcome && (locked.reviewNote ?? "") === decision.note) {
      return { changed: false, reportId: report.id, outcome: decision.outcome, messageIds: [] as string[] };
    }
    await tx.adventurerMonthlyReport.update({
      where: { id: report.id },
      data: { reviewOutcome: decision.outcome, reviewNote: decision.note || null, reviewedAt: now, reviewedByAccountId: actor.accountId, updatedAt: locked.updatedAt },
    });
    await writeAuditLog({
      action: "ADVENTURER_REPORT_AREA_REVIEWED",
      entityType: "AdventurerMonthlyReport",
      entityId: report.id,
      summary: `An Area Coordinator marked an Adventurer monthly report ${decision.outcome === "OK" ? "OK" : "returned"}.`,
      metadata: {
        organizationId: report.organizationId,
        reportMonth: report.reportMonth,
        reportId: report.id,
        outcome: decision.outcome,
        previousOutcome: locked.reviewOutcome ?? null,
        actorAttendeeAccountId: actor.accountId,
      },
    }, tx);
    const messageIds = decision.outcome === "RETURNED"
      ? await queueDecisionEmails(tx, {
          templateKey: "ADVENTURER_REPORT_RETURNED",
          recipients: await clubLeaderRecipients(tx, report.organizationId, now),
          subject: "Your Adventurer monthly report was returned",
          paragraphs: [`Your Area Coordinator returned your club's Adventurer monthly report for ${report.reportMonth}. Sign in to make the changes and submit it again.`],
          reason: input.emailReason ? decision.note : "",
          decisionKey: `adventurer-report-returned:${report.id}:${now.getTime()}`,
          metadata: { reportId: report.id, reportMonth: report.reportMonth },
        })
      : [];
    return { changed: true, reportId: report.id, outcome: decision.outcome, messageIds };
  });
  await deliverDecisionEmails(messageIds);
  return result;
}

export type AdventurerReviewQueueRow = { organizationId: string; clubName: string; reportMonth: string };

/**
 * Submitted Adventurer reports with no decision, for a viewer whose ministries include Adventurer. Null when the viewer
 * has no Adventurer ministry or review is off, so nothing is drawn. Reads club name and month only.
 */
export async function listAdventurerReportsToReview(kinds: readonly string[]): Promise<AdventurerReviewQueueRow[] | null> {
  if (!kinds.includes("ADVENTURER") || !(await isAdventurerAreaReviewOn())) return null;
  const prisma = getPrisma();
  const reports = await prisma.adventurerMonthlyReport.findMany({
    where: { status: "SUBMITTED", reviewOutcome: null, organization: areaClubWhere(["ADVENTURER"]) },
    orderBy: [{ reportMonth: "asc" }, { organization: { name: "asc" } }],
    select: { organizationId: true, reportMonth: true, organization: { select: { name: true } } },
  });
  if (reports.length === 0) return [];
  // A month with a Monthly Record uses that instead.
  const records = await prisma.clubMonthlyReport.findMany({
    where: { organizationId: { in: reports.map((report) => report.organizationId) } },
    select: { organizationId: true, reportMonth: true },
  });
  const filed = new Set(records.map((record) => `${record.organizationId}:${record.reportMonth}`));
  return reports
    .filter((report) => !filed.has(`${report.organizationId}:${report.reportMonth}`))
    .map((report) => ({ organizationId: report.organizationId, clubName: report.organization.name, reportMonth: report.reportMonth }));
}

export const ADVENTURER_QUEUE_PAGE_SIZE = 25;
export const ADVENTURER_QUEUE_SORT_COLUMNS = ["club", "month"] as const;
export type AdventurerQueueSortColumn = typeof ADVENTURER_QUEUE_SORT_COLUMNS[number];
