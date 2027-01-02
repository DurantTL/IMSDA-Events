import "server-only";

import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { openData } from "@/lib/secret-box";
import { formatCents } from "@/modules/payments/format-cents";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { sanitizeClubFormAnswers, validateClubFormAnswers } from "@/modules/club-forms/domain";
import { clubLocationSelect, clubPhase, ClubRegistrationError, findClubEventForView, publishedClubForm, recordFromJson, requireClubEventForClub } from "@/modules/club-registrations/repository";
import { clubMayUseEvent } from "@/modules/club-registrations/event-gate";
import { openBirthDate, sealBirthDate } from "@/modules/club-rosters/birth-dates";
import { birthDateProblem, calendarDateOf, anyClubClassLevelLabels, clubYearFor } from "@/modules/club-rosters/domain";
import { getTeamSettings } from "@/modules/club-teams/settings-repository";
import { EVENT_ARCHIVED_SELF_SERVICE_MESSAGE, isArchivedReadOnly } from "@/modules/events/archived-read-only";
import { calendarDateInEventTimeZone, hasEventEnded } from "@/modules/events/lifecycle";
import { hasAttendeeTypePrices, resolveFieldPrices, type RegistrationFormField } from "@/modules/forms/definition";
import { getRegistrationHonorsCatalog } from "@/modules/honors/enrollment-repository";
import { applyContactAnswers, findPlacement } from "@/modules/parent-signups/apply";
import {
  classRuleText,
  classSessionKey,
  comparableAnswer,
  invitationEditSchema,
  invitationSubmissionSchema,
  isContactField,
  normalizeRegistrationKey,
  parentEditSchema,
  parentFields,
  parentFormDefinition,
  parentSubmissionSchema,
  sameChoices,
} from "@/modules/parent-signups/domain";
import { extraCostNote } from "@/modules/honors/class-picker-view";
import { deliverParentEmails, queueParentReceivedEmail, type ChildAttendance } from "@/modules/parent-signups/email";
import { ParentSignupError } from "@/modules/parent-signups/errors";

/**
 * The parent's side (#485): no account. The first page needs the link's token and, to send, the registration key; the
 * status page needs the private link from the email. Nothing here reads or shows the club's roster.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const MAX_WAITING = 500;
const unavailable = () => new ParentSignupError("UNAVAILABLE", "This sign-up link is invalid or no longer active.");

export type ParentClassOption = { id: string; label: string; sessionKey: string; full: boolean; rule: string };

/** The event's side of a sign-up: its name, the questions a parent may answer and the classes on offer. */
async function eventContext(organizationId: string, eventId: string, now: Date, options: { forView?: boolean } = {}) {
  let event;
  try {
    event = await requireClubEventForClub(organizationId, eventId);
  } catch (error) {
    if (!(error instanceof ClubRegistrationError)) throw error;
    // A parent's own private link stays readable after the event is archived (#159).
    event = options.forView && (await clubMayUseEvent(organizationId, eventId)) ? await findClubEventForView(eventId) : null;
    if (!event || !isArchivedReadOnly(event)) throw unavailable();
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
      label: [offering.honorName, offering.sessionName, offering.siteName, extraCostNote(offering)].filter(Boolean).join(" · "),
      sessionKey: classSessionKey(offering),
      full: offering.seatsTaken >= offering.capacity,
      rule: classRuleText({
        minimumAge: offering.minimumAge,
        levelLabel: offering.minimumClassLevel ? anyClubClassLevelLabels[offering.minimumClassLevel] : null,
        prerequisites: offering.prerequisiteHonors.map((honor) => honor.name),
      }),
    }));
  }
  return {
    event,
    clubName: organization.name,
    definition: form.definition,
    formVersionId: form.versionId,
    classes,
    archived: isArchivedReadOnly(event),
    ended: hasEventEnded(event, now),
    closed: hasEventEnded(event, now) || clubPhase(event, locations, null, now) === "CLOSED",
  };
}

/** Only the filtered questions go to the browser, never the whole form, with each priced question showing its price. */
function parentSections(context: Awaited<ReturnType<typeof eventContext>>, now: Date) {
  const pricingDate = calendarDateInEventTimeZone(now, context.event.timezone);
  return {
    sections: parentFormDefinition(context.definition).sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) => pricedField(field, pricingDate)),
    })),
  };
}

