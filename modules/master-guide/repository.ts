import "server-only";

import { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { DataKeyUnavailableError } from "@/lib/secret-box";
import { openBirthDate } from "@/modules/club-rosters/birth-dates";
import { ageOn, calendarDateOf, clubYearFor, parseCalendarDate } from "@/modules/club-rosters/domain";
import type { MasterGuideAreaActor, MasterGuideClubActor, MasterGuideConferenceActor } from "@/modules/master-guide/access";
import { areaClubWhere, conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { coordinatorMinistriesForAccount } from "@/modules/organizations/area-coordinators";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import {
  MASTER_GUIDE_FEATURE_KEY,
  MASTER_GUIDE_MIN_START_AGE,
  MasterGuideError,
  addProblem,
  areaCoordinatorMayApproveForClub,
  canTransition,
  clubApprovalProblem,
  isChecklistEditable,
  isEditable,
  isMasterGuideStatus,
  masterGuideWindow,
  type MasterGuideStatus,
  type MasterGuideWindow,
  BIRTH_DATE_NEEDED,
  BIRTH_DATE_UNREADABLE,
  BIRTH_DATE_UNREADABLE_MESSAGE,
  type RosterBirthDate,
} from "@/modules/master-guide/domain";
import { checklistProgress, CURRENT_MASTER_GUIDE_EDITION, findRequirementLine, type ChecklistRecord } from "@/modules/master-guide/requirements";
import { hasInvestitureFilters, type InvestitureFilters, type InvestitureRow } from "@/modules/master-guide/investiture-domain";

/**
 * Master Guide candidates (#1698). Every function here re-checks that the club has the feature on, so a page or route that
 * forgot to would still find nothing. The roster's sealed birth date is opened only to work out an age and is never
 * returned or stored here. Every add, change, removal and approval writes an audit entry with ids and the status change.
 */

type Db = Prisma.TransactionClient;

/** The candidate's edition and recorded lines, as every reader of the checklist selects them. */
const checklistSelect = {
  requirementEdition: true,
  requirementRecords: { select: { edition: true, itemKey: true, completedOn: true, initials: true } },
} satisfies Prisma.MasterGuideCandidateSelect;

export type CandidateChecklist = { edition: string; records: ChecklistRecord[] };

function toChecklist(candidate: Prisma.MasterGuideCandidateGetPayload<{ select: typeof checklistSelect }>): CandidateChecklist {
  return {
    edition: candidate.requirementEdition,
    records: candidate.requirementRecords
      .filter((record) => record.edition === candidate.requirementEdition)
      .map((record) => ({ itemKey: record.itemKey, completedOn: calendarDateOf(record.completedOn), initials: record.initials })),
  };
}

export type MasterGuideRow = {
  id: string;
  personId: string;
  name: string;
  startedOn: string;
  mentorName: string | null;
  status: MasterGuideStatus;
  window: MasterGuideWindow | null;
  clubApprovedOn: string | null;
  areaApprovedOn: string | null;
  conferenceApprovedOn: string | null;
  /** Why the club cannot approve right now (age, missing birth date), or null when it can. Only while in progress. */
  approvalProblem: string | null;
  checklist: CandidateChecklist;
};

export type MasterGuideEligible = { personId: string; name: string };

export type MasterGuideList = {
  clubYear: string;
  rows: MasterGuideRow[];
  /** Active people 16 or older this club year who are not candidates yet. */
  eligible: MasterGuideEligible[];
  /** Active people with no birth date on the roster, who cannot be added until it is there. */
  needBirthDate: string[];
  /** Active people whose roster birth date could not be read, so no age can be worked out. */
  unreadableBirthDate: string[];
};

export type AreaApprovalRow = {
  id: string;
  organizationId: string;
  clubName: string;
  name: string;
  startedOn: string;
  mentorName: string | null;
  clubApprovedOn: string | null;
  window: MasterGuideWindow | null;
  checklist: CandidateChecklist;
};

/** Opens a sealed birth date. A sealed value that cannot be opened (a key or setup problem) is "unreadable", not "missing"; the error is logged, never the value. */
function openBirthDateOrFlag(sealed: string | null): RosterBirthDate {
  if (!sealed) return null;
  try {
    return openBirthDate(sealed);
  } catch (error) {
    // Locked while the personal-data key is unavailable: shown as unreadable, without a log line per row (the keyring logs once).
    if (!(error instanceof DataKeyUnavailableError)) logError("A roster birth date could not be opened for Master Guide tracking", error);
    return BIRTH_DATE_UNREADABLE;
  }
}

function birthDateProblemCode(problem: string, otherwise: "TOO_YOUNG_TO_START" | "TOO_YOUNG_TO_APPROVE") {
  if (problem === BIRTH_DATE_NEEDED) return "BIRTH_DATE_NEEDED" as const;
  if (problem === BIRTH_DATE_UNREADABLE_MESSAGE) return "BIRTH_DATE_UNREADABLE" as const;
  if (problem.startsWith("Enter")) return "INVALID_DATE" as const;
  return otherwise;
}

function attributionData(actor: MasterGuideClubActor) {
  return "accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId };
}

function auditActor(actor: MasterGuideClubActor | MasterGuideAreaActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { actAsId: actor.actAsId, ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

async function assertClubAndFeature(db: Db, organizationId: string) {
  const club = await db.organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new MasterGuideError("NOT_FOUND", "That club could not be found.");
  const on = await db.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: MASTER_GUIDE_FEATURE_KEY } },
    select: { id: true },
  });
  if (!on) throw new MasterGuideError("FEATURE_OFF", "Master Guide tracking is off for this club.");
}

