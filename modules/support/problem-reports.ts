import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { dispatchUnsuppressedAlert } from "@/modules/operations/alerting";
import {
  problemReportDetailsSchema,
  problemReportReference,
  supportKindText,
  type ProblemReportDetails,
  type SupportKind,
  type SupportTeam,
} from "@/modules/support/problem-report-domain";
import type { SupportScope } from "@/modules/support/support-access";
import { notifySupportTeam } from "@/modules/support/support-team-email";
import { findSupportYouth, supportCopyRefusal } from "@/modules/support/support-youth";

/**
 * Support requests: problems (#1483), questions and feature ideas, with replies. Stored in the database, listed for system administrators (and the team each is for), and announced to the IT team through
 * the existing alert webhook (Teams). The announcement carries the reference, the page path and device facts only. The
 * person's own words and email stay in the database and are never put in a log line or the webhook.
 */
const LIST_LIMIT = 200;
const OWN_LIST_LIMIT = 50;

export type CreatedProblemReport = { id: string; number: number; reference: string };

/** What is stored as `details`: only the known fields, checked again here, plus the app version the server knows. */
export function storedProblemReportDetails(details: unknown, appVersion: string | null): ProblemReportDetails | null {
  const parsed = problemReportDetailsSchema.safeParse(details);
  if (!parsed.success) return null;
  return { ...parsed.data, ...(appVersion ? { appVersion } : {}) };
}

/** A line of device and page facts for the IT team: no free text from the person. */
export function problemReportAlertDetail(details: ProblemReportDetails | null): string | undefined {
  if (!details) return "No technical details were included.";
  const parts = [
    details.path ? `Page ${details.path}` : null,
    details.userAgent ? `Browser ${details.userAgent}` : null,
    details.viewport ? `Window ${details.viewport}` : null,
    details.language ? `Language ${details.language}` : null,
    details.translation === "on" ? "Page translated" : null,
    details.securityCheckBlocked ? "Security check did not load" : null,
    details.squareBlocked ? "Card form did not load" : null,
    details.errorIds?.length ? `Error ids ${details.errorIds.join(", ")}` : null,
    details.appVersion ? `Version ${details.appVersion}` : null,
  ].filter(Boolean);
  return parts.join(". ");
}

export async function createProblemReport(input: {
  message: string;
  email?: string | null;
  userId?: string | null;
  attendeeAccountId?: string | null;
  kind?: SupportKind;
  team?: SupportTeam;
  details: ProblemReportDetails | null;
}): Promise<CreatedProblemReport> {
  const kind = input.kind ?? "PROBLEM";
  const team = input.team ?? "SYSTEM";
  const row = await getPrisma().problemReport.create({
    data: {
      message: input.message,
      email: input.email ?? null,
      userId: input.userId ?? null,
      attendeeAccountId: input.attendeeAccountId ?? null,
      kind,
      team,
      details: input.details ?? undefined,
    },
    select: { id: true, number: true },
  });
  const reference = problemReportReference(row.number);
  try {
    await dispatchUnsuppressedAlert({
      key: `problem-report.${row.number}`,
      severity: "WATCH",
      summary: `${supportKindText[kind].label} ${reference} was sent. Open Support requests in System management to read it.`,
      detail: problemReportAlertDetail(input.details),
    });
  } catch (error) {
    // The report is saved; a webhook that is down must not turn it into a failure.
    logError("A problem report could not be announced to the IT team", error, { reference });
  }
  await notifySupportTeam({ team, reportId: row.id, reference });
  return { id: row.id, number: row.number, reference };
}

/** The filter for what a viewer may see. A system administrator sees all; others only their own teams. */
const inScope = (scope: SupportScope) => (scope === "all" ? {} : { team: { in: scope } });

export async function listProblemReports(scope: SupportScope) {
  const rows = await getPrisma().problemReport.findMany({
    where: inScope(scope),
    orderBy: [{ status: "asc" }, { lastActivityAt: "desc" }],
    take: LIST_LIMIT,
    include: { replies: { orderBy: { createdAt: "asc" } } },
  });
  return rows.map((row) => ({
    id: row.id,
    reference: problemReportReference(row.number),
    kind: row.kind,
    team: row.team,
    copyTo: row.team === "YOUTH" ? row.supportCopyTo : null,
    message: row.message,
    email: row.email,
    signedIn: Boolean(row.userId || row.attendeeAccountId),
    replies: (row.replies ?? []).map((reply) => ({ id: reply.id, fromTeam: reply.fromTeam, message: reply.message, createdAt: reply.createdAt })),
    status: row.status,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    // Device and page details are for the system administrators who fix the site.
    details: scope === "all" ? storedProblemReportDetails(row.details, null) as ProblemReportDetails | null : null,
    appVersion: scope === "all" ? ((row.details ?? {}) as { appVersion?: unknown }).appVersion : undefined,
  }));
}