function pricedField(field: RegistrationFormField, pricingDate: string): RegistrationFormField {
  const prices = resolveFieldPrices(field, pricingDate);
  const note = hasAttendeeTypePrices(field)
    ? "This has a price, which depends on the type of attendee."
    : prices.priceCents ? `Price: ${formatCents(prices.priceCents)}.` : "";
  const choices = Object.entries(prices.choicePricesCents ?? {}).filter(([, cents]) => cents > 0);
  return {
    ...field,
    ...(note ? { helpText: [field.helpText, note].filter(Boolean).join(" ") } : {}),
    ...(choices.length > 0
      ? { optionLabels: { ...field.optionLabels, ...Object.fromEntries(choices.map(([option, cents]) => [option, `${field.optionLabels?.[option] ?? option} (${formatCents(cents)})`])) } }
      : {}),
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
    definition: parentSections(context, now),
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

const RESEND_WAIT_MS = 10 * 60_000;

/** Sends the private status link again, only to the email already on the sign-up, and not more than every ten minutes. */
async function resendStatusLink(row: { id: string; parentEmail: string; parentName: string; statusMessageId: string | null }, names: { clubName: string; eventName: string; eventId?: string }) {
  const last = row.statusMessageId
    ? await getPrisma().messageOutbox.findUnique({ where: { id: row.statusMessageId }, select: { createdAt: true } })
    : null;
  if (last && Date.now() - last.createdAt.getTime() < RESEND_WAIT_MS) return;
  const messageId = await getPrisma().$transaction(async (tx) => {
    const queued = await queueParentReceivedEmail(tx, { submissionId: row.id, email: row.parentEmail, name: row.parentName, resend: true, ...names });
    if (queued) await tx.clubParentSubmission.update({ where: { id: row.id }, data: { statusMessageId: queued } });
    return queued;
  });
  await deliverParentEmails([messageId]);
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
    // A sign-up the conference declined still counts, so sending it again can't put it back in the director's queue.
    where: { intakeId: intake.id, invitationId: null, parentEmail: input.parentEmail, childFirstName: { equals: input.childFirstName, mode: "insensitive" }, childLastName: { equals: input.childLastName, mode: "insensitive" }, OR: [{ status: { not: "DECLINED" } }, { staffOverrideReason: { not: "" } }] },
    orderBy: { createdAt: "desc" },
    select: { id: true, sealedBirthDate: true, parentEmail: true, parentName: true, statusMessageId: true },
  });
  const same = existing.find((row) => row.sealedBirthDate && openBirthDate(row.sealedBirthDate) === birthDate);
  if (same) {
    await resendStatusLink(same, { clubName: context.clubName, eventName: context.event.name, eventId: intake.eventId });
    return { ok: true };
  }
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
        formVersionId: context.formVersionId,
        answersSuppliedAt: now,
      },
    });
    const queued = await queueParentReceivedEmail(tx, { submissionId: id, eventId: intake.eventId, email: input.parentEmail, name: input.parentName, clubName: context.clubName, eventName: context.event.name });
    if (queued) await tx.clubParentSubmission.update({ where: { id }, data: { statusMessageId: queued } });
    // Ids only: no name, birth date or answer.
    await writeAuditLog({
      eventId: intake.eventId,
      action: "PARENT_SIGNUP_SUBMITTED",
      entityType: "ClubParentSubmission",
      entityId: id,
      summary: "A parent sent a sign-up to a club's queue.",
      metadata: { organizationId: intake.organizationId, channel: "PARENT_LINK", formVersionId: context.formVersionId },
    }, tx);
    return queued;
  });
  await deliverParentEmails([messageId]);
  return { ok: true };
}

/**
 * A completion invitation that can still be used. Unknown, old, used, revoked, replaced and expired links, a sign-up
 * that was turned off and a child who left the roster all answer the same way.
 */
async function findInvitation(token: string, now: Date) {
  if (!TOKEN_PATTERN.test(token)) throw unavailable();
  const invitation = await getPrisma().clubParentInvitation.findUnique({
    where: { tokenHash: hashOpaqueToken(token) },
    include: {
      intake: { select: { enabled: true } },
      rosterMember: { select: { status: true, clubYear: true, sealedBirthDate: true, person: { select: { firstName: true } } } },
    },
  });
  if (!invitation || (invitation.status !== "INVITED" && invitation.status !== "OPENED")) throw unavailable();
  if (invitation.expiresAt <= now) {
    await getPrisma().clubParentInvitation.updateMany({ where: { id: invitation.id, status: invitation.status }, data: { status: "EXPIRED", closedAt: now } });
    throw unavailable();
  }
  const { rosterMember } = invitation;
  if (!invitation.intake.enabled || rosterMember.status !== "ACTIVE" || !rosterMember.person) throw unavailable();
  const context = await eventContext(invitation.organizationId, invitation.eventId, now);
  if (context.closed || rosterMember.clubYear !== clubYearFor(context.event.startsAt)) throw unavailable();
  return {
    invitation,
    context,
    childFirstName: rosterMember.person.firstName,
    needsBirthDate: rosterMember.sealedBirthDate === null,
  };
}