/** The birth date the roster holds for a person in this club: the newest active row that has one. Never returned to a caller outside this module. */
async function rosterBirthDate(db: Db, organizationId: string, personId: string): Promise<RosterBirthDate> {
  const rows = await db.clubRosterMember.findMany({
    where: { organizationId, personId, status: "ACTIVE" },
    orderBy: { clubYear: "desc" },
    select: { sealedBirthDate: true },
  });
  let unreadable = false;
  for (const row of rows) {
    const opened = openBirthDateOrFlag(row.sealedBirthDate);
    if (opened === BIRTH_DATE_UNREADABLE) unreadable = true;
    else if (opened) return opened;
  }
  return unreadable ? BIRTH_DATE_UNREADABLE : null;
}

/** Whether the feature is on for this club: the one check the pages share. */
export async function masterGuideAvailable(organizationId: string): Promise<boolean> {
  return isClubFeatureEnabled(organizationId, MASTER_GUIDE_FEATURE_KEY);
}

/** Whether any club has the feature on, so an Area Coordinator's menu shows the approvals only when there could be some. */
export async function anyClubUsesMasterGuide(): Promise<boolean> {
  const count = await getPrisma().clubOptionalFeature.count({ where: { featureKey: MASTER_GUIDE_FEATURE_KEY } });
  return count > 0;
}

