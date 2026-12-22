import "server-only";

import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { openData } from "@/lib/secret-box";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { sanitizeClubFormAnswers, validateClubFormAnswers } from "@/modules/club-forms/domain";
import { clubLocationSelect, clubPhase, ClubRegistrationError, publishedClubForm, recordFromJson, requireClubEventForClub } from "@/modules/club-registrations/repository";
import { openBirthDate, sealBirthDate } from "@/modules/club-rosters/birth-dates";
import { birthDateProblem, calendarDateOf } from "@/modules/club-rosters/domain";
import { getTeamSettings } from "@/modules/club-teams/settings-repository";
import { hasEventEnded } from "@/modules/events/lifecycle";
import { getRegistrationHonorsCatalog } from "@/modules/honors/enrollment-repository";
import { applyContactAnswers } from "@/modules/parent-signups/apply";
import {
  comparableAnswer,
  isContactField,
  normalizeRegistrationKey,
  parentEditSchema,
  parentFields,
  parentFormDefinition,
  parentSubmissionSchema,
  sameChoices,
} from "@/modules/parent-signups/domain";
import { deliverParentEmails, queueParentReceivedEmail } from "@/modules/parent-signups/email";
import { ParentSignupError } from "@/modules/parent-signups/errors";

/**
 * The parent's side (#485): no account. The first page needs the link's token and, to send, the registration key; the
 * status page needs the private link from the email. Nothing here reads or shows the club's roster.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const MAX_WAITING = 500;
const unavailable = () => new ParentSignupError("UNAVAILABLE", "This sign-up link is invalid or no longer active.");

export type ParentClassOption = { id: string; label: string; sessionKey: string; full: boolean };

/** The event's side of a sign-up: its name, the questions a parent may answer and the classes on offer. */
async function eventContext(organizationId: string, eventId: string, now: Date) {
  let event;
  try {
    event = await requireClubEventForClub(organizationId, eventId);
  } catch (error) {
    if (error instanceof ClubRegistrationError) throw unavailable();
    throw error;
  }
  const organization = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { name: true, isActive: true, type: true } });
  if (!organization?.isActive || organization.type !== "CLUB") throw unavailable();
  const [form, locations, settings] = await Promise.all([
    publishedClubForm(eventId),
    getPrisma().eventLocation.findMany({ where: { eventId, isActive: true }, select: clubLocationSelect }),
    getTeamSettings(eventId),
  ]);
  if (!form) throw unavailable();
  let classes: ParentClassOption[] = [];
  if (!settings?.allowMultipleTeams) {
    const catalog = await getRegistrationHonorsCatalog(null, eventId);
    classes = catalog.offerings.map((offering) => ({
      id: offering.id,
      label: [offering.honorName, offering.sessionName, offering.siteName].filter(Boolean).join(" · "),
      sessionKey: offering.span === "ALL_SESSIONS" ? "ALL" : offering.sessionId ?? offering.id,
      full: offering.seatsTaken >= offering.capacity,
    }));
  }
  return {
    event,
    clubName: organization.name,
    definition: form.definition,
    classes,
    ended: hasEventEnded(event, now),
    closed: hasEventEnded(event, now) || clubPhase(event, locations, null, now) === "CLOSED",
  };
}

async function findIntake(token: string) {
  if (!TOKEN_PATTERN.test(token)) throw unavailable();
  const intake = await getPrisma().clubParentIntake.findUnique({ where: { tokenHash: hashOpaqueToken(token) } });
  if (!intake?.enabled || !intake.sealedKey) throw unavailable();
  return intake;
}

export async function resolveParentSignup(token: string, now = new Date()) {
  const intake = await findIntake(token);
  const context = await eventContext(intake.organizationId, intake.eventId, now);
  return {
    clubName: context.clubName,
    eventName: context.event.name,
    closed: context.closed,
    definition: parentFormDefinition(context.definition),
    classes: context.classes,
  };
}

export type PublicParentSignup = Awaited<ReturnType<typeof resolveParentSignup>>;