export async function countOpenProblemReports(scope: SupportScope) {
  return getPrisma().problemReport.count({ where: { status: "OPEN", ...inScope(scope) } });
}

/** True when a report was open and is now resolved; false when it does not exist or was already resolved. */
export async function resolveProblemReport(id: string, actorUserId: string, scope: SupportScope, now = new Date()) {
  return getPrisma().$transaction(async (tx) => {
    const result = await tx.problemReport.updateMany({
      where: { id, status: "OPEN", ...inScope(scope) },
      data: { status: "RESOLVED", resolvedAt: now, resolvedByUserId: actorUserId },
    });
    if (result.count !== 1) return false;
    // Ids only: the person's words and email never go into audit metadata. Same transaction, so no change goes unrecorded.
    await writeAuditLog({
      actorUserId,
      action: "PROBLEM_REPORT_COMPLETED",
      entityType: "ProblemReport",
      entityId: id,
      summary: "Marked a problem report completed.",
      metadata: { reportId: id },
    }, tx);
    return true;
  });
}

/** Who is asking about their own requests. Either id may be missing; both missing owns nothing. */
export type SupportOwner = { userId: string | null; accountId: string | null };

function ownedBy(owner: SupportOwner) {
  // Ids only, never a typed email: an anonymous request with someone's address stays out of their list.
  return [
    ...(owner.userId ? [{ userId: owner.userId }] : []),
    ...(owner.accountId ? [{ attendeeAccountId: owner.accountId }] : []),
  ];
}

/** A person's own requests with the replies, newest first. No technical details and no staff names. */
export async function listOwnSupportRequests(owner: SupportOwner) {
  const own = ownedBy(owner);
  if (own.length === 0) return [];
  const rows = await getPrisma().problemReport.findMany({
    where: { OR: own },
    orderBy: { createdAt: "desc" },
    take: OWN_LIST_LIMIT,
    select: {
      id: true, number: true, kind: true, message: true, status: true, createdAt: true,
      replies: { orderBy: { createdAt: "asc" }, select: { id: true, fromTeam: true, message: true, createdAt: true } },
    },
  });
  return rows.map(({ number, ...row }) => ({ ...row, reference: problemReportReference(number) }));
}

/**
 * The team's answer, and optionally "completed". Returns null when there is no such request. `recipient` is where the
 * emailed reply goes: the address given with the request, else the sender's own sign-in address.
 */
export async function addTeamReply(input: { reportId: string; actorUserId: string; scope: SupportScope; message: string; complete: boolean; copyTo?: string; now?: Date }) {
  const now = input.now ?? new Date();
  return getPrisma().$transaction(async (tx) => {
    const report = await tx.problemReport.findFirst({
      where: { id: input.reportId, ...inScope(input.scope) },
      select: { number: true, email: true, userId: true, attendeeAccountId: true, status: true, team: true, supportCopyTo: true },
    });
    if (!report) return null;
    // The choice is kept on the request, so a later reply never goes back to the adult who was left out.
    const chosen = report.team === "YOUTH" ? input.copyTo : undefined;
    const copyTo = chosen === undefined ? report.supportCopyTo : chosen === "automatic" ? null : chosen.trim().toLowerCase();
    const reply = await tx.problemReportReply.create({
      data: { reportId: input.reportId, fromTeam: true, authorUserId: input.actorUserId, message: input.message, createdAt: now },
      select: { id: true },
    });
    const completed = input.complete && report.status === "OPEN";
    await tx.problemReport.update({
      where: { id: input.reportId },
      data: { lastActivityAt: now, ...(chosen === undefined ? {} : { supportCopyTo: copyTo }), ...(completed ? { status: "RESOLVED" as const, resolvedAt: now, resolvedByUserId: input.actorUserId } : {}) },
    });
    await writeAuditLog({
      actorUserId: input.actorUserId,
      action: "SUPPORT_REQUEST_ANSWERED",
      entityType: "ProblemReport",
      entityId: input.reportId,
      summary: completed ? "Replied to a support request and marked it completed." : "Replied to a support request.",
      // Whether an adult was picked, never the address.
      metadata: { reportId: input.reportId, replyId: reply.id, completed, ...(chosen === undefined ? {} : { choseAdult: chosen !== "automatic" }) },
    }, tx);
    let recipient = report.email;
    if (!recipient && report.attendeeAccountId) {
      recipient = (await tx.attendeeAccount.findUnique({ where: { id: report.attendeeAccountId }, select: { email: true } }))?.email ?? null;
    }
    if (!recipient && report.userId) {
      recipient = (await tx.user.findUnique({ where: { id: report.userId }, select: { email: true } }))?.email ?? null;
    }
    return {
      replyId: reply.id,
      completed,
      reference: problemReportReference(report.number),
      recipient,
      // Replies on a youth director request are checked for a sender under 18.
      youthCheck: report.team === "YOUTH" ? { accountId: report.attendeeAccountId, email: recipient } : null,
      copyTo,
      canReadOnline: Boolean(report.userId || report.attendeeAccountId),
    };
  });
}