/** The club's list, or null when the feature is off. */
export async function loadMasterGuide(organizationId: string, now = new Date()): Promise<MasterGuideList | null> {
  if (!(await masterGuideAvailable(organizationId))) return null;
  const prisma = getPrisma();
  const clubYear = clubYearFor(now);
  const today = calendarDateOf(now);
  const [candidates, members] = await Promise.all([
    prisma.masterGuideCandidate.findMany({
      where: { organizationId },
      select: {
        id: true, personId: true, startedOn: true, mentorName: true, status: true, clubApprovedAt: true, areaApprovedAt: true, conferenceApprovedAt: true,
        person: { select: { firstName: true, lastName: true } },
        ...checklistSelect,
      },
    }),
    prisma.clubRosterMember.findMany({
      where: { organizationId, status: "ACTIVE", personId: { not: null } },
      orderBy: { clubYear: "desc" },
      select: { personId: true, clubYear: true, sealedBirthDate: true, person: { select: { firstName: true, lastName: true } } },
    }),
  ]);
  // One birth date per person: the newest active row that has one. The sealed value is opened here and dropped.
  const birthByPerson = new Map<string, string>();
  const unreadable = new Set<string>();
  for (const member of members) {
    if (!member.personId || birthByPerson.has(member.personId)) continue;
    const opened = openBirthDateOrFlag(member.sealedBirthDate);
    if (opened === BIRTH_DATE_UNREADABLE) unreadable.add(member.personId);
    else if (opened) birthByPerson.set(member.personId, opened);
  }
  const rows: MasterGuideRow[] = candidates
    .map((candidate): MasterGuideRow => {
      const startedOn = calendarDateOf(candidate.startedOn);
      const status = isMasterGuideStatus(candidate.status) ? candidate.status : "IN_PROGRESS";
      const clubApprovedOn = candidate.clubApprovedAt ? calendarDateOf(candidate.clubApprovedAt) : null;
      return {
        id: candidate.id,
        personId: candidate.personId,
        name: formatPersonName(candidate.person),
        startedOn,
        mentorName: candidate.mentorName,
        status,
        window: masterGuideWindow(startedOn, today, clubApprovedOn),
        clubApprovedOn,
        areaApprovedOn: candidate.areaApprovedAt ? calendarDateOf(candidate.areaApprovedAt) : null,
        conferenceApprovedOn: candidate.conferenceApprovedAt ? calendarDateOf(candidate.conferenceApprovedAt) : null,
        approvalProblem: status === "IN_PROGRESS" ? clubApprovalProblem(birthByPerson.get(candidate.personId) ?? (unreadable.has(candidate.personId) ? BIRTH_DATE_UNREADABLE : null), today) : null,
        checklist: toChecklist(candidate),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const taken = new Set(candidates.map((candidate) => candidate.personId));
  const thisYear = members.filter((member) => member.clubYear === clubYear && member.personId && !taken.has(member.personId));
  const seen = new Set<string>();
  const eligible: MasterGuideEligible[] = [];
  const needBirthDate: string[] = [];
  const unreadableBirthDate: string[] = [];
  for (const member of thisYear) {
    const personId = member.personId!;
    if (seen.has(personId)) continue;
    seen.add(personId);
    const name = formatPersonName(member.person ?? {});
    const birth = birthByPerson.get(personId);
    if (!birth && unreadable.has(personId)) {
      unreadableBirthDate.push(name);
      continue;
    }
    if (!birth) {
      needBirthDate.push(name);
      continue;
    }
    const age = ageOn(birth, today);
    if (age !== null && age >= MASTER_GUIDE_MIN_START_AGE) eligible.push({ personId, name });
  }
  eligible.sort((a, b) => a.name.localeCompare(b.name));
  needBirthDate.sort((a, b) => a.localeCompare(b));
  unreadableBirthDate.sort((a, b) => a.localeCompare(b));
  return { clubYear, rows, eligible, needBirthDate, unreadableBirthDate };
}

export async function addCandidate(
  organizationId: string,
  input: { personId: string; startedOn: string; mentorName?: string | null },
  actor: MasterGuideClubActor,
  now = new Date(),
) {
  const prisma = getPrisma();
  try {
    return await prisma.$transaction(async (tx) => {
      await assertClubAndFeature(tx, organizationId);
      const member = await tx.clubRosterMember.findFirst({
        where: { organizationId, personId: input.personId, status: "ACTIVE", clubYear: clubYearFor(now) },
        select: { id: true },
      });
      if (!member) throw new MasterGuideError("NOT_ON_ROSTER", "Pick someone on this club year's active roster.");
      const birthDate = await rosterBirthDate(tx, organizationId, input.personId);
      const problem = addProblem(birthDate, input.startedOn);
      if (problem) {
        throw new MasterGuideError(
          birthDateProblemCode(problem, "TOO_YOUNG_TO_START"),
          problem,
        );
      }
      const created = await tx.masterGuideCandidate.create({
        data: {
          organizationId,
          personId: input.personId,
          startedOn: new Date(`${input.startedOn}T00:00:00.000Z`),
          mentorName: input.mentorName ?? null,
          status: "IN_PROGRESS",
          requirementEdition: CURRENT_MASTER_GUIDE_EDITION,
          ...attributionData(actor),
        },
        select: { id: true },
      });
      const who = auditActor(actor);
      await writeAuditLog({
        ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
        action: "MASTER_GUIDE_CANDIDATE_ADDED",
        entityType: "MasterGuideCandidate",
        entityId: created.id,
        summary: "Added a Master Guide candidate.",
        metadata: { organizationId, personId: input.personId, startedOn: input.startedOn, toStatus: "IN_PROGRESS", ...who.metadata },
      }, tx);
      return created;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new MasterGuideError("ALREADY_A_CANDIDATE", "That person is already a Master Guide candidate in this club.");
    }
    throw error;
  }
}

/**
 * Holds the candidate's row until the transaction ends, so a checklist write or a removal cannot interleave with an
 * approval (which updates that row). Read the status after this, never before.
 */
async function lockCandidate(db: Db, organizationId: string, candidateId: string) {
  await db.$queryRaw`SELECT "id" FROM "MasterGuideCandidate" WHERE "id" = ${candidateId} AND "organizationId" = ${organizationId} FOR UPDATE`;
}

async function loadOwnCandidate(db: Db, organizationId: string, candidateId: string) {
  const candidate = await db.masterGuideCandidate.findFirst({
    where: { id: candidateId, organizationId },
    select: { id: true, personId: true, startedOn: true, mentorName: true, status: true },
  });
  if (!candidate) throw new MasterGuideError("NOT_FOUND", "That candidate could not be found.");
  const status = isMasterGuideStatus(candidate.status) ? candidate.status : null;
  if (!status) throw new MasterGuideError("WRONG_STATUS", "That candidate's status is not recognised.");
  return { ...candidate, status };
}

export async function updateCandidate(
  organizationId: string,
  candidateId: string,
  input: { startedOn: string; mentorName?: string | null },
  actor: MasterGuideClubActor,
) {
  await getPrisma().$transaction(async (tx) => {
    await assertClubAndFeature(tx, organizationId);
    const candidate = await loadOwnCandidate(tx, organizationId, candidateId);
    if (!isEditable(candidate.status)) throw new MasterGuideError("WRONG_STATUS", "Only a candidate still in progress can be changed.");
    const birthDate = await rosterBirthDate(tx, organizationId, candidate.personId);
    const problem = addProblem(birthDate, input.startedOn);
    if (problem) {
      throw new MasterGuideError(
        birthDateProblemCode(problem, "TOO_YOUNG_TO_START"),
        problem,
      );
    }
    const mentorName = input.mentorName ?? null;
    const result = await tx.masterGuideCandidate.updateMany({
      where: { id: candidateId, organizationId, status: "IN_PROGRESS" },
      data: { startedOn: new Date(`${input.startedOn}T00:00:00.000Z`), mentorName },
    });
    if (result.count === 0) throw new MasterGuideError("WRONG_STATUS", "Only a candidate still in progress can be changed.");
    const who = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
      action: "MASTER_GUIDE_CANDIDATE_UPDATED",
      entityType: "MasterGuideCandidate",
      entityId: candidateId,
      summary: "Changed a Master Guide candidate's start date or mentor.",
      metadata: {
        organizationId,
        personId: candidate.personId,
        fromStartedOn: calendarDateOf(candidate.startedOn),
        toStartedOn: input.startedOn,
        mentorChanged: (candidate.mentorName ?? null) !== mentorName,
        fromStatus: "IN_PROGRESS",
        toStatus: "IN_PROGRESS",
        ...who.metadata,
      },
    }, tx);
  });
}

export async function removeCandidate(organizationId: string, candidateId: string, actor: MasterGuideClubActor) {
  await getPrisma().$transaction(async (tx) => {
    await assertClubAndFeature(tx, organizationId);
    await lockCandidate(tx, organizationId, candidateId);
    const candidate = await loadOwnCandidate(tx, organizationId, candidateId);
    if (!isEditable(candidate.status)) throw new MasterGuideError("WRONG_STATUS", "Only a candidate still in progress can be removed.");
    // Counted before the delete, which takes the checklist records with it.
    const checklistRecordsErased = await tx.masterGuideRequirementRecord.count({ where: { candidateId } });
    const result = await tx.masterGuideCandidate.deleteMany({ where: { id: candidateId, organizationId, status: "IN_PROGRESS" } });
    if (result.count === 0) throw new MasterGuideError("WRONG_STATUS", "Only a candidate still in progress can be removed.");
    const who = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
      action: "MASTER_GUIDE_CANDIDATE_REMOVED",
      entityType: "MasterGuideCandidate",
      entityId: candidateId,
      summary: "Removed a Master Guide candidate.",
      metadata: { organizationId, personId: candidate.personId, fromStatus: "IN_PROGRESS", checklistRecordsErased, ...who.metadata },
    }, tx);
  });
}

