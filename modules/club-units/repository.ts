import "server-only";

import { Prisma } from "@prisma/client";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import {
  CLUB_UNITS_FEATURE_KEY,
  UNITS_PER_CLUB_MAX,
  canManageClubUnits,
  unitNameTaken,
  type UnitRole,
} from "@/modules/club-units/domain";
import type { ClubUnitUpdateInput } from "@/modules/club-units/schemas";
import { clubRosterAttendeeTypeLabels, clubYearFor } from "@/modules/club-rosters/domain";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Optional club units (#1690): the units a club's director or deputy made for the club year, and who is in each. The callers
 * (the page, the route handlers) have already checked the club role; every write here also needs the feature switched on and
 * only touches this club's rows. Counselor, captain and scribe are roster members shown as labels; nothing here creates an
 * account or an access. Deleting a unit unassigns its members and never deletes one. Every change is audited with ids and
 * counts, never a name or a note.
 */

/** Who did it: the attendee account of a director or deputy, or a staff user acting as the club's director (#442). */
export type ClubUnitActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export type ClubUnitErrorCode = "FEATURE_OFF" | "UNIT_NOT_FOUND" | "MEMBER_NOT_FOUND" | "NAME_TAKEN" | "LIMIT_REACHED";

export class ClubUnitError extends Error {
  constructor(public readonly code: ClubUnitErrorCode, message: string) {
    super(message);
    this.name = "ClubUnitError";
  }
}

export type ClubUnitPerson = { id: string; name: string; typeLabel: string };
export type ClubUnitView = {
  id: string;
  name: string;
  counselor: ClubUnitPerson | null;
  captain: ClubUnitPerson | null;
  scribe: ClubUnitPerson | null;
  members: ClubUnitPerson[];
  /** Unit scores (#494) that deleting this unit would also delete; 0 for a club that never scored. */
  scoreCount: number;
};
export type ClubUnitList = {
  clubYear: string;
  units: ClubUnitView[];
  /** Active people not in any unit. */
  unplaced: ClubUnitPerson[];
  /** Everyone who can be named counselor, captain or scribe: this club year's people who are not removed. */
  people: ClubUnitPerson[];
};

/** Whether this viewer and club may manage units: the one check the page and the route handlers share. */
export async function clubUnitsAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<boolean> {
  if (!canManageClubUnits(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_UNITS_FEATURE_KEY);
}

/**
 * The units to offer on the roster (a filter, and a unit name on each row), or null when the club has not switched units
 * on. Anyone who may see the roster sees the names; nothing about a unit is more private than the roster itself.
 */
export async function rosterUnitOptions(organizationId: string, clubYear: string): Promise<Array<{ id: string; name: string }> | null> {
  if (!(await isClubFeatureEnabled(organizationId, CLUB_UNITS_FEATURE_KEY))) return null;
  const rows = await getPrisma().clubUnit.findMany({ where: { organizationId, clubYear }, select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** Unit names by roster member id for an export, or null when the club has units off. */
export async function unitNamesByMember(organizationId: string, clubYear: string): Promise<Record<string, string> | null> {
  if (!(await isClubFeatureEnabled(organizationId, CLUB_UNITS_FEATURE_KEY))) return null;
  const rows = await getPrisma().clubUnit.findMany({
    where: { organizationId, clubYear },
    select: { name: true, members: { where: { status: "ACTIVE" }, select: { id: true } } },
  });
  return Object.fromEntries(rows.flatMap((unit) => unit.members.map((member) => [member.id, unit.name] as const)));
}

const personSelect = { id: true, attendeeType: true, status: true, unitId: true, person: { select: { firstName: true, lastName: true } } } as const;
type PersonRow = { id: string; attendeeType: keyof typeof clubRosterAttendeeTypeLabels; status: string; unitId: string | null; person: { firstName: string; lastName: string } | null };

function toPerson(row: PersonRow): ClubUnitPerson {
  return { id: row.id, name: row.person ? formatPersonName(row.person) : "Unnamed", typeLabel: clubRosterAttendeeTypeLabels[row.attendeeType] };
}

const byName = (a: ClubUnitPerson, b: ClubUnitPerson) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** The club year's units with their members, or null when this viewer or club may not manage units. */
export async function loadClubUnits(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">, now = new Date()): Promise<ClubUnitList | null> {
  if (!(await clubUnitsAvailable(organizationId, capabilities))) return null;
  const clubYear = clubYearFor(now);
  const prisma = getPrisma();
  const [units, members, scoreCounts] = await Promise.all([
    prisma.clubUnit.findMany({
      where: { organizationId, clubYear },
      select: { id: true, name: true, counselorMemberId: true, captainMemberId: true, scribeMemberId: true },
    }),
    prisma.clubRosterMember.findMany({ where: { organizationId, clubYear, status: { not: "REMOVED" } }, select: personSelect }),
    prisma.clubUnitScore.groupBy({ by: ["unitId"], where: { organizationId, unit: { clubYear } }, _count: { _all: true } }),
  ]);
  const scoreCountByUnit = new Map(scoreCounts.map((row) => [row.unitId, row._count._all]));
  const people = members.map((row) => ({ row, person: toPerson(row as PersonRow) })).sort((a, b) => byName(a.person, b.person));
  const personById = new Map(people.map(({ person }) => [person.id, person]));
  // Only this year's units count: a leftover link to another year's unit reads as unplaced. Inactive people are in no list here.
  const unitIds = new Set(units.map((unit) => unit.id));
  const placed = (unitId: string) => people.filter(({ row }) => row.unitId === unitId && row.status === "ACTIVE").map(({ person }) => person);
  const views: ClubUnitView[] = units
    .map((unit) => ({
      id: unit.id,
      name: unit.name,
      counselor: (unit.counselorMemberId && personById.get(unit.counselorMemberId)) || null,
      captain: (unit.captainMemberId && personById.get(unit.captainMemberId)) || null,
      scribe: (unit.scribeMemberId && personById.get(unit.scribeMemberId)) || null,
      members: placed(unit.id),
      scoreCount: scoreCountByUnit.get(unit.id) ?? 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    clubYear,
    units: views,
    unplaced: people.filter(({ row }) => row.status === "ACTIVE" && !(row.unitId && unitIds.has(row.unitId))).map(({ person }) => person),
    people: people.map(({ person }) => person),
  };
}

function actorFields(actor: ClubUnitActor) {
  return "accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId };
}

function auditActor(actor: ClubUnitActor) {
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
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_UNITS_FEATURE_KEY } },
    select: { id: true },
  });
  if (!on) throw new ClubUnitError("FEATURE_OFF", "That page could not be found.");
}

async function recordAudit(tx: Tx, actor: ClubUnitActor, action: string, entityId: string, summary: string, metadata: Record<string, Prisma.InputJsonValue>) {
  const who = auditActor(actor);
  await writeAuditLog({
    ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
    action,
    entityType: "ClubUnit",
    entityId,
    summary,
    metadata: { ...metadata, ...who.metadata },
  }, tx);
}

const unitNotFound = () => new ClubUnitError("UNIT_NOT_FOUND", "That unit could not be found.");
const nameTaken = () => new ClubUnitError("NAME_TAKEN", "This club already has a unit with that name. Choose another name.");

/** One of this club's units for this club year, or the same "not found" as another club's or a made-up id. */
async function findUnit(tx: Tx, organizationId: string, unitId: string, clubYear: string) {
  const unit = await tx.clubUnit.findFirst({ where: { id: unitId, organizationId, clubYear }, select: { id: true, name: true } });
  if (!unit) throw unitNotFound();
  return unit;
}

/** Creates a unit for the current club year. Needs the feature on, a free name and room under the limit. */
export async function createClubUnit(organizationId: string, input: { name: string }, actor: ClubUnitActor, now = new Date()): Promise<{ id: string; name: string }> {
  const clubYear = clubYearFor(now);
  try {
    return await getPrisma().$transaction(async (tx) => {
      await requireFeature(tx, organizationId);
      const existing = await tx.clubUnit.findMany({ where: { organizationId, clubYear }, select: { name: true } });
      if (existing.length >= UNITS_PER_CLUB_MAX) throw new ClubUnitError("LIMIT_REACHED", `A club can have at most ${UNITS_PER_CLUB_MAX} units. Delete one first.`);
      if (unitNameTaken(input.name, existing)) throw nameTaken();
      const created = await tx.clubUnit.create({ data: { organizationId, clubYear, name: input.name, ...actorFields(actor) }, select: { id: true, name: true } });
      await recordAudit(tx, actor, "CLUB_UNIT_CREATED", created.id, "Added a unit to the club.", { organizationId, clubYear });
      return created;
    });
  } catch (error) {
    // Two creates of one name racing past the check: the unique index rejects the second.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw nameTaken();
    throw error;
  }
}

const ROLE_COLUMNS: Record<UnitRole, "counselorMemberId" | "captainMemberId" | "scribeMemberId"> = {
  counselor: "counselorMemberId",
  captain: "captainMemberId",
  scribe: "scribeMemberId",
};

/** Renames a unit and/or sets or clears its counselor, captain and scribe. Each named person must be on this club's roster this club year. */
export async function updateClubUnit(organizationId: string, unitId: string, input: ClubUnitUpdateInput, actor: ClubUnitActor, now = new Date()): Promise<void> {
  const clubYear = clubYearFor(now);
  try {
    await getPrisma().$transaction(async (tx) => {
      await requireFeature(tx, organizationId);
      const unit = await findUnit(tx, organizationId, unitId, clubYear);
      const data: Prisma.ClubUnitUncheckedUpdateInput = {};
      const changed: string[] = [];
      if (input.name !== undefined && input.name !== unit.name) {
        const others = await tx.clubUnit.findMany({ where: { organizationId, clubYear, id: { not: unit.id } }, select: { name: true } });
        if (unitNameTaken(input.name, others)) throw nameTaken();
        data.name = input.name;
        changed.push("name");
      }
      for (const role of Object.keys(ROLE_COLUMNS) as UnitRole[]) {
        const column = ROLE_COLUMNS[role];
        const value = input[column];
        if (value === undefined) continue;
        if (value !== null) {
          const member = await tx.clubRosterMember.findFirst({ where: { id: value, organizationId, clubYear, status: { not: "REMOVED" } }, select: { id: true } });
          if (!member) throw new ClubUnitError("MEMBER_NOT_FOUND", "That person isn't on this club's roster.");
        }
        data[column] = value;
        changed.push(role);
      }
      if (changed.length === 0) return;
      await tx.clubUnit.update({ where: { id: unit.id }, data });
      await recordAudit(tx, actor, "CLUB_UNIT_UPDATED", unit.id, "Changed a unit of the club.", { organizationId, clubYear, changed });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw nameTaken();
    throw error;
  }
}

/** Deletes a unit. Its members are unassigned and its roles cleared by the database; no roster member is deleted. */
export async function deleteClubUnit(organizationId: string, unitId: string, actor: ClubUnitActor, now = new Date()): Promise<{ unassigned: number }> {
  const clubYear = clubYearFor(now);
  return getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const unit = await findUnit(tx, organizationId, unitId, clubYear);
    const unassigned = await tx.clubRosterMember.count({ where: { organizationId, unitId: unit.id, status: "ACTIVE" } });
    // Unit scores (#494) go with the unit: counted so the audit says how many were lost (0 for a club that never scored).
    const scoresDeleted = await tx.clubUnitScore.count({ where: { unitId: unit.id } });
    const removed = await tx.clubUnit.deleteMany({ where: { id: unit.id, organizationId } });
    if (removed.count === 0) throw unitNotFound();
    await recordAudit(tx, actor, "CLUB_UNIT_DELETED", unit.id, "Deleted a unit of the club.", { organizationId, clubYear, membersUnassigned: unassigned, ...(scoresDeleted > 0 ? { scoresDeleted } : {}) });
    return { unassigned };
  });
}

/**
 * Places a member in a unit, or in none (`unitId` null). A member is in at most one unit, so placing one moves them. Both the
 * unit and the member must be this club's, for this club year; only an active member can be placed.
 */
export async function assignClubUnitMember(organizationId: string, memberId: string, unitId: string | null, actor: ClubUnitActor, now = new Date()): Promise<void> {
  const clubYear = clubYearFor(now);
  try {
  await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const member = await tx.clubRosterMember.findFirst({ where: { id: memberId, organizationId, clubYear, status: "ACTIVE" }, select: { id: true, unitId: true } });
    if (!member) throw new ClubUnitError("MEMBER_NOT_FOUND", "That person isn't on this club's roster.");
    if (unitId !== null) await findUnit(tx, organizationId, unitId, clubYear);
    if (member.unitId === unitId) return;
    await tx.clubRosterMember.updateMany({ where: { id: member.id, organizationId }, data: { unitId } });
    await recordAudit(tx, actor, unitId ? "CLUB_UNIT_MEMBER_PLACED" : "CLUB_UNIT_MEMBER_REMOVED", unitId ?? member.unitId ?? member.id, unitId ? "Placed a member in a unit." : "Took a member out of a unit.", {
      organizationId, clubYear, memberId: member.id, ...(member.unitId ? { fromUnitId: member.unitId } : {}),
    });
  });
  } catch (error) {
    // The unit was deleted between the check and the write: the same "not found" as a made-up unit.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") throw unitNotFound();
    throw error;
  }
}
