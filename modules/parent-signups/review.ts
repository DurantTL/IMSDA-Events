import "server-only";

import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { publishedClubForm, recordFromJson, requireClubEventForClub, type ClubRegistrationActor } from "@/modules/club-registrations/repository";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { ageOn, clubYearFor } from "@/modules/club-rosters/domain";
import { matchRosterNames } from "@/modules/club-rosters/repository";
import { getTeamSettings } from "@/modules/club-teams/settings-repository";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { loadOfferings } from "@/modules/honors/enrollment-repository";
import { applySubmission, classSessionKeys, findPlacement, loadPlacements, removeFromEvent } from "@/modules/parent-signups/apply";
import {
  classifySubmission,
  comparableAnswer,
  DECISION_CLAIM_MILLISECONDS,
  mergeClassChoices,
  parentFields,
  type SubmissionDifference,
  type SubmissionKind,
} from "@/modules/parent-signups/domain";
import { deliverParentEmails, queueParentDeclinedEmail, type ChildAttendance } from "@/modules/parent-signups/email";
import { ParentSignupError } from "@/modules/parent-signups/errors";

/** The queue a director works, and the conference override of a director's decision (#485). */

export type ReviewItem = {
  id: string;
  revision: number;
  status: "PENDING" | "APPROVED" | "DECLINED";
  organizationId: string;
  clubName: string;
  childName: string;
  birthDate: string | null;
  age: number | null;
  /** This sign-up put the child on the event, so declining an approval takes them off. */
  addedToEvent: boolean;
  /** Sent through a completion invitation. */
  invited: boolean;
  relationship: string;
  parentName: string;
  parentEmail: string;
  parentPhone: string;
  answers: Array<{ label: string; value: string }>;
  classes: string[];
  kind: SubmissionKind;
  differences: SubmissionDifference[];
  onRegistration: boolean;
  /** Roster people with the same name but another birth date, to link to instead of adding a second person. */
  sameName: Array<{ id: string; name: string }>;
  decided: boolean;
  declineReason: string;
  staffOverrideReason: string;
  submittedAt: string;
};

const display = (value: unknown) => (
  value === true ? "Yes"
    : Array.isArray(value) ? value.map(String).join(", ")
      : value && typeof value === "object" ? Object.values(value).filter(Boolean).join(", ")
        : comparableAnswer(value)
);

type Row = Awaited<ReturnType<ReturnType<typeof getPrisma>["clubParentSubmission"]["findMany"]>>[number];