/** The club approves: IN_PROGRESS to CLUB_APPROVED, only when the candidate is 18 or older today and the roster has a birth date. */
export async function approveForClub(organizationId: string, candidateId: string, actor: MasterGuideClubActor, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    await assertClubAndFeature(tx, organizationId);
    const candidate = await loadOwnCandidate(tx, organizationId, candidateId);
    if (!canTransition(candidate.status, "CLUB_APPROVED")) throw new MasterGuideError("WRONG_STATUS", "Only a candidate still in progress can be approved by the club.");
    const onRoster = await tx.clubRosterMember.findFirst({
      where: { organizationId, personId: candidate.personId, status: "ACTIVE", clubYear: clubYearFor(now) },
      select: { id: true },
    });
    if (!onRoster) throw new MasterGuideError("NOT_ON_ROSTER", "This person is no longer on this club year's active roster, so the club cannot approve them.");
    const today = calendarDateOf(now);
    const problem = clubApprovalProblem(await rosterBirthDate(tx, organizationId, candidate.personId), today);
    if (problem) throw new MasterGuideError(birthDateProblemCode(problem, "TOO_YOUNG_TO_APPROVE"), problem);
    const result = await tx.masterGuideCandidate.updateMany({
      where: { id: candidateId, organizationId, status: "IN_PROGRESS" },
      data: {
        status: "CLUB_APPROVED",
        clubApprovedAt: now,
        ...("accountId" in actor ? { clubApprovedByAccountId: actor.accountId } : { clubApprovedByUserId: actor.userId }),
      },
    });
    if (result.count === 0) throw new MasterGuideError("WRONG_STATUS", "Only a candidate still in progress can be approved by the club.");
    const who = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
      action: "MASTER_GUIDE_CLUB_APPROVED",
      entityType: "MasterGuideCandidate",
      entityId: candidateId,
      summary: "The club approved a Master Guide candidate.",
      metadata: { organizationId, personId: candidate.personId, fromStatus: "IN_PROGRESS", toStatus: "CLUB_APPROVED", ...who.metadata },
    }, tx);
  });
}

