import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearDateBounds } from "@/modules/club-meeting-notes/domain";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_UNITS_FEATURE_KEY } from "@/modules/club-units/domain";
import { clubYearFor } from "@/modules/club-rosters/domain";
import {
  CLUB_UNIT_SCORING_FEATURE_KEY,
  SCORING_ITEMS_PER_CLUB_MAX,
  canManageClubUnitScoring,
  maxPointsPerMeeting,
  rankUnits,
  scoreKey,
  scoringItemNameTaken,
  type RankingRow,
} from "@/modules/club-unit-scoring/domain";
import type { ClubMeetingScoresInput, ClubScoringItemCreateInput, ClubScoringItemUpdateInput } from "@/modules/club-unit-scoring/schemas";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Optional unit scoring (#494): what a club's units are scored on, the points each unit earned at each meeting, and the totals
 * and rankings. The callers (the page, the route handlers) have already checked the club role; every write here also needs
 * the feature switched on and only touches this club's rows. Scores are numbers only. Every change is audited with ids and
 * counts, never a name.
 */

/** Who did it: the attendee account of a director or deputy, or a staff user acting as the club's director (#442). */
export type ClubUnitScoringActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export type ClubUnitScoringErrorCode =
  | "FEATURE_OFF" | "ITEM_NOT_FOUND" | "MEETING_NOT_FOUND" | "UNIT_NOT_FOUND"
  | "NAME_TAKEN" | "LIMIT_REACHED" | "POINTS_BELOW_AWARDED" | "SCORE_TOO_HIGH" | "DUPLICATE_ENTRY";

export class ClubUnitScoringError extends Error {
  constructor(public readonly code: ClubUnitScoringErrorCode, message: string) {
    super(message);
    this.name = "ClubUnitScoringError";
  }
}

export type ClubScoringItemView = { id: string; name: string; points: number };
export type ClubScoringUnitView = { id: string; name: string };
export type ClubScoringMeetingView = { id: string; meetingDate: string; scored: boolean };
export type ClubUnitScoringPage = {
  clubYear: string;
  items: ClubScoringItemView[];
  units: ClubScoringUnitView[];
  meetings: ClubScoringMeetingView[];
  /** The meeting whose grid is open, or null when the club has no meeting this year. */
  selectedMeetingId: string | null;
  /** Whether the Units feature is on: when it is off the page can't send the director to the Units page. */
  unitsOn: boolean;
  /** The selected meeting's scores, keyed `unitId:itemId`. A missing key is a blank cell. */
  scores: Record<string, number>;
  maxPerMeeting: number;
  rankings: RankingRow[];
};

/** Whether this viewer and club may manage unit scoring: the one check the page and the route handlers share. */
export async function clubUnitScoringAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<boolean> {
  if (!canManageClubUnitScoring(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_UNIT_SCORING_FEATURE_KEY);
}

/**
 * The page's data for the current club year, or null when this viewer or club may not manage unit scoring. `meetingParam`
 * is the address's `?meeting=`; anything that is not one of this year's meetings falls back to the latest one.
 */
export async function loadClubUnitScoring(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">, meetingParam?: string, now = new Date()): Promise<ClubUnitScoringPage | null> {
  if (!(await clubUnitScoringAvailable(organizationId, capabilities))) return null;
  const prisma = getPrisma();
  const clubYear = clubYearFor(now);
  const bounds = clubYearDateBounds(clubYear);
  const [unitsOn, items, units, meetings, scores] = await Promise.all([
    isClubFeatureEnabled(organizationId, CLUB_UNITS_FEATURE_KEY),
    prisma.clubScoringItem.findMany({ where: { organizationId }, select: { id: true, name: true, points: true }, orderBy: [{ position: "asc" }, { createdAt: "asc" }, { id: "asc" }] }),
    prisma.clubUnit.findMany({ where: { organizationId, clubYear }, select: { id: true, name: true } }),
    prisma.clubMeetingNote.findMany({ where: { organizationId, meetingDate: { gte: bounds.from, lte: bounds.to } }, select: { id: true, meetingDate: true }, orderBy: [{ meetingDate: "desc" }, { id: "asc" }] }),
    prisma.clubUnitScore.findMany({ where: { organizationId, unit: { clubYear }, meetingNote: { meetingDate: { gte: bounds.from, lte: bounds.to } } }, select: { unitId: true, itemId: true, meetingNoteId: true, points: true } }),
  ]);
  const sortedUnits = [...units].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const scoredMeetings = new Set(scores.map((score) => score.meetingNoteId));
  const selected = meetings.find((meeting) => meeting.id === meetingParam) ?? meetings[0] ?? null;
  const cells: Record<string, number> = {};
  for (const score of scores) if (score.meetingNoteId === selected?.id) cells[scoreKey(score.unitId, score.itemId)] = score.points;
  return {
    clubYear,
    items,
    units: sortedUnits,
    meetings: meetings.map((meeting) => ({ id: meeting.id, meetingDate: meeting.meetingDate, scored: scoredMeetings.has(meeting.id) })),
    selectedMeetingId: selected?.id ?? null,
    unitsOn,
    scores: cells,
    maxPerMeeting: maxPointsPerMeeting(items),
    rankings: rankUnits(sortedUnits, scores),
  };
}

/** The line the Club tools tile shows: how many things are scored and how many meetings have scores this year. */
export async function clubUnitScoringStatus(organizationId: string, now = new Date()): Promise<{ items: number; meetingsScored: number }> {
  const prisma = getPrisma();
  const bounds = clubYearDateBounds(clubYearFor(now));
  const [items, scored] = await Promise.all([
    prisma.clubScoringItem.count({ where: { organizationId } }),
    prisma.clubUnitScore.findMany({ where: { organizationId, unit: { clubYear: clubYearFor(now) }, meetingNote: { meetingDate: { gte: bounds.from, lte: bounds.to } } }, distinct: ["meetingNoteId"], select: { meetingNoteId: true } }),
  ]);
  return { items, meetingsScored: scored.length };
}

function creatorFields(actor: ClubUnitScoringActor) {
  return "accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId };
}

function updaterFields(actor: ClubUnitScoringActor) {
  return "accountId" in actor ? { updatedByAccountId: actor.accountId } : { updatedByUserId: actor.userId };
}

function auditActor(actor: ClubUnitScoringActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

type Tx = Prisma.TransactionClient;

async function requireFeature(tx: Tx, organizationId: string) {
  const on = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_UNIT_SCORING_FEATURE_KEY } },
    select: { id: true },
  });
  if (!on) throw new ClubUnitScoringError("FEATURE_OFF", "That page could not be found.");
}