/** Who sent a youth director request and where the reply goes. Null when it is not one in this viewer's scope. */
async function youthSenderOf(reportId: string, scope: SupportScope) {
  const prisma = getPrisma();
  const report = await prisma.problemReport.findFirst({
    where: { id: reportId, ...inScope(scope) },
    select: { team: true, email: true, userId: true, attendeeAccountId: true },
  });
  if (!report || report.team !== "YOUTH") return null;
  const email = report.email
    ?? (report.attendeeAccountId ? (await prisma.attendeeAccount.findUnique({ where: { id: report.attendeeAccountId }, select: { email: true } }))?.email : null)
    ?? (report.userId ? (await prisma.user.findUnique({ where: { id: report.userId }, select: { email: true } }))?.email : null)
    ?? null;
  return { accountId: report.attendeeAccountId, email };
}

/** What a replier may pick from on a youth director request: every adult on file for the sender. */
export async function listSupportCopyAdults(input: { reportId: string; scope: SupportScope }) {
  const sender = await youthSenderOf(input.reportId, input.scope);
  if (!sender) return null;
  const youth = await findSupportYouth(sender, new Date(), { everyAdult: true });
  return { under18: Boolean(youth), adults: youth?.adults ?? [] };
}

/** Why a chosen adult cannot be copied, checked before the reply is saved. Null when it can, or does not apply. */
export async function refusedSupportCopy(input: { reportId: string; scope: SupportScope; copyTo: string | undefined }) {
  if (!input.copyTo || input.copyTo === "automatic") return null;
  const sender = await youthSenderOf(input.reportId, input.scope);
  return sender ? supportCopyRefusal(sender, input.copyTo) : null;
}

/** The sender's follow-up on their own request. It goes back to waiting (Submitted). False when it is not theirs. */
export async function addSenderFollowUp(input: { reportId: string; owner: SupportOwner; message: string }) {
  const own = ownedBy(input.owner);
  if (own.length === 0) return false;
  const report = await getPrisma().$transaction(async (tx) => {
    const found = await tx.problemReport.findFirst({ where: { id: input.reportId, OR: own }, select: { number: true, status: true, team: true } });
    if (!found) return null;
    await tx.problemReportReply.create({ data: { reportId: input.reportId, fromTeam: false, message: input.message } });
    await tx.problemReport.update({ where: { id: input.reportId }, data: { status: "OPEN", resolvedAt: null, resolvedByUserId: null, lastActivityAt: new Date() } });
    if (found.status === "RESOLVED") {
      // Ids only. The sender may have no staff account, so the actor is the staff user when there is one.
      await writeAuditLog({
        actorUserId: input.owner.userId ?? undefined,
        action: "SUPPORT_REQUEST_REOPENED",
        entityType: "ProblemReport",
        entityId: input.reportId,
        summary: "A follow-up from the sender reopened a support request.",
        metadata: { reportId: input.reportId, accountId: input.owner.accountId },
      }, tx);
    }
    return found;
  });
  if (!report) return false;
  const reference = problemReportReference(report.number);
  try {
    await dispatchUnsuppressedAlert({
      key: `support-follow-up.${report.number}.${Date.now()}`,
      severity: "WATCH",
      summary: `The sender added to ${reference}. Open Support requests in System management to read it.`,
    });
  } catch (error) {
    logError("A support follow-up could not be announced to the IT team", error, { reference });
  }
  await notifySupportTeam({ team: report.team, reportId: input.reportId, reference });
  return true;
}

/** A system administrator passes a request to another team. False when there is no such request. */
export async function passSupportRequest(input: { reportId: string; actorUserId: string; team: SupportTeam }) {
  const moved = await getPrisma().$transaction(async (tx) => {
    const report = await tx.problemReport.findUnique({ where: { id: input.reportId }, select: { number: true, team: true } });
    if (!report) return null;
    if (report.team === input.team) return { number: report.number, changed: false };
    await tx.problemReport.update({ where: { id: input.reportId }, data: { team: input.team, lastActivityAt: new Date() } });
    await writeAuditLog({
      actorUserId: input.actorUserId,
      action: "SUPPORT_REQUEST_PASSED",
      entityType: "ProblemReport",
      entityId: input.reportId,
      summary: "Passed a support request to another team.",
      metadata: { reportId: input.reportId, from: report.team, to: input.team },
    }, tx);
    return { number: report.number, changed: true };
  });
  if (!moved) return false;
  if (moved.changed) await notifySupportTeam({ team: input.team, passed: true, reportId: input.reportId, reference: problemReportReference(moved.number) });
  return true;
}