/**
 * Candidates the club approved and the Area Coordinator has not yet, in clubs of the coordinator's ministries (#843) with the
 * feature on, for the coordinator's page.
 */
export async function listAreaApprovalQueue(ministries: readonly ClubKindValue[], now = new Date()): Promise<AreaApprovalRow[]> {
  if (ministries.length === 0) return [];
  const today = calendarDateOf(now);
  const candidates = await getPrisma().masterGuideCandidate.findMany({
    where: {
      status: "CLUB_APPROVED",
      organization: { ...areaClubWhere(ministries), clubOptionalFeatures: { some: { featureKey: MASTER_GUIDE_FEATURE_KEY } } },
    },
    select: {
      id: true, organizationId: true, startedOn: true, mentorName: true, clubApprovedAt: true,
      person: { select: { firstName: true, lastName: true } },
      organization: { select: { name: true, clubKind: true } },
      ...checklistSelect,
    },
  });
  return candidates
    .filter((candidate) => areaCoordinatorMayApproveForClub(ministries, candidate.organization.clubKind))
    .map((candidate): AreaApprovalRow => {
      const startedOn = calendarDateOf(candidate.startedOn);
      const clubApprovedOn = candidate.clubApprovedAt ? calendarDateOf(candidate.clubApprovedAt) : null;
      return {
        id: candidate.id,
        organizationId: candidate.organizationId,
        clubName: candidate.organization.name,
        name: formatPersonName(candidate.person),
        startedOn,
        mentorName: candidate.mentorName,
        clubApprovedOn,
        window: masterGuideWindow(startedOn, today, clubApprovedOn),
        checklist: toChecklist(candidate),
      };
    })
    .sort((a, b) => a.clubName.localeCompare(b.clubName) || a.name.localeCompare(b.name));
}

/**
 * The Area Coordinator approves: CLUB_APPROVED to AREA_APPROVED. Only for a club of their ministries (#843, read fresh from
 * their grant) with the feature on, and only a candidate the club already approved; nothing else about the candidate can
 * change here. A club outside their ministries answers like a missing candidate.
 */