async function buildItems(rows: Row[], eventId: string, options: { hideBirthDates?: boolean } = {}): Promise<ReviewItem[]> {
  if (rows.length === 0) return [];
  const [event, form, offerings, clubs] = await Promise.all([
    getPrisma().event.findUniqueOrThrow({ where: { id: eventId }, select: { startsAt: true, timezone: true } }),
    publishedClubForm(eventId),
    loadOfferings(getPrisma(), eventId),
    getPrisma().organization.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.organizationId))] } }, select: { id: true, name: true } }),
  ]);
  const settings = await getTeamSettings(eventId);
  const ageDate = settings?.ageAsOf ?? calendarDateInEventTimeZone(event.startsAt, event.timezone);
  const clubYear = clubYearFor(event.startsAt);
  const fields = form ? parentFields(form.definition) : [];
  const classNames = new Map(offerings.map((offering) => [offering.id, offering.sessionName ? `${offering.honorName} (${offering.sessionName})` : offering.honorName]));
  const clubNames = new Map(clubs.map((club) => [club.id, club.name]));
  const sessionKeyOf = await classSessionKeys(eventId);
  const organizationIds = [...new Set(rows.map((row) => row.organizationId))];
  // Read the rosters, registrations and drafts once, however many sign-ups there are.
  const roster = await getPrisma().clubRosterMember.findMany({
    where: { organizationId: { in: organizationIds }, clubYear, status: { not: "REMOVED" } },
    select: { id: true, organizationId: true, gender: true, sealedBirthDate: true, person: { select: { firstName: true, lastName: true } } },
  });
  const rosterById = new Map(roster.map((member) => [member.id, member]));
  const matched = rows.map((row) => {
    const supplied = openBirthDateOrNull(row.sealedBirthDate);
    const linked = row.rosterMemberId ? rosterById.get(row.rosterMemberId) : undefined;
    let memberId = linked?.organizationId === row.organizationId ? linked.id : null;
    let sameName: string[] = [];
    if (!memberId && !row.invitationId && supplied) {
      const matches = matchRosterNames(roster.filter((member) => member.organizationId === row.organizationId), row.childFirstName, row.childLastName, supplied);
      memberId = matches.find((match) => match.exact)?.id ?? null;
      sameName = memberId ? [] : matches.map((match) => match.id);
    }
    return { row, supplied, memberId, sameName };
  });
  const placementOf = await loadPlacements(eventId, organizationIds, matched.flatMap((entry) => (entry.memberId ? [entry.memberId] : [])));

  return matched.map(({ row, supplied, memberId, sameName }) => {
    const member = memberId ? rosterById.get(memberId) ?? null : null;
    const placement = member ? placementOf(row.organizationId, member.id) : null;
    const answers = recordFromJson(row.answers);
    // An invitation's sign-up holds no roster value: show the roster's own.
    const invited = row.invitationId !== null;
    const onFile = invited ? member : null;
    const child = {
      firstName: onFile ? onFile.person?.firstName ?? "" : row.childFirstName,
      lastName: onFile ? onFile.person?.lastName ?? "" : row.childLastName,
      birthDate: (onFile ? openBirthDateOrNull(onFile.sealedBirthDate) : null) ?? supplied,
      gender: (onFile ? onFile.gender : row.gender) ?? "",
    };
    const birthDate = child.birthDate;
    const diff = classifySubmission({
      member: member ? {
        firstName: member.person?.firstName ?? "",
        lastName: member.person?.lastName ?? "",
        birthDate: openBirthDateOrNull(member.sealedBirthDate),
        gender: member.gender,
      } : null,
      proposed: {
        ...child,
        birthDate: birthDate ?? "",
        answers,
        classOfferingIds: placement ? mergeClassChoices(row.classOfferingIds, placement.classOfferingIds, row.appliedClassOfferingIds, sessionKeyOf) : row.classOfferingIds,
      },
      registered: placement ? { answers: placement.responses, classOfferingIds: placement.classOfferingIds } : null,
      fields,
      classNames,
    });
    return {
      id: row.id,
      revision: row.revision,
      status: row.status,
      organizationId: row.organizationId,
      clubName: clubNames.get(row.organizationId) ?? "",
      childName: formatPersonName({ firstName: child.firstName, lastName: child.lastName }),
      birthDate: options.hideBirthDates ? null : birthDate,
      age: birthDate ? ageOn(birthDate, ageDate) : null,
      addedToEvent: row.addedToEvent,
      invited,
      relationship: row.relationship,
      parentName: row.parentName,
      parentEmail: row.parentEmail,
      parentPhone: row.parentPhone,
      answers: fields.filter((field) => comparableAnswer(answers[field.key])).map((field) => ({ label: field.label, value: display(answers[field.key]) })),
      classes: row.classOfferingIds.map((id) => classNames.get(id) ?? "A class"),
      kind: diff.kind,
      differences: options.hideBirthDates
        ? diff.differences.map((difference) => (difference.label === "Birth date" ? { label: difference.label, current: "On file", proposed: "Different" } : difference))
        : diff.differences,
      onRegistration: placement !== null,
      sameName: sameName.flatMap((id) => rosterById.get(id) ?? []).map((candidate) => ({ id: candidate.id, name: formatPersonName({ firstName: candidate.person?.firstName ?? "", lastName: candidate.person?.lastName ?? "" }) })),
      decided: row.decidedAt !== null,
      declineReason: row.declineReason,
      staffOverrideReason: row.staffOverrideReason,
      submittedAt: row.createdAt.toISOString(),
    } satisfies ReviewItem;
  });
}

const pendingFirst = (a: ReviewItem, b: ReviewItem) => Number(a.status !== "PENDING") - Number(b.status !== "PENDING") || b.submittedAt.localeCompare(a.submittedAt);

export type TeamChoice = { teamKey?: string; draftKey?: string; name: string };

/** The teams a new person can be put on, for each club, for an event where a club may register several. */
async function teamChoices(organizationIds: string[], eventId: string): Promise<Record<string, TeamChoice[]>> {
  const [registered, drafts] = await Promise.all([
    getPrisma().clubEventRegistration.findMany({ where: { eventId, organizationId: { in: organizationIds }, registration: { status: { not: "CANCELLED" } } }, select: { organizationId: true, teamKey: true, teamName: true } }),
    getPrisma().clubRegistrationDraft.findMany({ where: { eventId, organizationId: { in: organizationIds } }, select: { organizationId: true, draftKey: true, teamName: true } }),
  ]);
  return Object.fromEntries(organizationIds.map((organizationId) => [organizationId, [
    ...registered.filter((team) => team.organizationId === organizationId).map((team) => ({ teamKey: team.teamKey, name: team.teamName ?? "Team" })),
    ...drafts.filter((draft) => draft.organizationId === organizationId).map((draft) => ({ draftKey: draft.draftKey, name: `${draft.teamName || "Unnamed team"} (not submitted yet)` })),
  ]]));
}