async function recordAudit(tx: Tx, actor: ClubUnitScoringActor, action: string, entityType: "ClubScoringItem" | "ClubMeetingNote", entityId: string, summary: string, metadata: Record<string, Prisma.InputJsonValue>) {
  const who = auditActor(actor);
  await writeAuditLog({
    ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
    action,
    entityType,
    entityId,
    summary,
    metadata: { ...metadata, ...who.metadata },
  }, tx);
}

/**
 * Serializes every unit scoring write for one club for the rest of the transaction, so two item creates cannot both take the
 * last place or the same name, and a save cannot race a change to an item's points. Released at commit.
 */
async function lockClub(tx: Tx, organizationId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`club-unit-scoring:${organizationId}`}))`;
}

const itemNotFound = () => new ClubUnitScoringError("ITEM_NOT_FOUND", "That scoring item could not be found.");
const nameTaken = () => new ClubUnitScoringError("NAME_TAKEN", "Another scoring item already has that name.");

/** Adds a scoring item. Needs the feature on, an unused name and room under the limit. */
export async function createClubScoringItem(organizationId: string, input: ClubScoringItemCreateInput, actor: ClubUnitScoringActor): Promise<{ id: string }> {
  return getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    await lockClub(tx, organizationId);
    const existing = await tx.clubScoringItem.findMany({ where: { organizationId }, select: { name: true, position: true } });
    if (existing.length >= SCORING_ITEMS_PER_CLUB_MAX) throw new ClubUnitScoringError("LIMIT_REACHED", `A club can score at most ${SCORING_ITEMS_PER_CLUB_MAX} things. Delete one first.`);
    if (scoringItemNameTaken(input.name, existing)) throw nameTaken();
    const created = await tx.clubScoringItem.create({
      data: { organizationId, name: input.name, points: input.points, position: existing.reduce((top, row) => Math.max(top, row.position + 1), 0), ...creatorFields(actor) },
      select: { id: true },
    });
    await recordAudit(tx, actor, "CLUB_SCORING_ITEM_ADDED", "ClubScoringItem", created.id, "Added a unit scoring item.", { organizationId, points: input.points });
    return created;
  });
}

/** Changes an item's name or points. Points can't go below a score already given for it. */
export async function updateClubScoringItem(organizationId: string, itemId: string, input: ClubScoringItemUpdateInput, actor: ClubUnitScoringActor): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    await lockClub(tx, organizationId);
    const item = await tx.clubScoringItem.findFirst({ where: { id: itemId, organizationId }, select: { id: true, name: true, points: true } });
    if (!item) throw itemNotFound();
    const data: Prisma.ClubScoringItemUncheckedUpdateInput = {};
    const changed: string[] = [];
    if (input.name !== undefined && input.name !== item.name) {
      const others = await tx.clubScoringItem.findMany({ where: { organizationId, id: { not: item.id } }, select: { name: true } });
      if (scoringItemNameTaken(input.name, others)) throw nameTaken();
      data.name = input.name;
      changed.push("name");
    }
    if (input.points !== undefined && input.points !== item.points) {
      const over = await tx.clubUnitScore.count({ where: { itemId: item.id, organizationId, points: { gt: input.points } } });
      if (over > 0) throw new ClubUnitScoringError("POINTS_BELOW_AWARDED", `Some units were already given more than ${input.points} on this. Lower those scores first.`);
      data.points = input.points;
      changed.push("points");
    }
    if (changed.length === 0) return;
    await tx.clubScoringItem.update({ where: { id: item.id }, data });
    await recordAudit(tx, actor, "CLUB_SCORING_ITEM_UPDATED", "ClubScoringItem", item.id, "Changed a unit scoring item.", { organizationId, changed });
  });
}

/** Deletes an item and the scores given for it. */
export async function deleteClubScoringItem(organizationId: string, itemId: string, actor: ClubUnitScoringActor): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    await lockClub(tx, organizationId);
    const item = await tx.clubScoringItem.findFirst({ where: { id: itemId, organizationId }, select: { id: true } });
    if (!item) throw itemNotFound();
    const scores = await tx.clubUnitScore.count({ where: { itemId: item.id } });
    const removed = await tx.clubScoringItem.deleteMany({ where: { id: item.id, organizationId } });
    if (removed.count === 0) throw itemNotFound();
    await recordAudit(tx, actor, "CLUB_SCORING_ITEM_DELETED", "ClubScoringItem", item.id, "Deleted a unit scoring item.", { organizationId, scoresDeleted: scores });
  });
}

/**
 * Saves the cells of one meeting's grid that the person changed: each entry is a unit and an item with its points, or null to
 * clear it. Only the cells sent are written, so a page that was open while someone else scored another unit cannot erase that
 * score. The meeting must be this club's, each unit one of the club's units for that meeting's club year, each item this
 * club's, and each score no more than the item's points.
 */
export async function saveClubMeetingScores(organizationId: string, meetingNoteId: string, input: ClubMeetingScoresInput, actor: ClubUnitScoringActor): Promise<{ saved: number; cleared: number }> {
  return getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    await lockClub(tx, organizationId);
    const meeting = await tx.clubMeetingNote.findFirst({ where: { id: meetingNoteId, organizationId }, select: { id: true, meetingDate: true } });
    if (!meeting) throw new ClubUnitScoringError("MEETING_NOT_FOUND", "That meeting could not be found.");
    const clubYear = clubYearFor(new Date(`${meeting.meetingDate}T12:00:00Z`));
    const [units, items] = await Promise.all([
      tx.clubUnit.findMany({ where: { organizationId, clubYear }, select: { id: true } }),
      tx.clubScoringItem.findMany({ where: { organizationId }, select: { id: true, points: true } }),
    ]);
    const unitIds = new Set(units.map((unit) => unit.id));
    const maxByItem = new Map(items.map((item) => [item.id, item.points]));
    const seen = new Set<string>();
    const sets: Array<{ unitId: string; itemId: string; points: number }> = [];
    const clears: Array<{ unitId: string; itemId: string }> = [];
    for (const entry of input.scores) {
      if (!unitIds.has(entry.unitId)) throw new ClubUnitScoringError("UNIT_NOT_FOUND", "That unit could not be found for this meeting's club year.");
      const max = maxByItem.get(entry.itemId);
      if (max === undefined) throw itemNotFound();
      const key = scoreKey(entry.unitId, entry.itemId);
      if (seen.has(key)) throw new ClubUnitScoringError("DUPLICATE_ENTRY", "A unit and item can be scored only once.");
      seen.add(key);
      if (entry.points === null) { clears.push({ unitId: entry.unitId, itemId: entry.itemId }); continue; }
      if (entry.points > max) throw new ClubUnitScoringError("SCORE_TOO_HIGH", `A unit can earn at most ${max} on this.`);
      sets.push({ unitId: entry.unitId, itemId: entry.itemId, points: entry.points });
    }
    for (const row of clears) await tx.clubUnitScore.deleteMany({ where: { organizationId, meetingNoteId: meeting.id, unitId: row.unitId, itemId: row.itemId } });
    for (const row of sets) {
      await tx.clubUnitScore.upsert({
        where: { meetingNoteId_unitId_itemId: { meetingNoteId: meeting.id, unitId: row.unitId, itemId: row.itemId } },
        update: { points: row.points, ...updaterFields(actor) },
        create: { organizationId, meetingNoteId: meeting.id, unitId: row.unitId, itemId: row.itemId, points: row.points, ...updaterFields(actor) },
      });
    }
    if (sets.length + clears.length > 0) {
      await recordAudit(tx, actor, "CLUB_UNIT_SCORES_SAVED", "ClubMeetingNote", meeting.id, "Saved unit scores for a meeting.", {
        organizationId, scores: sets.length, cleared: clears.length, totalPoints: sets.reduce((total, row) => total + row.points, 0),
      });
    }
    return { saved: sets.length, cleared: clears.length };
  });
}

/** The number of scores that would be deleted with each of these meeting notes, by note id. Only notes that have scores are listed. */
export async function scoreCountsByMeeting(organizationId: string, noteIds: readonly string[]): Promise<Record<string, number>> {
  if (noteIds.length === 0) return {};
  const rows = await getPrisma().clubUnitScore.groupBy({ by: ["meetingNoteId"], where: { organizationId, meetingNoteId: { in: [...noteIds] } }, _count: { _all: true } });
  return Object.fromEntries(rows.map((row) => [row.meetingNoteId, row._count._all]));
}

/** The number of scores that would be deleted with each of these units, by unit id. Only units that have scores are listed. */
export async function scoreCountsByUnit(organizationId: string, unitIds: readonly string[]): Promise<Record<string, number>> {
  if (unitIds.length === 0) return {};
  const rows = await getPrisma().clubUnitScore.groupBy({ by: ["unitId"], where: { organizationId, unitId: { in: [...unitIds] } }, _count: { _all: true } });
  return Object.fromEntries(rows.map((row) => [row.unitId, row._count._all]));
}