export async function approveForArea(candidateId: string, actor: MasterGuideAreaActor, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const candidate = await tx.masterGuideCandidate.findUnique({
      where: { id: candidateId },
      select: { id: true, organizationId: true, personId: true, status: true, organization: { select: { clubKind: true, guestEventId: true } } },
    });
    const ministries = candidate ? await coordinatorMinistriesForAccount(actor.accountId, now, tx) : [];
    if (!candidate || candidate.organization.guestEventId !== null || !areaCoordinatorMayApproveForClub(ministries, candidate.organization.clubKind)) throw new MasterGuideError("NOT_FOUND", "That candidate could not be found.");
    await assertClubAndFeature(tx, candidate.organizationId);
    const status = isMasterGuideStatus(candidate.status) ? candidate.status : null;
    if (!status || !canTransition(status, "AREA_APPROVED")) throw new MasterGuideError("WRONG_STATUS", "Only a candidate the club has approved can be approved here.");
    const result = await tx.masterGuideCandidate.updateMany({
      where: { id: candidateId, status: "CLUB_APPROVED" },
      data: { status: "AREA_APPROVED", areaApprovedAt: now, areaApprovedByAccountId: actor.accountId },
    });
    if (result.count === 0) throw new MasterGuideError("WRONG_STATUS", "Only a candidate the club has approved can be approved here.");
    await writeAuditLog({
      action: "MASTER_GUIDE_AREA_APPROVED",
      entityType: "MasterGuideCandidate",
      entityId: candidateId,
      summary: "An Area Coordinator approved a Master Guide candidate.",
      metadata: { organizationId: candidate.organizationId, personId: candidate.personId, fromStatus: "CLUB_APPROVED", toStatus: "AREA_APPROVED", actorAttendeeAccountId: actor.accountId },
    }, tx);
  });
}

export type ConferenceApprovalRow = {
  id: string;
  clubName: string;
  clubKind: string | null;
  name: string;
  startedOn: string;
  mentorName: string | null;
  clubApprovedOn: string | null;
  areaApprovedOn: string | null;
  window: MasterGuideWindow | null;
  checklist: CandidateChecklist;
};

/** Candidates the Area Coordinator approved and the conference has not yet, in clubs with the feature on, for the staff page. */
export async function listConferenceApprovalQueue(now = new Date()): Promise<ConferenceApprovalRow[]> {
  const today = calendarDateOf(now);
  const candidates = await getPrisma().masterGuideCandidate.findMany({
    where: {
      status: "AREA_APPROVED",
      organization: { ...conferenceClubWhere(), clubOptionalFeatures: { some: { featureKey: MASTER_GUIDE_FEATURE_KEY } } },
    },
    select: {
      id: true, startedOn: true, mentorName: true, clubApprovedAt: true, areaApprovedAt: true,
      person: { select: { firstName: true, lastName: true } },
      organization: { select: { name: true, clubKind: true } },
      ...checklistSelect,
    },
  });
  return candidates
    .map((candidate): ConferenceApprovalRow => {
      const startedOn = calendarDateOf(candidate.startedOn);
      const clubApprovedOn = candidate.clubApprovedAt ? calendarDateOf(candidate.clubApprovedAt) : null;
      return {
        id: candidate.id,
        clubName: candidate.organization.name,
        clubKind: candidate.organization.clubKind,
        name: formatPersonName(candidate.person),
        startedOn,
        mentorName: candidate.mentorName,
        clubApprovedOn,
        areaApprovedOn: candidate.areaApprovedAt ? calendarDateOf(candidate.areaApprovedAt) : null,
        window: masterGuideWindow(startedOn, today, clubApprovedOn),
        checklist: toChecklist(candidate),
      };
    })
    .sort((a, b) => a.clubName.localeCompare(b.clubName) || a.name.localeCompare(b.name));
}

/**
 * The conference approves: AREA_APPROVED to CONFERENCE_APPROVED, the last step. The route has already checked the actor is a
 * system administrator or an active Clubs Administrator. Only a candidate the Area Coordinator approved, in a conference club
 * (never a visiting guest club) with the feature on; there is no going back, like the steps before it. Nothing else about the
 * candidate changes. The audit entry holds ids and the status change only.
 */
