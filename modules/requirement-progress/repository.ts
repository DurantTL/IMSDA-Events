import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { calendarDateIn } from "@/modules/calendar/domain";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { memberHonorEntryProblem } from "@/modules/honors/member-honor-domain";
import { recordMemberHonorEntries, type MemberHonorActor } from "@/modules/honors/member-honor-repository";
import { formatPersonName } from "@/lib/person-name";
import { lockPersonHonor } from "@/modules/honors/person-honor-lock";
import { groupRequirements } from "@/modules/requirements/domain";
import {
  REQUIREMENT_TRACKING_FEATURE_KEY,
  completionBeforeTicks,
  lastTickDate,
  normalizeEmail,
  percentComplete,
  requirementKeyFor,
  requirementTickProblem,
  signOffConflict,
  type RequirementProgressItem,
  type RequirementProgressView,
} from "@/modules/requirement-progress/domain";

/**
 * Requirement tracking for honors (#1689). The caller has already passed the club's honors edit gate
 * (`requireHonorsEditAccess`: director, deputy or registrar, or staff acting as the director); everything here checks the
 * rest on the server: the club's switch is on, the member is on this club's roster, the honor is still in progress, and
 * nobody signs off their own or their own child's requirement. Unticking deletes the row and writes an audit entry; audit
 * metadata holds ids only, never a name or a note.
 */

export type RequirementProgressErrorCode =
  | "FEATURE_OFF"
  | "MEMBER_NOT_FOUND"
  | "HONOR_NOT_FOUND"
  | "NO_REQUIREMENTS"
  | "REQUIREMENT_NOT_FOUND"
  | "INVALID"
  | "NOT_IN_PROGRESS"
  | "SIGN_OFF_REFUSED"
  | "ALREADY_TICKED"
  | "NOT_TICKED"
  | "NOT_FINISHED";

export class RequirementProgressError extends Error {
  constructor(public readonly code: RequirementProgressErrorCode, message: string) {
    super(message);
    this.name = "RequirementProgressError";
  }
}

const HONOR = "HONOR" as const;

function actorFields(actor: MemberHonorActor) {
  return {
    actorFields: "userId" in actor ? { actorUserId: actor.userId } : {},
    metadata: "accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId },
    signer: "accountId" in actor ? { signedOffByAccountId: actor.accountId } : { signedOffByUserId: actor.userId },
  };
}

type Db = Prisma.TransactionClient;

async function requireFeatureOn(organizationId: string) {
  if (!(await isClubFeatureEnabled(organizationId, REQUIREMENT_TRACKING_FEATURE_KEY))) {
    throw new RequirementProgressError("FEATURE_OFF", "Requirement tracking isn't turned on for this club.");
  }
}

/** The active roster member of this club, with what the sign-off rule needs. */
async function loadMember(db: Db, organizationId: string, memberId: string) {
  const member = await db.clubRosterMember.findFirst({
    where: { id: memberId, organizationId, status: { not: "REMOVED" }, personId: { not: null } },
    select: {
      id: true,
      personId: true,
      attendeeType: true,
      person: { select: { firstName: true, lastName: true, normalizedEmail: true } },
      contact: { select: { email: true } },
      guardians: { select: { email: true } },
      parents: { select: { email: true } },
    },
  });
  if (!member || !member.personId || !member.person) {
    throw new RequirementProgressError("MEMBER_NOT_FOUND", "That person isn't on this club's roster.");
  }
  return { ...member, personId: member.personId, person: member.person };
}

type LoadedMember = Awaited<ReturnType<typeof loadMember>>;

/** The honor's current requirement set; its top-level lines are what is ticked. */
async function loadRequirementSet(db: Db, honorId: string) {
  const honor = await db.honor.findUnique({ where: { id: honorId }, select: { id: true, name: true } });
  if (!honor) throw new RequirementProgressError("HONOR_NOT_FOUND", "That honor could not be found.");
  const set = await db.requirementSet.findFirst({
    where: { subject: HONOR, honorId, language: "en", retiredAt: null },
    select: { id: true, requirements: { select: { section: true, number: true, label: true, text: true }, orderBy: { position: "asc" } } },
  });
  if (!set) throw new RequirementProgressError("NO_REQUIREMENTS", "This honor has no requirements on file to track.");
  const sections = groupRequirements(set.requirements);
  return { honor, setId: set.id, sections };
}

