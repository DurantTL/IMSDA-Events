import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { ADVENTURER_SETTING_ID, getAdventurerReportSetting } from "@/modules/adventurer-reports/coverage";
import { adventurerReportDefinition } from "@/modules/adventurer-reports/definition";
import { reportKindFor, type MonthlyReportKind } from "@/modules/adventurer-reports/domain";
import type { AdventurerReportInput, AdventurerSettingInput } from "@/modules/adventurer-reports/schemas";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calendarDateIn } from "@/modules/calendar/domain";
import { isReportMonth, reportMonthLabel } from "@/modules/club-reports/domain";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { isFieldVisible, isInformationField, normalizeTypedAnswers, validateTestResponses, type RegistrationFormDefinition } from "@/modules/forms/definition";

export type AdventurerReportErrorCode =
  | "ADVENTURER_REPORT_NOT_AVAILABLE"
  | "ADVENTURER_REPORT_MONTH_INVALID"
  | "ADVENTURER_REPORT_ANSWERS_INVALID"
  | "ADVENTURER_REPORT_CONFLICT"
  | "ADVENTURER_REPORT_SETTING_INVALID";

export class AdventurerReportError extends Error {
  constructor(public readonly code: AdventurerReportErrorCode, message: string, public readonly issues: Array<{ key: string; message: string }> = []) {
    super(message);
    this.name = "AdventurerReportError";
  }
}

/** `actAsId` is set for a staff "act as" director. */
export type AdventurerReportActor = { accountId: string } | { userId: string; actAsId?: string };

type Client = Prisma.TransactionClient | ReturnType<typeof getPrisma>;

const reportSelect = {
  id: true, organizationId: true, clubYear: true, reportMonth: true, status: true, answers: true, definition: true,
  totalPoints: true, firstSubmittedAt: true, submittedAt: true, updatedAt: true, reviewedAt: true,
} satisfies Prisma.AdventurerMonthlyReportSelect;

type Stored = Prisma.AdventurerMonthlyReportGetPayload<{ select: typeof reportSelect }>;

function serialize(report: Stored) {
  return {
    ...report,
    answers: (report.answers ?? {}) as Record<string, unknown>,
    definition: report.definition as unknown as RegistrationFormDefinition,
    firstSubmittedAt: report.firstSubmittedAt ? report.firstSubmittedAt.toISOString() : null,
    submittedAt: report.submittedAt ? report.submittedAt.toISOString() : null,
    updatedAt: report.updatedAt.toISOString(),
    reviewedAt: report.reviewedAt ? report.reviewedAt.toISOString() : null,
  };
}

export type AdventurerReportRecord = ReturnType<typeof serialize>;

/** Which report a club and month uses, for pages and APIs alike. Reads nothing more for a club that is not Adventurer. */
export async function monthlyReportKindFor(
  organizationId: string,
  clubKind: string | null | undefined,
  reportMonth: string,
  client: Client = getPrisma(),
): Promise<MonthlyReportKind> {
  if (clubKind !== "ADVENTURER") return "PATHFINDER";
  const setting = await getAdventurerReportSetting(client);
  if (!setting.enabled) return "PATHFINDER";
  const where = { organizationId_reportMonth: { organizationId, reportMonth } };
  const [pathfinder, adventurer] = await Promise.all([
    client.clubMonthlyReport.findUnique({ where, select: { id: true } }),
    client.adventurerMonthlyReport.findUnique({ where, select: { id: true } }),
  ]);
  return reportKindFor({ setting, clubKind, reportMonth, hasPathfinderRecord: Boolean(pathfinder), hasAdventurerReport: Boolean(adventurer) });
}

export async function getAdventurerReport(organizationId: string, reportMonth: string) {
  const report = await getPrisma().adventurerMonthlyReport.findUnique({ where: { organizationId_reportMonth: { organizationId, reportMonth } }, select: reportSelect });
  return report ? serialize(report) : null;
}

export async function listAdventurerReportsForClubYear(organizationId: string, clubYear: string) {
  const rows = await getPrisma().adventurerMonthlyReport.findMany({ where: { organizationId, clubYear }, select: reportSelect, orderBy: { reportMonth: "asc" } });
  return rows.map(serialize);
}

/** The newest submitted reports, for conference staff. No answers are read. A draft is never listed. */
export async function listSubmittedAdventurerReports() {
  return getPrisma().adventurerMonthlyReport.findMany({
    where: { status: "SUBMITTED" },
    orderBy: [{ reportMonth: "desc" }, { organization: { name: "asc" } }],
    take: 300,
    select: { id: true, organizationId: true, reportMonth: true, totalPoints: true, firstSubmittedAt: true, organization: { select: { name: true } } },
  });
}