/** What the invited parent sees: the child's first name, the questions and the classes. Nothing else from the club. */
export async function resolveParentInvitation(token: string, now = new Date()) {
  const { invitation, context, childFirstName, needsBirthDate } = await findInvitation(token, now);
  await getPrisma().clubParentInvitation.updateMany({ where: { id: invitation.id, status: "INVITED" }, data: { status: "OPENED", openedAt: now } });
  return {
    eventName: context.event.name,
    childFirstName,
    needsBirthDate,
    definition: parentSections(context, now),
    classes: context.classes,
  };
}

/** The invited parent's answers, into the director's queue. The link says which child and event; nothing sent can. */
export async function submitParentInvitation(token: string, raw: unknown, now = new Date()) {
  const input = invitationSubmissionSchema.parse(raw);
  const { invitation, context, childFirstName, needsBirthDate } = await findInvitation(token, now);
  const birthDate = needsBirthDate ? checkedBirthDate(input.birthDate, now) : null;
  const answers = checkedAnswers(context, input.answers);
  const classOfferingIds = checkedClasses(context, input.classOfferingIds);

  const id = randomUUID();
  const messageId = await getPrisma().$transaction(async (tx) => {
    // One use: a second send, or a revoke at the same moment, finds nothing to claim.
    const claimed = await tx.clubParentInvitation.updateMany({
      where: { id: invitation.id, status: { in: ["INVITED", "OPENED"] }, expiresAt: { gt: now }, intake: { enabled: true } },
      data: { status: "COMPLETED", completedAt: now },
    });
    if (claimed.count !== 1) throw unavailable();
    await tx.clubParentSubmission.create({
      data: {
        id,
        intakeId: invitation.intakeId,
        eventId: invitation.eventId,
        organizationId: invitation.organizationId,
        rosterMemberId: invitation.rosterMemberId,
        invitationId: invitation.id,
        channel: "INVITATION",
        childFirstName,
        childLastName: "",
        sealedBirthDate: birthDate ? sealBirthDate(birthDate) : null,
        parentName: input.parentName,
        parentEmail: input.parentEmail,
        parentPhone: input.parentPhone,
        relationship: input.relationship,
        answers: answers as Prisma.InputJsonValue,
        classOfferingIds,
        formVersionId: context.formVersionId,
        answersSuppliedAt: now,
      },
    });
    const queued = await queueParentReceivedEmail(tx, { submissionId: id, eventId: invitation.eventId, email: input.parentEmail, name: input.parentName, clubName: context.clubName, eventName: context.event.name });
    if (queued) await tx.clubParentSubmission.update({ where: { id }, data: { statusMessageId: queued } });
    await writeAuditLog({
      eventId: invitation.eventId,
      action: "PARENT_SIGNUP_SUBMITTED",
      entityType: "ClubParentSubmission",
      entityId: id,
      summary: "An invited parent sent answers to a club's queue.",
      metadata: { organizationId: invitation.organizationId, channel: "INVITATION", formVersionId: context.formVersionId, invitationId: invitation.id },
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
  const context = await eventContext(submission.organizationId, submission.eventId, now, { forView: true });
  const attendance: ChildAttendance = submission.rosterMemberId && await findPlacement(submission.organizationId, submission.eventId, submission.rosterMemberId)
    ? "GOING"
    : "NOT_ADDED";
  return {
    attendance,
    clubName: context.clubName,
    eventName: context.event.name,
    editable: !context.ended && !context.archived,
    archived: context.archived,
    status: submission.status,
    approvedBefore: submission.firstApprovedAt !== null,
    declineReason: submission.staffOverrideReason ? "" : submission.declineReason,
    // Sent through an invitation: the page asks only what the invitation did.
    invited: submission.invitationId !== null,
    needsBirthDate: submission.invitationId !== null && submission.sealedBirthDate !== null,
    definition: parentSections(context, now),
    classes: context.classes,
    leftOutClasses: submission.leftOutClassOfferingIds.map((id) => context.classes.find((option) => option.id === id)?.label ?? "A class"),
    values: {
      revision: submission.revision,
      childFirstName: submission.childFirstName,
      childLastName: submission.childLastName,
      birthDate: submission.sealedBirthDate ? openBirthDate(submission.sealedBirthDate) : "",
      gender: submission.gender ?? "",
      ...(submission.invitationId ? { relationship: submission.relationship } : {}),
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
  const submission = await findSubmission(statusToken);
  const invited = submission.invitationId !== null;
  const before = { birthDate: submission.sealedBirthDate ? openBirthDate(submission.sealedBirthDate) : "" };
  const input = invited
    ? { ...invitationEditSchema.parse(raw), childFirstName: submission.childFirstName, childLastName: submission.childLastName, gender: submission.gender }
    : { ...parentEditSchema.parse(raw), relationship: submission.relationship };
  const context = await eventContext(submission.organizationId, submission.eventId, now, { forView: true });
  if (context.archived) throw new ParentSignupError("NOT_POSSIBLE", EVENT_ARCHIVED_SELF_SERVICE_MESSAGE);
  if (context.ended) throw new ParentSignupError("NOT_POSSIBLE", "This event has ended, so the sign-up can no longer be changed.");
  if (input.revision !== submission.revision) throw new ParentSignupError("STALE", "This sign-up changed since you opened it. Reload the page.");
  // An invited parent changes a birth date only if they were the one asked for it.
  const birthDate = invited && !before.birthDate ? "" : checkedBirthDate(input.birthDate, now);
  const answers = checkedAnswers(context, input.answers);
  const classOfferingIds = checkedClasses(context, input.classOfferingIds, submission.classOfferingIds);

  const stored = recordFromJson(submission.answers);
  const fields = parentFields(context.definition);
  const contactChanges: Record<string, unknown> = {};
  let major = input.childFirstName !== submission.childFirstName
    || input.childLastName !== submission.childLastName
    || birthDate !== before.birthDate
    || input.gender !== submission.gender
    || !sameChoices(classOfferingIds, submission.classOfferingIds);
  for (const field of fields) {
    if (comparableAnswer(stored[field.key]) === comparableAnswer(answers[field.key])) continue;
    if (isContactField(field)) contactChanges[field.key] = answers[field.key] ?? "";
    else major = true;
  }

  // The conference's decline stands: a director can't bring it back by approving the parent's change.
  const heldByConference = submission.status === "DECLINED" && submission.staffOverrideReason !== "";
  const contact = { parentName: input.parentName, parentEmail: input.parentEmail, parentPhone: input.parentPhone, relationship: input.relationship };
  const updated = await getPrisma().$transaction(async (tx) => {
    const result = await tx.clubParentSubmission.updateMany({
      where: { id: submission.id, revision: submission.revision },
      data: {
        ...contact,
        answers: answers as Prisma.InputJsonValue,
        channel: "STATUS_LINK",
        formVersionId: context.formVersionId,
        answersSuppliedAt: now,
        ...(major ? {
          childFirstName: input.childFirstName,
          childLastName: input.childLastName,
          sealedBirthDate: birthDate ? sealBirthDate(birthDate) : null,
          gender: input.gender,
          classOfferingIds,
          ...(sameChoices(classOfferingIds, submission.classOfferingIds) ? {} : { leftOutClassOfferingIds: [] }),
          ...(heldByConference ? {} : { status: "PENDING" as const, declineReason: "" }),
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
        summary: major ? (heldByConference ? "A parent changed a sign-up the conference had not approved." : "A parent changed a sign-up; it needs the director's approval.") : "A parent changed contact details on a sign-up.",
        metadata: { organizationId: submission.organizationId, channel: "STATUS_LINK", formVersionId: context.formVersionId },
      }, tx);
    }
    return result.count;
  });
  if (updated === 0) throw new ParentSignupError("STALE", "This sign-up changed since you opened it. Reload the page.");
  if (submission.firstApprovedAt && submission.rosterMemberId) {
    await applyContactAnswers(submission.organizationId, submission.eventId, submission.rosterMemberId, contactChanges);
  }
  return { ok: true, needsApproval: major && !heldByConference, notApproved: heldByConference, revision: submission.revision + (major ? 1 : 0) };
}