/** The director's queue for one club and event. */
export async function getDirectorQueue(organizationId: string, eventId: string) {
  await requireClubEventForClub(organizationId, eventId);
  const rows = await getPrisma().clubParentSubmission.findMany({ where: { eventId, organizationId }, orderBy: { createdAt: "desc" }, take: 500 });
  const multipleTeams = (await getTeamSettings(eventId))?.allowMultipleTeams === true;
  return {
    items: (await buildItems(rows, eventId)).sort(pendingFirst),
    multipleTeams,
    teams: multipleTeams ? (await teamChoices([organizationId], eventId))[organizationId]! : [],
  };
}

/** Every club's sign-ups for one event, for conference staff. Ages, not birth dates. */
export async function listStaffSubmissions(eventId: string) {
  const rows = await getPrisma().clubParentSubmission.findMany({ where: { eventId }, orderBy: { createdAt: "desc" }, take: 500 });
  const multipleTeams = rows.length > 0 && (await getTeamSettings(eventId))?.allowMultipleTeams === true;
  const teamsByClub = multipleTeams ? await teamChoices([...new Set(rows.map((row) => row.organizationId))], eventId) : {};
  return { items: (await buildItems(rows, eventId, { hideBirthDates: true })).sort(pendingFirst), multipleTeams, teamsByClub };
}

export type Decision = {
  decision: "APPROVE" | "DECLINE";
  revision: number;
  reason: string;
  /** Staff override only: their page said the reason is emailed to the parent. */
  emailReason?: boolean;
  linkMemberId?: string;
  teamKey?: string;
  draftKey?: string;
  confirmClassIds?: string[];
  skipClassIds?: string[];
};

export type Decider =
  | { kind: "DIRECTOR"; actor: ClubRegistrationActor }
  | { kind: "CONFERENCE"; userId: string };

/**
 * Applies a decision. A director decides a waiting sign-up. Conference staff override a director's decision, always with
 * a reason: approving what was declined, or declining what was approved (which takes the person off the event again).
 * A change waiting for the director again is the director's to decide, never an override.
 */