/** One submitted report for conference staff, audited by id. Null for a draft or no report. */
export async function viewSubmittedAdventurerReport(organizationId: string, reportMonth: string, actorUserId: string) {
  const report = await getPrisma().adventurerMonthlyReport.findFirst({
    where: { organizationId, reportMonth, status: "SUBMITTED" },
    select: { ...reportSelect, organization: { select: { name: true } } },
  });
  if (!report) return null;
  await writeAuditLog({
    actorUserId,
    action: "ADVENTURER_REPORT_VIEWED",
    entityType: "AdventurerMonthlyReport",
    entityId: report.id,
    summary: "Viewed an Adventurer monthly report.",
    metadata: { organizationId, reportMonth, reportId: report.id },
  });
  const { organization, ...stored } = report;
  return { ...serialize(stored), clubName: organization.name };
}

/** Only visible questions of the current definition are kept, so a stray key can never be stored. */
function cleanAnswers(definition: RegistrationFormDefinition, answers: Record<string, unknown>) {
  const kept: Record<string, unknown> = {};
  for (const field of definition.sections.flatMap((section) => section.fields)) {
    if (isInformationField(field) || !isFieldVisible(field, answers)) continue;
    const value = answers[field.key];
    if (value !== undefined && value !== "") kept[field.key] = value;
  }
  return normalizeTypedAnswers(definition, kept);
}

/**
 * Saves a draft or a submission. The due day never locks a report. A submitted report stays submitted when it is
 * changed. `input.updatedAt` must match the stored row, so two people editing cannot overwrite each other.
 */
export async function saveAdventurerReport(
  organizationId: string,
  reportMonth: string,
  input: AdventurerReportInput,
  actor: AdventurerReportActor,
  now = new Date(),
) {
  if (!isReportMonth(reportMonth) || reportMonth > calendarDateIn(now).slice(0, 7)) {
    throw new AdventurerReportError("ADVENTURER_REPORT_MONTH_INVALID", "Reports can be filed for this month or earlier months only.");
  }
  const definition = adventurerReportDefinition();
  const answers = cleanAnswers(definition, input.answers);
  const fieldKeys = definition.sections.flatMap((section) => section.fields.map((field) => field.key));
  // A draft may be half finished; required questions apply on submit. A wrong value is refused either way.
  const check = validateTestResponses(definition, answers, {}, undefined, {
    ignoreAvailability: true,
    ...(input.status === "DRAFT" ? { optionalFieldKeys: fieldKeys } : {}),
  });
  if (!check.isValid) {
    throw new AdventurerReportError("ADVENTURER_REPORT_ANSWERS_INVALID", check.issues[0]!.message, check.issues.map((issue) => ({ key: issue.key, message: issue.message })));
  }
  const total = Number(answers.total_points);
  const totalPoints = answers.total_points !== undefined && Number.isInteger(total) ? total : null;
  const changed = () => new AdventurerReportError("ADVENTURER_REPORT_CONFLICT", "Someone else saved this report. Reload the page to see it, then make your changes again.");

  try {
    return await getPrisma().$transaction(async (tx) => {
      const club = await tx.organization.findUnique({ where: { id: organizationId }, select: { type: true, clubKind: true } });
      if (!club || club.type !== "CLUB" || (await monthlyReportKindFor(organizationId, club.clubKind, reportMonth, tx)) !== "ADVENTURER") {
        throw new AdventurerReportError("ADVENTURER_REPORT_NOT_AVAILABLE", "This club does not use the Adventurer report for that month.");
      }
      const existing = await tx.adventurerMonthlyReport.findUnique({
        where: { organizationId_reportMonth: { organizationId, reportMonth } },
        select: { id: true, status: true, firstSubmittedAt: true, submittedAt: true, updatedAt: true, reviewedAt: true },
      });
      // A review keeps `updatedAt`, so the decision time is part of the version too.
      if ((existing?.updatedAt.toISOString() ?? null) !== input.updatedAt) throw changed();
      if ((existing?.reviewedAt?.toISOString() ?? null) !== input.reviewedAt) {
        throw new AdventurerReportError("ADVENTURER_REPORT_CONFLICT", "Your Area Coordinator just reviewed this report. Reload the page to see it, then make your changes again.");
      }
      if (existing?.status === "SUBMITTED" && input.status === "DRAFT") {
        throw new AdventurerReportError("ADVENTURER_REPORT_ANSWERS_INVALID", "This report is already submitted. Submit your changes instead.");
      }
      const submitting = input.status === "SUBMITTED";
      const data = {
        clubYear: clubYearFor(new Date(`${reportMonth}-15T12:00:00Z`)),
        status: input.status,
        answers: answers as Prisma.InputJsonValue,
        definition: definition as unknown as Prisma.InputJsonValue,
        totalPoints,
        // Any save clears the Area Coordinator's decision: it was made on the earlier content.
        reviewOutcome: null,
        reviewNote: null,
        reviewedAt: null,
        reviewedByAccountId: null,
        firstSubmittedAt: submitting ? (existing?.firstSubmittedAt ?? now) : null,
        submittedAt: submitting ? (existing?.submittedAt ?? now) : null,
        ...("accountId" in actor
          ? { updatedByAccountId: actor.accountId, updatedByUserId: null, ...(submitting && !existing?.firstSubmittedAt ? { submittedByAccountId: actor.accountId } : {}) }
          : { updatedByUserId: actor.userId, updatedByAccountId: null }),
      };
      let saved: Stored;
      if (existing) {
        const claimed = await tx.adventurerMonthlyReport.updateMany({ where: { id: existing.id, updatedAt: existing.updatedAt, reviewedAt: existing.reviewedAt }, data });
        if (claimed.count !== 1) throw changed();
        saved = await tx.adventurerMonthlyReport.findUniqueOrThrow({ where: { id: existing.id }, select: reportSelect });
      } else {
        saved = await tx.adventurerMonthlyReport.create({ data: { ...data, organizationId, reportMonth }, select: reportSelect });
      }
      await writeAuditLog({
        ...("userId" in actor ? { actorUserId: actor.userId } : {}),
        action: submitting ? (existing?.status === "SUBMITTED" ? "ADVENTURER_REPORT_UPDATED" : "ADVENTURER_REPORT_SUBMITTED") : "ADVENTURER_REPORT_DRAFT_SAVED",
        entityType: "AdventurerMonthlyReport",
        entityId: saved.id,
        summary: `${submitting ? "Submitted" : "Saved a draft of"} the ${reportMonth} Adventurer monthly report.`,
        metadata: {
          organizationId, reportMonth, reportId: saved.id, status: input.status,
          ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : actor.actAsId ? { actAsId: actor.actAsId } : {}),
        },
      }, tx);
      return serialize(saved);
    });
  } catch (error) {
    // Two first saves at once: the second meets the unique (club, month) row.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw changed();
    throw error;
  }
}