async function currentStatus(db: Db, personId: string, honorId: string) {
  const entry = await db.memberHonorEntry.findFirst({
    where: { personId, honorId, void: null },
    orderBy: { seq: "desc" },
    select: { status: true },
  });
  return entry?.status ?? null;
}

/**
 * Who the signer is, for the own-and-child rule: their linked person, their email, and the member's household, declared
 * guardians and contacts. Merged-person resolution is not applied (a merged duplicate person isn't followed).
 */
async function assertMaySignOff(db: Db, actor: MemberHonorActor, member: LoadedMember, now: Date) {
  let signerEmail: string | null = null;
  let accountId: string | null = null;
  const signerPersonIds = new Set<string>();
  if ("accountId" in actor) {
    accountId = actor.accountId;
    const account = await db.attendeeAccount.findUnique({ where: { id: actor.accountId }, select: { email: true } });
    signerEmail = normalizeEmail(account?.email) || null;
  } else {
    const user = await db.user.findUnique({ where: { id: actor.userId }, select: { email: true, attendeeAccountId: true } });
    signerEmail = normalizeEmail(user?.email) || null;
    accountId = user?.attendeeAccountId ?? null;
    const userLinks = await db.userPersonLink.findMany({ where: { userId: actor.userId }, select: { personId: true } });
    for (const link of userLinks) signerPersonIds.add(link.personId);
  }
  if (accountId) {
    const links = await db.attendeeAccountPersonLink.findMany({ where: { accountId }, select: { personId: true } });
    for (const link of links) signerPersonIds.add(link.personId);
  }
  const households = await db.householdMember.findMany({
    where: { personId: member.personId, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
    select: { householdId: true },
  });
  const housemates = households.length === 0 ? [] : await db.householdMember.findMany({
    where: {
      householdId: { in: households.map((row) => row.householdId) },
      personId: { not: member.personId },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
    select: { personId: true },
  });
  const guardians = await db.guardianAuthority.findMany({
    where: { minorPersonId: member.personId, state: "ACTIVE", revokedAt: null, supersededAt: null, adultPersonId: { not: null } },
    select: { adultPersonId: true },
  });
  const message = signOffConflict({
    signerPersonIds: [...signerPersonIds],
    signerEmail,
    member: {
      personId: member.personId,
      attendeeType: member.attendeeType,
      ownEmails: [member.person.normalizedEmail, member.contact?.email].map(normalizeEmail).filter(Boolean),
      contactEmails: [...member.guardians, ...member.parents].map((row) => normalizeEmail(row.email)).filter(Boolean),
      householdPersonIds: housemates.map((row) => row.personId),
      guardianPersonIds: guardians.flatMap((row) => (row.adultPersonId ? [row.adultPersonId] : [])),
    },
  });
  if (message) throw new RequirementProgressError("SIGN_OFF_REFUSED", message);
}

async function buildView(db: Db, organizationId: string, member: LoadedMember, honorId: string, now: Date): Promise<RequirementProgressView> {
  const { honor, setId, sections } = await loadRequirementSet(db, honorId);
  const status = await currentStatus(db, member.personId, honorId);
  const rows = await db.requirementProgress.findMany({
    where: { organizationId, personId: member.personId, kind: HONOR, subjectId: honorId },
    select: {
      requirementKey: true,
      requirementSetId: true,
      completedOn: true,
      note: true,
      signedOffByAccount: { select: { displayName: true } },
      signedOffByUser: { select: { displayName: true } },
    },
  });
  const byKey = new Map(rows.map((row) => [row.requirementKey, row]));
  let total = 0;
  const dates: string[] = [];
  const viewSections = sections.map((section) => ({
    title: section.title,
    items: section.items.map((item): RequirementProgressItem => {
      const key = requirementKeyFor({ section: section.title, number: item.number });
      const found = byKey.get(key);
      // A tick made against a requirement set that has since been replaced is shown, not counted: the wording may differ.
      const row = found && found.requirementSetId === setId ? found : null;
      const earlier = found && !row ? found : null;
      total += 1;
      if (row) dates.push(row.completedOn);
      return {
        key,
        number: item.number,
        text: item.text,
        parts: item.parts,
        tick: row ? { completedOn: row.completedOn, note: row.note, signedOffBy: row.signedOffByAccount?.displayName ?? row.signedOffByUser?.displayName ?? "A leader" } : null,
        earlierTick: earlier ? { completedOn: earlier.completedOn, signedOffBy: earlier.signedOffByAccount?.displayName ?? earlier.signedOffByUser?.displayName ?? "A leader" } : null,
      };
    }),
  }));
  const done = dates.length;
  return {
    honor: { id: honor.id, name: honor.name },
    memberName: formatPersonName(member.person),
    status,
    sections: viewSections,
    total,
    done,
    percent: percentComplete(done, total),
    canComplete: status === "IN_PROGRESS" && total > 0 && done === total,
    suggestedCompletionDate: done === total && total > 0 ? lastTickDate(dates) : null,
    today: calendarDateIn(now),
  };
}

/** The member's requirements for one honor with what is ticked, % complete and whether "Mark honor complete" is offered. */
export async function loadRequirementProgress(organizationId: string, memberId: string, honorId: string, now = new Date()) {
  await requireFeatureOn(organizationId);
  const db = getPrisma();
  const member = await loadMember(db, organizationId, memberId);
  return buildView(db, organizationId, member, honorId, now);
}

/** Ticks one requirement with a date and an optional note, signed off by the signed-in leader. */
export async function tickRequirement(
  organizationId: string,
  memberId: string,
  honorId: string,
  input: { requirementKey: string; completedOn: string; note: string },
  actor: MemberHonorActor,
  now = new Date(),
) {
  await requireFeatureOn(organizationId);
  const problem = requirementTickProblem(input, calendarDateIn(now));
  if (problem) throw new RequirementProgressError("INVALID", problem);
  return getPrisma().$transaction(async (tx) => {
    const member = await loadMember(tx, organizationId, memberId);
    const { honor, setId, sections } = await loadRequirementSet(tx, honorId);
    const known = sections.some((section) => section.items.some((item) => requirementKeyFor({ section: section.title, number: item.number }) === input.requirementKey));
    if (!known) throw new RequirementProgressError("REQUIREMENT_NOT_FOUND", "That requirement could not be found.");
    if ((await currentStatus(tx, member.personId, honorId)) !== "IN_PROGRESS") {
      throw new RequirementProgressError("NOT_IN_PROGRESS", "Requirements can be ticked only while this honor is in progress.");
    }
    await assertMaySignOff(tx, actor, member, now);
    const who = actorFields(actor);
    const key = { organizationId, personId: member.personId, kind: HONOR, subjectId: honorId, requirementKey: input.requirementKey };
    const existing = await tx.requirementProgress.findUnique({
      where: { organizationId_personId_kind_subjectId_requirementKey: key },
      select: { id: true, requirementSetId: true },
    });
    // A tick from earlier wording of the requirements is replaced by this one; a current tick stays.
    if (existing && existing.requirementSetId === setId) throw new RequirementProgressError("ALREADY_TICKED", "That requirement is already ticked.");
    let created: { id: string };
    try {
      if (existing) {
        // Only replace the tick if it is still the earlier-wording one we read (two leaders re-ticking at once).
        const replaced = await tx.requirementProgress.updateMany({
          where: { id: existing.id, requirementSetId: existing.requirementSetId },
          data: { requirementSetId: setId, completedOn: input.completedOn, note: input.note.trim(), signedOffByAccountId: null, signedOffByUserId: null, ...who.signer },
        });
        if (replaced.count === 0) throw new RequirementProgressError("ALREADY_TICKED", "That requirement is already ticked.");
        created = { id: existing.id };
      } else created = await tx.requirementProgress.create({
        data: {
          organizationId,
          personId: member.personId,
          kind: HONOR,
          subjectId: honorId,
          requirementKey: input.requirementKey,
          requirementSetId: setId,
          completedOn: input.completedOn,
          note: input.note.trim(),
          ...who.signer,
        },
        select: { id: true },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new RequirementProgressError("ALREADY_TICKED", "That requirement is already ticked.");
      }
      throw error;
    }
    await writeAuditLog({
      ...who.actorFields,
      action: "REQUIREMENT_TICKED",
      entityType: "RequirementProgress",
      entityId: created.id,
      summary: `Signed off a requirement of ${honor.name} for a club roster member.`,
      metadata: { organizationId, memberId, honorId, requirementKey: input.requirementKey, ...who.metadata },
    }, tx);
  });
}

/** Unticks one requirement: the row is deleted and the audit entry keeps who did it and which requirement. */
export async function untickRequirement(
  organizationId: string,
  memberId: string,
  honorId: string,
  requirementKey: string,
  actor: MemberHonorActor,
  now = new Date(),
) {
  await requireFeatureOn(organizationId);
  return getPrisma().$transaction(async (tx) => {
    const member = await loadMember(tx, organizationId, memberId);
    const { honor } = await loadRequirementSet(tx, honorId);
    // The same lock "Mark honor complete" holds, so an untick and a completion never interleave.
    await lockPersonHonor(tx, member.personId, honorId);
    if ((await currentStatus(tx, member.personId, honorId)) !== "IN_PROGRESS") {
      throw new RequirementProgressError("NOT_IN_PROGRESS", "Requirements can be changed only while this honor is in progress.");
    }
    await assertMaySignOff(tx, actor, member, now);
    const row = await tx.requirementProgress.findUnique({
      where: { organizationId_personId_kind_subjectId_requirementKey: { organizationId, personId: member.personId, kind: HONOR, subjectId: honorId, requirementKey } },
      select: { id: true },
    });
    if (!row) throw new RequirementProgressError("NOT_TICKED", "That requirement isn't ticked.");
    await tx.requirementProgress.delete({ where: { id: row.id } });
    const who = actorFields(actor);
    await writeAuditLog({
      ...who.actorFields,
      action: "REQUIREMENT_UNTICKED",
      entityType: "RequirementProgress",
      entityId: row.id,
      summary: `Removed a requirement sign-off of ${honor.name} for a club roster member.`,
      metadata: { organizationId, memberId, honorId, requirementKey, ...who.metadata },
    }, tx);
  });
}

/**
 * "Mark honor complete": only when every requirement is ticked and the honor is in progress, by someone who may sign off
 * for this member. It writes the honor record through the existing `recordMemberHonorEntries` (status Completed, the
 * in-progress entry superseded, its own audit entry), dated the last tick unless the leader picks another day (never
 * earlier than the last tick). The status and the ticks are checked again inside the write's own transaction, under the
 * per-person-and-honor lock, so a double submit or a simultaneous untick writes nothing.
 */
export async function completeHonorFromRequirements(
  organizationId: string,
  memberId: string,
  honorId: string,
  input: { completionDate: string },
  actor: MemberHonorActor,
  now = new Date(),
) {
  await requireFeatureOn(organizationId);
  const db = getPrisma();
  const member = await loadMember(db, organizationId, memberId);
  await assertMaySignOff(db, actor, member, now);
  const view = await buildView(db, organizationId, member, honorId, now);
  if (view.status !== "IN_PROGRESS") {
    throw new RequirementProgressError("NOT_IN_PROGRESS", "Only an honor that is in progress can be marked complete.");
  }
  if (!view.canComplete) throw new RequirementProgressError("NOT_FINISHED", "Every requirement needs to be ticked first.");
  const completionDate = input.completionDate || view.suggestedCompletionDate || "";
  const problem = memberHonorEntryProblem({ status: "COMPLETED", completionDate }, view.today);
  if (problem) throw new RequirementProgressError("INVALID", problem);
  await recordMemberHonorEntries(organizationId, [memberId], { honorId, status: "COMPLETED", completionDate, note: "" }, actor, now, {
    beforeWrite: async (tx, personId) => {
      if ((await currentStatus(tx, personId, honorId)) !== "IN_PROGRESS") {
        throw new RequirementProgressError("NOT_IN_PROGRESS", "Only an honor that is in progress can be marked complete.");
      }
      const fresh = await buildView(tx, organizationId, member, honorId, now);
      if (!fresh.canComplete) throw new RequirementProgressError("NOT_FINISHED", "Every requirement needs to be ticked first.");
      const tooEarly = completionBeforeTicks(completionDate, fresh.sections.flatMap((section) => section.items.flatMap((item) => (item.tick ? [item.tick.completedOn] : []))));
      if (tooEarly) throw new RequirementProgressError("INVALID", `The completion date can't be before the last requirement was done (${tooEarly}).`);
    },
  });
}