export async function approveForConference(candidateId: string, actor: MasterGuideConferenceActor, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const candidate = await tx.masterGuideCandidate.findUnique({
      where: { id: candidateId },
      select: { id: true, organizationId: true, personId: true, status: true, organization: { select: { guestEventId: true } } },
    });
    if (!candidate || candidate.organization.guestEventId !== null) throw new MasterGuideError("NOT_FOUND", "That candidate could not be found.");
    await assertClubAndFeature(tx, candidate.organizationId);
    const status = isMasterGuideStatus(candidate.status) ? candidate.status : null;
    if (!status || !canTransition(status, "CONFERENCE_APPROVED")) throw new MasterGuideError("WRONG_STATUS", "Only a candidate the Area Coordinator has approved can be approved here.");
    const result = await tx.masterGuideCandidate.updateMany({
      where: { id: candidateId, status: "AREA_APPROVED" },
      data: { status: "CONFERENCE_APPROVED", conferenceApprovedAt: now, conferenceApprovedByUserId: actor.userId },
    });
    if (result.count === 0) throw new MasterGuideError("WRONG_STATUS", "Only a candidate the Area Coordinator has approved can be approved here.");
    await writeAuditLog({
      actorUserId: actor.userId,
      action: "MASTER_GUIDE_CONFERENCE_APPROVED",
      entityType: "MasterGuideCandidate",
      entityId: candidateId,
      summary: "The conference approved a Master Guide candidate.",
      metadata: { organizationId: candidate.organizationId, personId: candidate.personId, fromStatus: "AREA_APPROVED", toStatus: "CONFERENCE_APPROVED", actorRole: actor.role },
    }, tx);
  });
}

/** Every conference-approved candidate in a conference club that has the feature on. Name, club, ministry, dates, mentor and the checklist count only. */
export async function listInvestitureRows(): Promise<InvestitureRow[]> {
  const candidates = await getPrisma().masterGuideCandidate.findMany({
    where: {
      status: "CONFERENCE_APPROVED",
      conferenceApprovedAt: { not: null },
      organization: { type: "CLUB", guestEventId: null, clubOptionalFeatures: { some: { featureKey: MASTER_GUIDE_FEATURE_KEY } } },
    },
    select: {
      id: true, organizationId: true, startedOn: true, mentorName: true, conferenceApprovedAt: true,
      person: { select: { firstName: true, lastName: true } },
      organization: { select: { name: true, clubKind: true } },
      ...checklistSelect,
    },
  });
  return candidates.map((candidate): InvestitureRow => ({
    id: candidate.id,
    name: formatPersonName(candidate.person),
    organizationId: candidate.organizationId,
    clubName: candidate.organization.name,
    clubKind: candidate.organization.clubKind,
    clubYear: clubYearFor(candidate.conferenceApprovedAt!),
    approvedOn: calendarDateOf(candidate.conferenceApprovedAt!),
    startedOn: calendarDateOf(candidate.startedOn),
    mentorName: candidate.mentorName,
    checklist: checklistSummary(toChecklist(candidate)),
  }));
}

function checklistSummary(checklist: CandidateChecklist): string {
  const progress = checklistProgress(checklist.edition, checklist.records.map((record) => record.itemKey));
  return `${progress.done} of ${progress.total}`;
}

/** One candidate's checklist for the club's own page, or null when the feature is off or the candidate is not this club's. */
export async function loadCandidateChecklist(organizationId: string, candidateId: string) {
  if (!(await masterGuideAvailable(organizationId))) return null;
  const candidate = await getPrisma().masterGuideCandidate.findFirst({
    where: { id: candidateId, organizationId },
    select: { id: true, status: true, person: { select: { firstName: true, lastName: true } }, ...checklistSelect },
  });
  if (!candidate || !isMasterGuideStatus(candidate.status)) return null;
  return { id: candidate.id, name: formatPersonName(candidate.person), status: candidate.status, checklist: toChecklist(candidate) };
}

