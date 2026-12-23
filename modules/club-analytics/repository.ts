import "server-only";

import { getPrisma } from "@/lib/prisma";
import { loadReplacedFrom } from "@/modules/adventurer-reports/coverage";
import { listMadeFormUsage } from "@/modules/club-made-forms/usage";
import { clubJoinSelect, clubJoinedOn } from "@/modules/club-reports/domain";
import { ALL_CLUB_KINDS, areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { windowStart, type AnalyticsClub, type ClubItem, type ClubSignal, type RecordFact } from "@/modules/club-analytics/domain";

export type ClubUsageData = { clubs: AnalyticsClub[]; signals: ClubSignal[]; items: ClubItem[]; records: RecordFact[] };

/**
 * Everything the Club portal usage page counts, read from timestamps the portal already keeps (#1560). Selects ids,
 * dates and statuses only: no names of people, no free text, no amounts. The clubs are the conference's active clubs of
 * every ministry; the club name is the only text read, and it is a club's, not a person's.
 */
export async function loadClubUsage(now: Date, clubYears: readonly string[]): Promise<ClubUsageData> {
  const prisma = getPrisma();
  const orgs = await prisma.organization.findMany({
    where: areaClubWhere(ALL_CLUB_KINDS),
    orderBy: { name: "asc" },
    select: { id: true, name: true, clubKind: true, ...clubJoinSelect },
  });
  const replacedFrom = await loadReplacedFrom(orgs);
  const clubs: AnalyticsClub[] = orgs.map((club) => ({ id: club.id, name: club.name, joinedOn: clubJoinedOn(club), replacedFrom: replacedFrom.get(club.id) ?? null }));
  return loadUsageForClubs(clubs, now, clubYears);
}

/**
 * The same counts for one club, for that club's own director and deputy (#1560). Every read below is filtered to this one
 * organization id, so another club's rows are never selected. A club that is not an active club answers null.
 */
export async function loadOwnClubUsage(organizationId: string, now: Date, clubYears: readonly string[]): Promise<ClubUsageData | null> {
  const org = await getPrisma().organization.findFirst({
    where: { AND: [areaClubWhere(ALL_CLUB_KINDS), { id: organizationId }] },
    select: { id: true, name: true, clubKind: true, ...clubJoinSelect },
  });
  if (!org) return null;
  const replacedFrom = (await loadReplacedFrom([org])).get(org.id) ?? null;
  return loadUsageForClubs([{ id: org.id, name: org.name, joinedOn: clubJoinedOn(org), replacedFrom }], now, clubYears);
}

async function loadUsageForClubs(clubs: AnalyticsClub[], now: Date, clubYears: readonly string[]): Promise<ClubUsageData> {
  const prisma = getPrisma();
  const since = windowStart(now);
  const organizationId = { in: clubs.map((club) => club.id) };
  const recent = { gte: since };

  const [roster, reports, forms, madeUsage, orders, messages, charges, health, drafts, registrations, recordRows] = await Promise.all([
    prisma.clubRosterMember.findMany({ where: { organizationId, createdAt: recent }, select: { organizationId: true, createdAt: true } }),
    prisma.clubMonthlyReport.findMany({ where: { organizationId, OR: [{ createdAt: recent }, { firstSubmittedAt: recent }, { submittedAt: recent }] }, select: { organizationId: true, createdAt: true, firstSubmittedAt: true, submittedAt: true } }),
    prisma.clubFormSubmission.findMany({ where: { organizationId, status: "SUBMITTED", submittedAt: recent }, select: { organizationId: true, submittedAt: true } }),
    listMadeFormUsage(clubs.map((club) => club.id), since),
    prisma.clubSupplyOrderBatch.findMany({ where: { organizationId, createdAt: recent }, select: { organizationId: true, createdAt: true } }),
    prisma.clubMessage.findMany({ where: { organizationId, createdAt: recent }, select: { organizationId: true, createdAt: true } }),
    // A charge counts as use of Club money when a person made it (manual or dues); the amount is never selected.
    prisma.clubCharge.findMany({ where: { organizationId, sourceKind: { in: ["MANUAL", "DUES"] }, createdAt: recent }, select: { organizationId: true, createdAt: true } }),
    prisma.healthRecord.findMany({ where: { organizationId, lastEnteredVia: "DIRECTOR", lastConfirmedAt: recent }, select: { organizationId: true, lastConfirmedAt: true } }),
    prisma.clubRegistrationDraft.findMany({ where: { organizationId, updatedAt: recent }, select: { organizationId: true, updatedAt: true } }),
    prisma.clubEventRegistration.findMany({ where: { organizationId, createdAt: recent }, select: { organizationId: true, createdAt: true } }),
    prisma.clubMonthlyReport.findMany({ where: { organizationId, clubYear: { in: [...clubYears] } }, select: { organizationId: true, clubYear: true, reportMonth: true, status: true, firstSubmittedAt: true, onTimePoints: true } }),
  ]);

  const signals: ClubSignal[] = [];
  const add = (clubId: string, module: ClubSignal["module"], at: Date | null) => { if (at) signals.push({ clubId, module, at }); };
  for (const row of roster) add(row.organizationId, "roster", row.createdAt);
  for (const row of reports) { add(row.organizationId, "monthlyRecords", row.createdAt); add(row.organizationId, "monthlyRecords", row.firstSubmittedAt); add(row.organizationId, "monthlyRecords", row.submittedAt); }
  for (const row of forms) add(row.organizationId!, "forms", row.submittedAt);
  for (const row of madeUsage.forms) add(row.organizationId, "forms", row.createdAt);
  for (const row of orders) add(row.organizationId, "orders", row.createdAt);
  for (const row of messages) add(row.organizationId, "messages", row.createdAt);
  for (const row of charges) add(row.organizationId, "money", row.createdAt);
  for (const row of health) add(row.organizationId, "health", row.lastConfirmedAt);
  for (const row of drafts) add(row.organizationId, "registration", row.updatedAt);
  for (const row of registrations) add(row.organizationId, "registration", row.createdAt);

  const items: ClubItem[] = [
    ...forms.flatMap((row) => (row.submittedAt && row.organizationId ? [{ clubId: row.organizationId, kind: "formSubmitted" as const, at: row.submittedAt }] : [])),
    ...madeUsage.replies.map((row) => ({ clubId: row.organizationId, kind: "madeFormReply" as const, at: row.submittedAt })),
    ...orders.map((row) => ({ clubId: row.organizationId, kind: "orderPlaced" as const, at: row.createdAt })),
  ];
  const records: RecordFact[] = recordRows.map((row) => ({ clubId: row.organizationId, clubYear: row.clubYear, reportMonth: row.reportMonth, status: row.status, firstSubmittedAt: row.firstSubmittedAt, onTimePoints: row.onTimePoints }));
  return { clubs, signals, items, records };
}
