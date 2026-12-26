import "server-only";

import { getPrisma } from "@/lib/prisma";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { clubCalendarKindLabels, conferenceToday, type ClubCalendarKind } from "@/modules/club-calendar/domain";
import { clubDocumentsStatus } from "@/modules/club-documents/repository";
import { formatDocumentSize } from "@/modules/club-documents/domain";
import { clubEquipmentStatus } from "@/modules/club-equipment/repository";
import { clubUnitScoringStatus } from "@/modules/club-unit-scoring/repository";
import { clubQuizzesStatus } from "@/modules/club-quizzes/repository";
import { listEnabledClubFeatures } from "@/modules/club-features/repository";
import { loadRosterHealthCounts } from "@/modules/club-features/roster-health";
import {
  clubToolsAvailableToTurnOn,
  clubToolsOnForRole,
  type ClubToolCapabilities,
} from "@/modules/club-features/tools";
import type { ClubOptionalFeatureKey } from "@/modules/club-features/domain";
import { clubYearFor } from "@/modules/club-rosters/domain";

/**
 * What the Club tools page shows (#2104): the turned-on features this role can open, each with a short status line, and
 * (for a role that can switch features) the ones that are off. A status line is one small count or date, read only for a
 * tile the role can already open, and never a name, birth date, health or contact detail. A status that can't be read is
 * left off and the tile still links. Showing a tile grants nothing: each feature page checks again on the server.
 */
export type ClubToolTile = { key: ClubOptionalFeatureKey; status: string | null };
export type ClubToolsView = { on: ClubToolTile[]; available: ClubOptionalFeatureKey[] };

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "Dec 12, 2026" from a calendar date, with no time zone arithmetic that could move the day. */
function formatCalendarDay(date: string): string {
  const parsed = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
}

type StatusReader = (organizationId: string, capabilities: ClubToolCapabilities, now: Date) => Promise<string | null>;

const statusReaders: Partial<Record<ClubOptionalFeatureKey, StatusReader>> = {
  "club-calendar": async (organizationId, _capabilities, now) => {
    const next = await getPrisma().clubCalendarItem.findFirst({
      where: { organizationId, date: { gte: conferenceToday(now) } },
      orderBy: [{ date: "asc" }, { createdAt: "asc" }],
      select: { kind: true, date: true },
    });
    return next ? `Next: ${clubCalendarKindLabels[next.kind as ClubCalendarKind]} on ${formatCalendarDay(next.date)}` : "Nothing coming up";
  },
  "club-messages": async (organizationId) => {
    const last = await getPrisma().clubMessage.findFirst({ where: { organizationId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    return last ? `Last sent ${formatInConferenceTime(last.createdAt, { dateStyle: "medium", zoneLabel: false })}` : "Nothing sent yet";
  },
  "club-units": async (organizationId, _capabilities, now) => {
    const prisma = getPrisma();
    const clubYear = clubYearFor(now);
    const units = await prisma.clubUnit.findMany({ where: { organizationId, clubYear }, select: { id: true } });
    const unitIds = units.map((unit) => unit.id);
    // Same rule as the Units page: a person with no unit, or in another year's unit, is not placed.
    const unplaced = await prisma.clubRosterMember.count({
      where: { organizationId, clubYear, status: "ACTIVE", OR: [{ unitId: null }, { unitId: { notIn: unitIds } }] },
    });
    return `${plural(units.length, "unit")}, ${unplaced} not placed`;
  },
  "club-equipment": async (organizationId, _capabilities, now) => {
    const { items, overdue } = await clubEquipmentStatus(organizationId, now);
    return `${plural(items, "item")}, ${overdue} overdue`;
  },
  "club-unit-scoring": async (organizationId, _capabilities, now) => {
    const { items, meetingsScored } = await clubUnitScoringStatus(organizationId, now);
    return `${plural(items, "scoring item")}, ${plural(meetingsScored, "meeting")} scored this year`;
  },
  "club-documents": async (organizationId) => {
    const { files, usedBytes } = await clubDocumentsStatus(organizationId);
    return `${plural(files, "file")}, ${formatDocumentSize(usedBytes)} used`;
  },
  "club-quizzes": async (organizationId) => {
    const { quizzes } = await clubQuizzesStatus(organizationId);
    return plural(quizzes, "quiz", "quizzes");
  },
  "club-courses": async () => {
    const published = await getPrisma().trainingCourse.count({ where: { publishedAt: { not: null } } });
    return `${plural(published, "course")} available`;
  },
  "completion-certificates": async (organizationId) => {
    // Counts what was printed; "ready to print" would read every honor and class completion, which is not cheap.
    const printed = await getPrisma().clubCertificate.count({ where: { organizationId, kind: { in: ["HONOR", "CLASS"] }, voidedAt: null } });
    return `${printed} printed so far`;
  },
  "master-guide-tracking": async (organizationId) => {
    const prisma = getPrisma();
    const [total, waiting] = await Promise.all([
      prisma.masterGuideCandidate.count({ where: { organizationId } }),
      prisma.masterGuideCandidate.count({ where: { organizationId, status: "CLUB_APPROVED" } }),
    ]);
    return `${plural(total, "candidate")}, ${waiting} waiting for the Area Coordinator`;
  },
  "roster-health-flags": async (organizationId, capabilities, now) => {
    const result = await loadRosterHealthCounts(organizationId, capabilities, now);
    return result ? `${result.counts.flagged} of ${plural(result.counts.people, "person", "people")} flagged` : null;
  },
};

async function readStatus(key: ClubOptionalFeatureKey, organizationId: string, capabilities: ClubToolCapabilities, now: Date): Promise<string | null> {
  const reader = statusReaders[key];
  if (!reader) return null;
  try {
    return await reader(organizationId, capabilities, now);
  } catch {
    // A status is a convenience: if it can't be read the tile still links.
    return null;
  }
}

export async function loadClubTools(organizationId: string, capabilities: ClubToolCapabilities, now = new Date()): Promise<ClubToolsView> {
  const enabled = await listEnabledClubFeatures(organizationId);
  const onKeys = clubToolsOnForRole(enabled, capabilities);
  const on = await Promise.all(onKeys.map(async (key) => ({ key, status: await readStatus(key, organizationId, capabilities, now) })));
  return { on, available: clubToolsAvailableToTurnOn(enabled, capabilities) };
}