async function loadChecklistTarget(db: Db, organizationId: string, candidateId: string, itemKey: string) {
  await assertClubAndFeature(db, organizationId);
  await lockCandidate(db, organizationId, candidateId);
  const candidate = await db.masterGuideCandidate.findFirst({
    where: { id: candidateId, organizationId },
    select: { id: true, personId: true, status: true, requirementEdition: true },
  });
  if (!candidate) throw new MasterGuideError("NOT_FOUND", "That candidate could not be found.");
  if (!isMasterGuideStatus(candidate.status) || !isChecklistEditable(candidate.status)) {
    throw new MasterGuideError("WRONG_STATUS", "The conference has approved this candidate, so the checklist can no longer change.");
  }
  if (!findRequirementLine(candidate.requirementEdition, itemKey)) {
    throw new MasterGuideError("UNKNOWN_ITEM", "That item is not on this candidate's requirement card.");
  }
  return candidate;
}

/** Records or corrects the date and initials on one checklist line. The audit entry holds no initials. */
export async function recordRequirement(
  organizationId: string,
  candidateId: string,
  input: ChecklistRecord,
  actor: MasterGuideClubActor,
  now = new Date(),
) {
  if (!parseCalendarDate(input.completedOn) || input.completedOn > calendarDateOf(now)) {
    throw new MasterGuideError("INVALID_DATE", "Enter a real date, today or earlier.");
  }
  await getPrisma().$transaction(async (tx) => {
    const candidate = await loadChecklistTarget(tx, organizationId, candidateId, input.itemKey);
    const key = { candidateId, edition: candidate.requirementEdition, itemKey: input.itemKey };
    const values = {
      completedOn: new Date(`${input.completedOn}T00:00:00.000Z`),
      initials: input.initials,
      recordedByAccountId: "accountId" in actor ? actor.accountId : null,
      recordedByUserId: "accountId" in actor ? null : actor.userId,
    };
    const existing = await tx.masterGuideRequirementRecord.findUnique({ where: { candidateId_edition_itemKey: key }, select: { id: true, completedOn: true } });
    await tx.masterGuideRequirementRecord.upsert({
      where: { candidateId_edition_itemKey: key },
      create: { ...key, ...values },
      update: values,
    });
    const who = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
      action: existing ? "MASTER_GUIDE_REQUIREMENT_CHANGED" : "MASTER_GUIDE_REQUIREMENT_RECORDED",
      entityType: "MasterGuideCandidate",
      entityId: candidateId,
      summary: existing ? "Changed a Master Guide checklist item." : "Recorded a Master Guide checklist item.",
      metadata: {
        organizationId,
        personId: candidate.personId,
        edition: key.edition,
        itemKey: key.itemKey,
        completedOn: input.completedOn,
        ...(existing ? { fromCompletedOn: calendarDateOf(existing.completedOn) } : {}),
        ...who.metadata,
      },
    }, tx);
  });
}

/** Takes one checklist line back off, for a mistake. */
export async function clearRequirement(organizationId: string, candidateId: string, itemKey: string, actor: MasterGuideClubActor) {
  await getPrisma().$transaction(async (tx) => {
    const candidate = await loadChecklistTarget(tx, organizationId, candidateId, itemKey);
    const result = await tx.masterGuideRequirementRecord.deleteMany({ where: { candidateId, edition: candidate.requirementEdition, itemKey } });
    if (result.count === 0) return;
    const who = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
      action: "MASTER_GUIDE_REQUIREMENT_CLEARED",
      entityType: "MasterGuideCandidate",
      entityId: candidateId,
      summary: "Cleared a Master Guide checklist item.",
      metadata: { organizationId, personId: candidate.personId, edition: candidate.requirementEdition, itemKey, ...who.metadata },
    }, tx);
  });
}

/**
 * Records one investiture list export: who, which filters, how many rows. Never a row's contents. The filters are a club year
 * and two calendar dates, each validated before they get here, so nothing a person typed reaches the entry.
 */
export async function auditInvestitureExport(input: { actor: MasterGuideConferenceActor; filters: InvestitureFilters; rowCount: number }) {
  const filters = Object.fromEntries(Object.entries(input.filters).filter(([, value]) => Boolean(value)));
  await writeAuditLog({
    actorUserId: input.actor.userId,
    action: "MASTER_GUIDE_INVESTITURE_EXPORTED",
    entityType: "MasterGuideInvestitureList",
    summary: "Exported the Master Guide investiture list as a CSV file.",
    metadata: { actorRole: input.actor.role, rowCount: input.rowCount, filtered: hasInvestitureFilters(input.filters), filters },
  });
}