function keyMatches(typed: string, expected: string) {
  const given = Buffer.from(normalizeRegistrationKey(typed));
  const wanted = Buffer.from(expected);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

function checkedAnswers(context: Awaited<ReturnType<typeof eventContext>>, raw: Record<string, unknown>) {
  const definition = parentFormDefinition(context.definition);
  const answers = sanitizeClubFormAnswers(definition, raw);
  const issues = validateClubFormAnswers(definition, answers);
  if (issues.length > 0) throw new ParentSignupError("VALIDATION_FAILED", issues[0]!.message, issues);
  return answers;
}

function checkedClasses(context: Awaited<ReturnType<typeof eventContext>>, ids: string[], keep: readonly string[] = []) {
  const chosen = [...new Set(ids)];
  const options = chosen.map((id) => context.classes.find((option) => option.id === id));
  if (options.some((option) => !option)) throw new ParentSignupError("VALIDATION_FAILED", "A class you chose is no longer offered. Reload the page.");
  if (options.some((option) => option!.full && !keep.includes(option!.id))) throw new ParentSignupError("VALIDATION_FAILED", "A class you chose is full. Choose another.");
  const sessions = options.map((option) => option!.sessionKey);
  if (new Set(sessions).size !== sessions.length || (sessions.includes("ALL") && sessions.length > 1)) {
    throw new ParentSignupError("VALIDATION_FAILED", "Choose only one class in each session.");
  }
  return chosen;
}

function checkedBirthDate(birthDate: string, now: Date) {
  const problem = birthDateProblem(birthDate, calendarDateOf(now));
  if (problem) throw new ParentSignupError("VALIDATION_FAILED", problem);
  return birthDate;
}

/**
 * Records one sign-up. The answer is the same whether or not this child was already sent in, so nothing can be learned
 * by trying. It takes no seat and bills nothing.
 */
export async function submitParentSignup(token: string, raw: unknown, now = new Date()) {
  const input = parentSubmissionSchema.parse(raw);
  const intake = await findIntake(token);
  if (!keyMatches(input.registrationKey, openData(intake.sealedKey!, "parent-signup:key"))) {
    throw new ParentSignupError("KEY_REFUSED", "That registration key didn't work. Check it with your club's director.");
  }
  const context = await eventContext(intake.organizationId, intake.eventId, now);
  if (context.closed) throw new ParentSignupError("NOT_POSSIBLE", "Registration for this event has closed.");
  const birthDate = checkedBirthDate(input.birthDate, now);
  const answers = checkedAnswers(context, input.answers);
  const classOfferingIds = checkedClasses(context, input.classOfferingIds);

  const existing = await getPrisma().clubParentSubmission.findMany({
    where: { intakeId: intake.id, parentEmail: input.parentEmail, childFirstName: { equals: input.childFirstName, mode: "insensitive" }, childLastName: { equals: input.childLastName, mode: "insensitive" }, status: { not: "DECLINED" } },
    select: { sealedBirthDate: true },
  });
  if (existing.some((row) => openBirthDate(row.sealedBirthDate) === birthDate)) return { ok: true };
  if (await getPrisma().clubParentSubmission.count({ where: { intakeId: intake.id, status: "PENDING" } }) >= MAX_WAITING) {
    throw new ParentSignupError("NOT_POSSIBLE", "This club can't take more sign-ups right now. Contact your club's director.");
  }

  const id = randomUUID();
  const messageId = await getPrisma().$transaction(async (tx) => {
    await tx.clubParentSubmission.create({
      data: {
        id,
        intakeId: intake.id,
        eventId: intake.eventId,
        organizationId: intake.organizationId,
        childFirstName: input.childFirstName,
        childLastName: input.childLastName,
        sealedBirthDate: sealBirthDate(birthDate),
        gender: input.gender,
        parentName: input.parentName,
        parentEmail: input.parentEmail,
        parentPhone: input.parentPhone,
        answers: answers as Prisma.InputJsonValue,
        classOfferingIds,
      },
    });
    const queued = await queueParentReceivedEmail(tx, { submissionId: id, email: input.parentEmail, name: input.parentName, clubName: context.clubName, eventName: context.event.name });
    if (queued) await tx.clubParentSubmission.update({ where: { id }, data: { statusMessageId: queued } });
    // Ids only: no name, birth date or answer.
    await writeAuditLog({
      eventId: intake.eventId,
      action: "PARENT_SIGNUP_SUBMITTED",
      entityType: "ClubParentSubmission",
      entityId: id,
      summary: "A parent sent a sign-up to a club's queue.",
      metadata: { organizationId: intake.organizationId },
    }, tx);
    return queued;
  });
  await deliverParentEmails([messageId]);
  return { ok: true };
}

async function findSubmission(statusToken: string) {
  if (!TOKEN_PATTERN.test(statusToken)) throw unavailable();
  const submission = await getPrisma().clubParentSubmission.findUnique({ where: { statusTokenHash: hashOpaqueToken(statusToken) } });
  if (!submission) throw unavailable();
  return submission;
}

export async function resolveParentStatus(statusToken: string, now = new Date()) {
  const submission = await findSubmission(statusToken);
  const context = await eventContext(submission.organizationId, submission.eventId, now);
  return {
    clubName: context.clubName,
    eventName: context.event.name,
    editable: !context.ended,
    status: submission.status,
    approvedBefore: submission.firstApprovedAt !== null,
    declineReason: submission.staffOverrideReason ? "" : submission.declineReason,
    definition: parentFormDefinition(context.definition),
    classes: context.classes,
    values: {
      revision: submission.revision,
      childFirstName: submission.childFirstName,
      childLastName: submission.childLastName,
      birthDate: openBirthDate(submission.sealedBirthDate),
      gender: submission.gender,
      parentName: submission.parentName,
      parentEmail: submission.parentEmail,
      parentPhone: submission.parentPhone,
      answers: recordFromJson(submission.answers),
      classOfferingIds: submission.classOfferingIds,
    },
  };
}

export type ParentStatusView = Awaited<ReturnType<typeof resolveParentStatus>>;

/**
 * A parent's change. Name, birth date, gender, class choice and any answer that isn't a free contact answer go back to
 * the director; what is registered stays as it is until then. Parent contact details and phone, email and address
 * answers apply at once.
 */
export async function editParentSignup(statusToken: string, raw: unknown, now = new Date()) {
  const input = parentEditSchema.parse(raw);
  const submission = await findSubmission(statusToken);
  const context = await eventContext(submission.organizationId, submission.eventId, now);
  if (context.ended) throw new ParentSignupError("NOT_POSSIBLE", "This event has ended, so the sign-up can no longer be changed.");
  if (input.revision !== submission.revision) throw new ParentSignupError("STALE", "This sign-up changed since you opened it. Reload the page.");
  const birthDate = checkedBirthDate(input.birthDate, now);
  const answers = checkedAnswers(context, input.answers);
  const classOfferingIds = checkedClasses(context, input.classOfferingIds, submission.classOfferingIds);

  const stored = recordFromJson(submission.answers);
  const fields = parentFields(context.definition);
  const contactChanges: Record<string, unknown> = {};
  let major = input.childFirstName !== submission.childFirstName
    || input.childLastName !== submission.childLastName
    || birthDate !== openBirthDate(submission.sealedBirthDate)
    || input.gender !== submission.gender
    || !sameChoices(classOfferingIds, submission.classOfferingIds);
  for (const field of fields) {
    if (comparableAnswer(stored[field.key]) === comparableAnswer(answers[field.key])) continue;
    if (isContactField(field)) contactChanges[field.key] = answers[field.key] ?? "";
    else major = true;
  }

  const contact = { parentName: input.parentName, parentEmail: input.parentEmail, parentPhone: input.parentPhone };
  const updated = await getPrisma().$transaction(async (tx) => {
    const result = await tx.clubParentSubmission.updateMany({
      where: { id: submission.id, revision: submission.revision },
      data: {
        ...contact,
        answers: answers as Prisma.InputJsonValue,
        ...(major ? {
          childFirstName: input.childFirstName,
          childLastName: input.childLastName,
          sealedBirthDate: sealBirthDate(birthDate),
          gender: input.gender,
          classOfferingIds,
          status: "PENDING" as const,
          declineReason: "",
          revision: { increment: 1 },
        } : {}),
      },
    });
    if (result.count === 1) {
      await writeAuditLog({
        eventId: submission.eventId,
        action: major ? "PARENT_SIGNUP_CHANGED" : "PARENT_SIGNUP_CONTACT_CHANGED",
        entityType: "ClubParentSubmission",
        entityId: submission.id,
        summary: major ? "A parent changed a sign-up; it needs the director's approval." : "A parent changed contact details on a sign-up.",
        metadata: { organizationId: submission.organizationId },
      }, tx);
    }
    return result.count;
  });
  if (updated === 0) throw new ParentSignupError("STALE", "This sign-up changed since you opened it. Reload the page.");
  if (submission.firstApprovedAt && submission.rosterMemberId) {
    await applyContactAnswers(submission.organizationId, submission.eventId, submission.rosterMemberId, contactChanges);
  }
  return { ok: true, needsApproval: major };
}