export async function decideSubmission(
  scope: { eventId: string; organizationId?: string },
  submissionId: string,
  decision: Decision,
  decider: Decider,
  now = new Date(),
) {
  const prisma = getPrisma();
  const submission = await prisma.clubParentSubmission.findFirst({ where: { id: submissionId, eventId: scope.eventId, ...(scope.organizationId ? { organizationId: scope.organizationId } : {}) } });
  if (!submission) throw new ParentSignupError("NOT_FOUND", "That sign-up could not be found.");
  if (submission.revision !== decision.revision) throw new ParentSignupError("STALE", "This sign-up changed since you opened it. Reload the page.");
  const override = decider.kind === "CONFERENCE";
  if (override) {
    if (!decision.reason.trim()) throw new ParentSignupError("VALIDATION_FAILED", "Give a reason for the override.");
    if (!submission.decidedAt) throw new ParentSignupError("NOT_POSSIBLE", "The club's director hasn't decided this sign-up yet, so there is nothing to override.");
    if (submission.status === "PENDING") throw new ParentSignupError("NOT_POSSIBLE", "A change on this sign-up is waiting for the director, so there is nothing to override yet.");
    if (submission.status !== (decision.decision === "APPROVE" ? "DECLINED" : "APPROVED")) throw new ParentSignupError("NOT_POSSIBLE", "That is already the decision on this sign-up.");
  } else if (submission.status !== "PENDING") {
    throw new ParentSignupError("NOT_POSSIBLE", "This sign-up has already been decided.");
  }

  const claimed = await prisma.clubParentSubmission.updateMany({
    where: { id: submission.id, revision: decision.revision, OR: [{ decidingAt: null }, { decidingAt: { lt: new Date(now.getTime() - DECISION_CLAIM_MILLISECONDS) } }] },
    data: { decidingAt: now },
  });
  if (claimed.count === 0) throw new ParentSignupError("BUSY", "Someone else is deciding this sign-up right now. Try again in a moment.");

  const actor: ClubRegistrationActor = decider.kind === "DIRECTOR" ? decider.actor : { userId: decider.userId, actAsId: "" };
  const actorColumns = "accountId" in actor
    ? { decidedByAccountId: actor.accountId, decidedByUserId: null }
    : { decidedByAccountId: null, decidedByUserId: actor.userId };
  const messageIds: Array<string | null> = [];
  try {
    let applied: Awaited<ReturnType<typeof applySubmission>> | null = null;
    if (decision.decision === "APPROVE") {
      applied = await applySubmission(submission, actor, {
        conferenceOverride: override,
        ...(decision.linkMemberId ? { linkMemberId: decision.linkMemberId } : {}),
        ...(decision.teamKey ? { teamKey: decision.teamKey } : {}),
        ...(decision.draftKey ? { draftKey: decision.draftKey } : {}),
        ...(decision.confirmClassIds ? { confirmClassIds: decision.confirmClassIds } : {}),
        ...(decision.skipClassIds ? { skipClassIds: decision.skipClassIds } : {}),
      }, now);
    } else if (override && submission.addedToEvent && submission.rosterMemberId) {
      await removeFromEvent(submission.organizationId, submission.eventId, submission.rosterMemberId, actor, true, now);
    }

    // What the parent is told about their child, read after any removal above.
    const attendance: ChildAttendance = decision.decision !== "DECLINE" ? "GOING"
      : override && submission.addedToEvent ? "REMOVED"
        : submission.rosterMemberId && await findPlacement(submission.organizationId, submission.eventId, submission.rosterMemberId) ? "GOING" : "NOT_ADDED";

    const [club, event] = await Promise.all([
      prisma.organization.findUniqueOrThrow({ where: { id: submission.organizationId }, select: { name: true } }),
      prisma.event.findUniqueOrThrow({ where: { id: submission.eventId }, select: { name: true } }),
    ]);
    await prisma.$transaction(async (tx) => {
      // What was written stays recorded even if the parent changed the sign-up while this ran.
      if (applied) {
        await tx.clubParentSubmission.update({
          where: { id: submission.id },
          data: { rosterMemberId: applied.memberId, appliedClassOfferingIds: applied.appliedClassOfferingIds, firstApprovedAt: submission.firstApprovedAt ?? now, addedToEvent: submission.addedToEvent || applied.added },
        });
      }
      const settled = await tx.clubParentSubmission.updateMany({
        where: { id: submission.id, revision: decision.revision },
        data: {
          status: decision.decision === "APPROVE" ? "APPROVED" : "DECLINED",
          // A page opened before the decision is now out of date, so its save asks for a reload.
          revision: { increment: 1 },
          // Guarded by the revision: a parent's edit made while this ran keeps the parent's own choices.
          ...(applied ? {
            classOfferingIds: applied.classOfferingIds,
            leftOutClassOfferingIds: [...new Set([...submission.leftOutClassOfferingIds, ...applied.leftOutClassOfferingIds])]
              .filter((id) => !applied.classOfferingIds.includes(id)),
          } : { leftOutClassOfferingIds: [] }),
          decidedAt: now,
          declineReason: decision.decision === "DECLINE" ? decision.reason : "",
          staffOverrideReason: override ? decision.reason : "",
          ...(override && decision.decision === "DECLINE" && submission.addedToEvent ? { appliedClassOfferingIds: [], addedToEvent: false } : {}),
          ...actorColumns,
        },
      });
      if (decision.decision === "DECLINE" && settled.count === 1) {
        messageIds.push(await queueParentDeclinedEmail(tx, {
          submissionId: submission.id,
          eventId: submission.eventId,
          revision: decision.revision,
          email: submission.parentEmail,
          name: submission.parentName,
          clubName: club.name,
          eventName: event.name,
          // A conference override's reason goes only from a page that said so.
          reason: override && !decision.emailReason ? "" : decision.reason,
          wasApproved: submission.firstApprovedAt !== null,
          attendance,
        }));
      }
      await writeAuditLog({
        eventId: submission.eventId,
        ...("userId" in actor ? { actorUserId: actor.userId } : {}),
        action: override ? "PARENT_SIGNUP_OVERRIDDEN" : decision.decision === "APPROVE" ? "PARENT_SIGNUP_APPROVED" : "PARENT_SIGNUP_DECLINED",
        entityType: "ClubParentSubmission",
        entityId: submission.id,
        summary: override
          ? "Conference staff overrode a director's decision on a parent sign-up."
          : decision.decision === "APPROVE" ? "A director approved a parent sign-up." : "A director declined a parent sign-up.",
        metadata: {
          organizationId: submission.organizationId,
          decision: decision.decision,
          ...(applied ? { rosterMemberId: applied.memberId } : {}),
          ...(override ? { reason: decision.reason } : {}),
          ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : {}),
        },
      }, tx);
    });
  } finally {
    await prisma.clubParentSubmission.updateMany({ where: { id: submission.id }, data: { decidingAt: null } });
  }
  await deliverParentEmails(messageIds);
  return { ok: true };
}