/**
 * Turns the report on or off and sets the first month and due day. The caller has passed
 * `requireClubsAdministration()`. The first month is the current month or later (an unchanged one may be kept), and may
 * not be moved past a month that already has a report.
 */
export async function saveAdventurerReportSetting(input: AdventurerSettingInput, actorUserId: string, now = new Date()) {
  const invalid = (message: string) => new AdventurerReportError("ADVENTURER_REPORT_SETTING_INVALID", message);
  return getPrisma().$transaction(async (tx) => {
    const current = await getAdventurerReportSetting(tx);
    const { enabled, startMonth, dueDay, areaReview } = input;
    if (enabled && !startMonth) throw invalid("Choose the first month before turning the report on.");
    // Once a report exists the first month stays, so the switch can always be turned back on.
    if (!startMonth && current.startMonth && (await tx.adventurerMonthlyReport.findFirst({ select: { reportMonth: true } }))) {
      throw invalid("A report already exists, so the first month can't be cleared. Turn the report off instead.");
    }
    if (startMonth && startMonth !== current.startMonth) {
      if (startMonth < calendarDateIn(now).slice(0, 7)) throw invalid("The first month must be this month or later.");
      const earliest = await tx.adventurerMonthlyReport.findFirst({ orderBy: { reportMonth: "asc" }, select: { reportMonth: true } });
      if (earliest && startMonth > earliest.reportMonth) {
        throw invalid(`A report already exists for ${reportMonthLabel(earliest.reportMonth)}, so the first month can't be later than that.`);
      }
    }
    const data = { enabled, startMonth, dueDay, areaReview, updatedByUserId: actorUserId };
    await tx.adventurerMonthlyReportSetting.upsert({ where: { id: ADVENTURER_SETTING_ID }, update: data, create: { id: ADVENTURER_SETTING_ID, ...data } });
    await writeAuditLog({
      actorUserId,
      action: "ADVENTURER_REPORT_SETTING_SAVED",
      entityType: "AdventurerMonthlyReportSetting",
      entityId: ADVENTURER_SETTING_ID,
      summary: `Saved the Adventurer monthly report settings (${enabled ? "on" : "off"}).`,
      metadata: { enabled, startMonth, dueDay, areaReview },
    }, tx);
    return { enabled, startMonth, dueDay, areaReview };
  });
}
