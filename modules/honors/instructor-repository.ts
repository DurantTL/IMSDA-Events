import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { anyClubClassLevelLabels } from "@/modules/club-rosters/domain";
import { getHonorRequirements } from "@/modules/requirements/repository";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { currentCheckStateForPerson, namesAgree } from "@/modules/background-checks/repository";
import { refreshBackgroundCheckMatchesSafely } from "@/modules/background-checks/refresh-after-write";
import { neutralizePlaceholders } from "@/modules/club-applications/email";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { logError } from "@/lib/logger";
import { loadInviteContacts } from "@/modules/communications/invite-contacts";
import { CLUB_INVITE_RESEND_COOLDOWN_MINUTES, clubInviteSignUpUrl } from "@/modules/club-imports/invites";
import { getServerEnv } from "@/lib/env";
import {
  EMAIL_BELONGS_TO_OTHER_MESSAGE,
  HAS_TEACHING_ASSIGNMENT,
  STERLING_TRACK_WARNING_MESSAGE,
  INSTRUCTOR_EDIT_GRACE_DAYS,
  ROSTER_CLOSED_MESSAGE,
  STERLING_WARNING_MESSAGE,
  applyBulkMark,
  applyPersonMark,
  instructorEditDeadline,
  instructorInviteEmail,
  instructorMarksOpen,
  instructorMarksStarted,
  instructorStatus,
  markChangeIsLocked,
  resendAvailableAt,
  sortInstructorRoster,
  sterlingIsCurrent,
  toInstructorRosterRow,
  type BulkMarkAction,
  type InstructorRosterRow,
} from "@/modules/honors/instructor-domain";
import { loadInstructorCandidate } from "@/modules/honors/instructor-candidates";
import { TRACK_NOT_YOURS_MESSAGE, TRAINING_TRACK_FIELD_KEY, type TrackChoice } from "@/modules/honors/instructor-track-domain";
import { listEventTrackChoices, loadTrackRoster } from "@/modules/honors/instructor-tracks";
import { type ClassChangeEmailChoice } from "@/modules/honors/class-change-domain";
import { offeringHonorsSelect, summarizeOfferingHonors } from "@/modules/honors/offering-honors";
import { WRITE_BACK_TRANSACTION, writeBackInstructorCompletions, type HonorsWeekendWriteBackResult } from "@/modules/honors/weekend-completion-repository";
import { formatPersonName } from "@/lib/person-name";
import { loadBranding } from "@/modules/system-admin/branding";
import { isYouthLimitedAccountId } from "@/modules/youth-accounts/roster-match";

/**
 * Honors Weekend class instructors (#833). Staff invite and assign; the
 * invited person accepts from their own attendee account; they then see only
 * the rosters of the classes they were assigned, with name and club only, and
 * mark attendance and completion. Every read and write here starts from the
 * signed-in account's own assignment: there is no class id a caller can supply
 * that widens it.
 */

export type HonorInstructorErrorCode =
  | "INVALID_INSTRUCTOR"
  | "CLASS_NOT_FOUND"
  | "TRACK_NOT_FOUND"
  | "INSTRUCTOR_NOT_FOUND"
  | "NOT_ASSIGNED"
  | "MARKS_CLOSED"
  | "MARKS_NOT_OPEN"
  | "ROSTER_CLOSED"
  | "INSTRUCTOR_EMAIL_CONFLICT"
  | "INVITE_RESEND_TOO_SOON"
  | "TRY_AGAIN"
  | "MARK_LOCKED"
  | "ENROLLMENT_NOT_FOUND"
  | "INVITE_NOT_FOUND"
  | "INVITE_NOT_OPEN"
  | "INVITE_EMAIL_MISMATCH";

const errorStatus: Record<HonorInstructorErrorCode, number> = {
  INVALID_INSTRUCTOR: 400,
  CLASS_NOT_FOUND: 404,
  TRACK_NOT_FOUND: 404,
  INSTRUCTOR_NOT_FOUND: 404,
  NOT_ASSIGNED: 404,
  MARKS_CLOSED: 409,
  MARKS_NOT_OPEN: 409,
  ROSTER_CLOSED: 404,
  INSTRUCTOR_EMAIL_CONFLICT: 409,
  INVITE_RESEND_TOO_SOON: 409,
  TRY_AGAIN: 409,
  MARK_LOCKED: 409,
  ENROLLMENT_NOT_FOUND: 404,
  INVITE_NOT_FOUND: 404,
  INVITE_NOT_OPEN: 409,
  INVITE_EMAIL_MISMATCH: 403,
};

export class HonorInstructorError extends Error {
  readonly status: number;
  constructor(public readonly code: HonorInstructorErrorCode, message: string) {
    super(message);
    this.name = "HonorInstructorError";
    this.status = errorStatus[code];
  }
}

const NOT_ASSIGNED_MESSAGE = "That class isn't one of yours.";
const ACTIVE_REGISTRATION = { status: { in: ["SUBMITTED" as const, "CONFIRMED" as const] } };

// ---------------------------------------------------------------- staff side

export type InstructorInviteSelection = {
  /** A club staff member picked from search; their name comes from the roster. Otherwise first and last name are typed. */
  rosterMemberId?: string;
  firstName?: string;
  lastName?: string;
  /** Optional: without one (and none on the club record) they are listed as the teacher, with no invite. */
  email?: string;
  /** With a picked person and no typed email: list them without using the address on their club record. */
  withoutInvite?: boolean;
  offeringIds: string[];
  tracks?: string[];
};

async function assertOfferingsInEvent(tx: Prisma.TransactionClient, eventId: string, offeringIds: readonly string[]) {
  const unique = [...new Set(offeringIds)];
  if (unique.length === 0) return unique;
  const found = await tx.honorOffering.count({ where: { id: { in: unique }, eventId } });
  if (found !== unique.length) throw new HonorInstructorError("CLASS_NOT_FOUND", "One of those classes isn't part of this event.");
  return unique;
}

/**
 * A newly given track must be a choice of the event's published form question right now ("N/A" never is). One the
 * instructor already holds may be kept after the form stops offering it.
 */
async function assertTracksInEvent(tx: Prisma.TransactionClient, eventId: string, tracks: readonly string[], held: readonly string[] = []) {
  const unique = [...new Set(tracks)];
  const added = unique.filter((track) => !held.includes(track));
  if (added.length === 0) return unique;
  const choices = new Set((await listEventTrackChoices(eventId, tx)).map((choice) => choice.value));
  if (added.some((track) => !choices.has(track))) {
    throw new HonorInstructorError("TRACK_NOT_FOUND", "One of those tracks isn't on this event's registration form.");
  }
  return unique;
}

function assertSomethingToTeach(offeringIds: readonly string[], tracks: number) {
  if (offeringIds.length === 0 && tracks === 0) {
    throw new HonorInstructorError("INVALID_INSTRUCTOR", "Choose at least one class for this instructor.");
  }
}

const trackRows = (instructorId: string, tracks: readonly string[]) =>
  tracks.map((choice) => ({ instructorId, fieldKey: TRAINING_TRACK_FIELD_KEY, choice }));

function trackLabel(choices: readonly TrackChoice[], value: string) {
  return choices.find((choice) => choice.value === value)?.label ?? value;
}

function eventInviteLinks(email: string) {
  // The sign-up link prefills the invited address, as a club invite's does.
  return { signUpUrl: clubInviteSignUpUrl(email), signInUrl: new URL("/sign-in", getServerEnv().APP_BASE_URL).toString() };
}

/**
 * Claims the right to send this instructor's invite email now: true for exactly one of any concurrent callers, and
 * only when none was sent within the club invite cooldown (#425). Stamps `sentAt` in the same statement.
 */
async function claimInviteSend(tx: Prisma.TransactionClient, instructorId: string, now: Date) {
  const cutoff = new Date(now.getTime() - CLUB_INVITE_RESEND_COOLDOWN_MINUTES * 60 * 1000);
  const claimed = await tx.honorInstructor.updateMany({
    where: { id: instructorId, OR: [{ sentAt: null }, { sentAt: { lte: cutoff } }] },
    data: { sentAt: now, sentCount: { increment: 1 } },
  });
  return claimed.count === 1;
}

async function queueInviteEmail(tx: Prisma.TransactionClient, instructor: { id: string; email: string; name: string; eventId: string }) {
  const [event, classes, tracks] = await Promise.all([
    tx.event.findUnique({ where: { id: instructor.eventId }, select: { name: true } }),
    tx.honorInstructorClass.findMany({
      where: { instructorId: instructor.id },
      select: { offering: { select: { honors: offeringHonorsSelect } } },
    }),
    tx.honorInstructorTrack.findMany({ where: { instructorId: instructor.id }, orderBy: { createdAt: "asc" }, select: { choice: true } }),
  ]);
  const trackChoices = tracks.length > 0 ? await listEventTrackChoices(instructor.eventId, tx) : [];
  const branding = await loadBranding(tx);
  const sender = getAccountEmailSender(branding);
  // Names are typed by staff and the body is scanned for `{{...}}` sentinels at delivery: break braces up.
  const content = instructorInviteEmail({
    name: neutralizePlaceholders(instructor.name),
    email: instructor.email,
    eventName: neutralizePlaceholders(event?.name ?? "the event"),
    classNames: [
      ...classes.map((row) => neutralizePlaceholders(summarizeOfferingHonors(row.offering.honors).honorName)),
      ...tracks.map((row) => neutralizePlaceholders(trackLabel(trackChoices, row.choice))),
    ],
    trackOnly: classes.length === 0 && tracks.length > 0,
    ...eventInviteLinks(instructor.email),
    branding,
    contacts: await loadInviteContacts(tx),
  });
  const message = await tx.messageOutbox.create({
    data: {
      eventId: null,
      templateKey: "CLUB_INVITE",
      recipientKind: "ACCOUNT",
      recipientEmail: instructor.email,
      recipientName: instructor.name || null,
      senderNameSnapshot: sender.name,
      senderEmailSnapshot: sender.address,
      replyToEmailSnapshot: sender.replyTo,
      subjectSnapshot: content.subject,
      bodyTextSnapshot: content.bodyText,
      bodyHtmlSnapshot: content.bodyHtml,
      metadata: { trigger: "HONOR_INSTRUCTOR_INVITED", accountEmail: true, realDelivery: true, honorInstructorId: instructor.id, eventId: instructor.eventId },
      idempotencyKey: `honor-instructor-invite:${instructor.id}:${randomUUID()}`,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  return message.id;
}

/**
 * Staff add an instructor to chosen classes of one event, or add classes to (and re-invite) one already added. The
 * instructor is a club staff member picked from search, or a name typed by hand. With an email (typed, or the one on
 * the club record) the invite is queued right away when account email is set up; otherwise it waits and staff resend
 * it later. Without one they are only listed as the teacher. Nothing on a roster or person record is changed.
 */
export async function inviteHonorInstructor(eventId: string, input: InstructorInviteSelection, actorUserId: string, now = new Date()) {
  const typedEmail = input.email?.trim().toLowerCase() ?? "";
  const firstName = input.firstName?.trim() ?? "";
  const lastName = input.lastName?.trim() ?? "";
  if (!input.rosterMemberId && (!firstName || !lastName)) throw new HonorInstructorError("INVALID_INSTRUCTOR", "Enter the instructor's first and last name.");
  const canSend = isAccountEmailConfigured();
  const result = await getPrisma().$transaction(async (tx) => {
    const offeringIds = await assertOfferingsInEvent(tx, eventId, input.offeringIds);
    const tracks = await assertTracksInEvent(tx, eventId, input.tracks ?? []);
    assertSomethingToTeach(offeringIds, tracks.length);
    const picked = input.rosterMemberId ? await loadInstructorCandidate(tx, eventId, input.rosterMemberId) : null;
    if (input.rosterMemberId && !picked) throw new HonorInstructorError("INSTRUCTOR_NOT_FOUND", "That club staff member could not be found. Search again.");
    const select = { id: true, personId: true, email: true, revokedAt: true, acceptedAt: true } as const;
    const pickedRows = picked ? await tx.honorInstructor.findMany({ where: { eventId, personId: picked.person.id }, orderBy: { createdAt: "asc" }, select }) : [];
    const activeRow = pickedRows.find((row) => !row.revokedAt);
    // A typed address wins; else the one they are already listed with; else the one on their club record.
    const fromRoster = !typedEmail && !activeRow?.email && !input.withoutInvite && Boolean(picked?.emailOnFile);
    let email = typedEmail || activeRow?.email || (fromRoster ? picked!.emailOnFile : null);
    let sharedEmail = !typedEmail && !activeRow?.email && !input.withoutInvite && Boolean(picked?.sharedEmail);
    // The person is found by email, but only if the name agrees: someone sharing an address (a spouse, say)
    // must not pass on the other's Sterling Volunteers check.
    let found = email ? await tx.person.findUnique({ where: { normalizedEmail: email }, select: { id: true, firstName: true, lastName: true } }) : null;
    let byEmail = email ? await tx.honorInstructor.findUnique({ where: { eventId_email: { eventId, email } }, select }) : null;
    const wantedName = picked ? formatPersonName(picked.person) : formatPersonName({ firstName, lastName });
    const nameClash = Boolean(found && found.id !== picked?.person.id && !namesAgree(wantedName, found));
    // An existing row for this email belongs to the person it was made for; never re-point it.
    const rowClash = Boolean(byEmail && byEmail.personId !== (picked?.person.id ?? found?.id));
    if (nameClash || rowClash) {
      if (!fromRoster) throw new HonorInstructorError("INSTRUCTOR_EMAIL_CONFLICT", EMAIL_BELONGS_TO_OTHER_MESSAGE);
      // The club record's address is someone else's: list them without it rather than send it to the wrong person.
      email = null;
      found = null;
      byEmail = null;
      sharedEmail = true;
    }
    const knownPersonId = picked?.person.id ?? found?.id;
    // The same person already listed. A typed name with no email matches only an earlier hand-typed listing.
    const existing = byEmail ?? activeRow ?? (picked
      ? pickedRows[0] ?? null
      : found
        ? await tx.honorInstructor.findFirst({ where: { eventId, personId: found.id }, orderBy: { createdAt: "asc" }, select })
        : email ? null : await tx.honorInstructor.findFirst({
          where: { eventId, email: null, revokedAt: null, name: wantedName, person: { clubRosterMemberships: { none: {} } } },
          orderBy: { createdAt: "asc" }, select,
        }));
    const changesEmail = Boolean(existing) && (existing!.email ?? null) !== email;
    if (existing && changesEmail && existing.acceptedAt && !existing.revokedAt) {
      throw new HonorInstructorError("INSTRUCTOR_EMAIL_CONFLICT", "That person already accepted with a different email address. Remove them first to change it.");
    }
    const personId = existing?.personId ?? knownPersonId
      ?? (await tx.person.create({ data: { firstName, lastName, normalizedEmail: email }, select: { id: true } })).id;
    const name = picked ? formatPersonName(picked.person) : found ? formatPersonName(found) : wantedName;
    const emailData = changesEmail || existing?.revokedAt ? { email, emailFromRoster: Boolean(email) && fromRoster } : {};
    const rowSelect = { id: true, email: true, name: true, eventId: true } as const;
    const instructor = existing
      ? await tx.honorInstructor.update({
        where: { id: existing.id },
        data: {
          revokedAt: null, revokedByUserId: null, name, ...emailData,
          // A new address hasn't been emailed yet. A removed instructor invited again starts over and accepts again.
          ...(changesEmail ? { sentAt: null } : {}),
          ...(existing.revokedAt ? { acceptedAt: null, attendeeAccountId: null, sentAt: null } : {}),
        },
        select: rowSelect,
      })
      : await tx.honorInstructor.create({
        data: { eventId, personId, email, emailFromRoster: Boolean(email) && fromRoster, name, createdByUserId: actorUserId },
        select: rowSelect,
      });
    if (existing?.revokedAt) {
      await tx.honorInstructorClass.deleteMany({ where: { instructorId: instructor.id } });
      await tx.honorInstructorTrack.deleteMany({ where: { instructorId: instructor.id } });
    }
    await tx.honorInstructorClass.createMany({ data: offeringIds.map((offeringId) => ({ instructorId: instructor.id, offeringId })), skipDuplicates: true });
    if (tracks.length > 0) await tx.honorInstructorTrack.createMany({ data: trackRows(instructor.id, tracks), skipDuplicates: true });
    // The same cooldown as Resend: an open invite emailed a moment ago is not emailed again.
    const messageId = instructor.email && !(input.withoutInvite && !typedEmail) && canSend && await claimInviteSend(tx, instructor.id, now)
      ? await queueInviteEmail(tx, { ...instructor, email: instructor.email })
      : null;
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "HONOR_INSTRUCTOR_INVITED",
      entityType: "HonorInstructor",
      entityId: instructor.id,
      summary: offeringIds.length > 0 ? "Added an instructor to teach Honors Weekend classes." : "Added an instructor to teach training tracks.",
      metadata: { eventId, offeringIds, ...(tracks.length > 0 ? { trackCount: tracks.length } : {}), emailQueued: Boolean(messageId), reinvite: Boolean(existing), fromClubRoster: Boolean(picked), hasEmail: Boolean(instructor.email) },
    }, tx);
    return { instructorId: instructor.id, personId, emailQueued: Boolean(messageId), hasEmail: Boolean(instructor.email), sharedEmail };
  });
  await refreshBackgroundCheckMatchesSafely([result.personId]);
  return { instructorId: result.instructorId, emailQueued: result.emailQueued, hasEmail: result.hasEmail, sharedEmail: result.sharedEmail };
}

/** Staff add the email of an instructor listed without one; that invites them. */
export async function addHonorInstructorEmail(eventId: string, instructorId: string, rawEmail: string, actorUserId: string, now = new Date()) {
  const email = rawEmail.trim().toLowerCase();
  const canSend = isAccountEmailConfigured();
  const result = await getPrisma().$transaction(async (tx) => {
    const instructor = await tx.honorInstructor.findFirst({
      where: { id: instructorId, eventId, revokedAt: null, email: null },
      select: { id: true, personId: true, name: true, eventId: true },
    });
    if (!instructor) throw new HonorInstructorError("INSTRUCTOR_NOT_FOUND", "That instructor could not be found, or already has an email.");
    const found = await tx.person.findUnique({ where: { normalizedEmail: email }, select: { id: true, firstName: true, lastName: true } });
    const taken = await tx.honorInstructor.findUnique({ where: { eventId_email: { eventId, email } }, select: { id: true } });
    if (taken || (found && found.id !== instructor.personId && !namesAgree(instructor.name, found))) {
      throw new HonorInstructorError("INSTRUCTOR_EMAIL_CONFLICT", EMAIL_BELONGS_TO_OTHER_MESSAGE);
    }
    // A hand-typed listing has a person made just for it: give that person the address, or use the one already on
    // file under it, so the Sterling Volunteers check can match. A rostered person's record is never changed here.
    let personId = instructor.personId;
    const current = await tx.person.findUnique({
      where: { id: personId },
      select: { normalizedEmail: true, _count: { select: { clubRosterMemberships: true, registrationEvents: true, honorInstructorRoles: true } } },
    });
    const madeForThis = Boolean(current && !current.normalizedEmail && current._count.clubRosterMemberships === 0
      && current._count.registrationEvents === 0 && current._count.honorInstructorRoles === 1);
    // The name-only person is re-pointed away from, never deleted: it may have history this check doesn't see.
    if (madeForThis && found) {
      if (await tx.honorInstructor.count({ where: { eventId, personId: found.id, revokedAt: null, id: { not: instructor.id } } })) {
        throw new HonorInstructorError("INSTRUCTOR_EMAIL_CONFLICT", "That person is already listed as an instructor for this event.");
      }
      personId = found.id;
    } else if (madeForThis) await tx.person.update({ where: { id: personId }, data: { normalizedEmail: email } });
    await tx.honorInstructor.update({ where: { id: instructor.id }, data: { email, emailFromRoster: false, personId, sentAt: null } });
    const emailQueued = canSend && await claimInviteSend(tx, instructor.id, now)
      ? Boolean(await queueInviteEmail(tx, { ...instructor, email }))
      : false;
    await writeAuditLog({
      eventId, actorUserId, action: "HONOR_INSTRUCTOR_EMAIL_ADDED", entityType: "HonorInstructor", entityId: instructor.id,
      summary: "Added an instructor's email.", metadata: { eventId, emailQueued },
    }, tx);
    return { emailQueued, personId };
  });
  await refreshBackgroundCheckMatchesSafely([result.personId]);
  return { emailQueued: result.emailQueued };
}

/**
 * Replaces the classes an instructor teaches, and their training tracks when `tracks` is given (left as they are when
 * it isn't). Marks already made stay; the instructor just stops seeing a removed class or track.
 */
export async function setHonorInstructorClasses(eventId: string, instructorId: string, offeringIds: string[], actorUserId: string, tracks?: string[]) {
  await getPrisma().$transaction(async (tx) => {
    const instructor = await tx.honorInstructor.findFirst({ where: { id: instructorId, eventId }, select: { id: true } });
    if (!instructor) throw new HonorInstructorError("INSTRUCTOR_NOT_FOUND", "That instructor could not be found.");
    const keep = await assertOfferingsInEvent(tx, eventId, offeringIds);
    const held = tracks === undefined ? [] : (await tx.honorInstructorTrack.findMany({ where: { instructorId }, select: { choice: true } })).map((row) => row.choice);
    const keepTracks = tracks === undefined ? undefined : await assertTracksInEvent(tx, eventId, tracks, held);
    if (keep.length === 0) {
      assertSomethingToTeach(keep, keepTracks?.length ?? await tx.honorInstructorTrack.count({ where: { instructorId } }));
    }
    await tx.honorInstructorClass.deleteMany({ where: { instructorId, offeringId: { notIn: keep } } });
    await tx.honorInstructorClass.createMany({ data: keep.map((offeringId) => ({ instructorId, offeringId })), skipDuplicates: true });
    if (keepTracks !== undefined) {
      await tx.honorInstructorTrack.deleteMany({ where: { instructorId, choice: { notIn: keepTracks } } });
      if (keepTracks.length > 0) await tx.honorInstructorTrack.createMany({ data: trackRows(instructorId, keepTracks), skipDuplicates: true });
    }
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "HONOR_INSTRUCTOR_CLASSES_CHANGED",
      entityType: "HonorInstructor",
      entityId: instructorId,
      summary: keep.length > 0 ? "Changed the classes an Honors Weekend instructor teaches." : "Changed the training tracks an instructor teaches.",
      metadata: { eventId, offeringIds: keep, ...(keepTracks === undefined ? {} : { trackCount: keepTracks.length }) },
    }, tx);
  });
}

export async function resendHonorInstructorInvite(eventId: string, instructorId: string, actorUserId: string, now = new Date()) {
  if (!isAccountEmailConfigured()) {
    throw new HonorInstructorError("INVALID_INSTRUCTOR", "Account email isn't set up on this server, so invites can't be sent yet.");
  }
  await getPrisma().$transaction(async (tx) => {
    const instructor = await tx.honorInstructor.findFirst({
      where: { id: instructorId, eventId, revokedAt: null, acceptedAt: null, email: { not: null } },
      select: { id: true, email: true, name: true, eventId: true, sentAt: true },
    });
    if (!instructor?.email) throw new HonorInstructorError("INSTRUCTOR_NOT_FOUND", "There's no open invite to resend for that instructor.");
    const next = resendAvailableAt(instructor.sentAt, CLUB_INVITE_RESEND_COOLDOWN_MINUTES);
    // Claimed in one conditional update, so two concurrent resends can't both send.
    if ((next && next > now) || !(await claimInviteSend(tx, instructor.id, now))) {
      throw new HonorInstructorError("INVITE_RESEND_TOO_SOON", `That invite was sent a moment ago. Try again in ${CLUB_INVITE_RESEND_COOLDOWN_MINUTES} minutes.`);
    }
    await queueInviteEmail(tx, { ...instructor, email: instructor.email });
    await writeAuditLog({
      eventId, actorUserId, action: "HONOR_INSTRUCTOR_INVITE_RESENT", entityType: "HonorInstructor", entityId: instructor.id,
      summary: "Resent an instructor invite.", metadata: { eventId },
    }, tx);
  });
}

/**
 * The address a first invite would go to: the one they are listed with, else the one on their club record. Null when
 * there is none that can be used (no address, shared with someone else, or already another listing's on this event),
 * or when they have nothing to teach. The club record rules are the ones that apply when staff pick someone.
 */
async function firstInviteAddress(
  tx: Prisma.TransactionClient,
  instructor: { id: string; personId: string; name: string; email: string | null; eventId: string; _count: { classes: number; tracks: number } },
): Promise<{ email: string; fromRoster: boolean } | null> {
  if (instructor._count.classes + instructor._count.tracks === 0) return null;
  if (instructor.email) return { email: instructor.email, fromRoster: false };
  const members = await tx.clubRosterMember.findMany({ where: { personId: instructor.personId }, orderBy: { id: "asc" }, select: { id: true } });
  for (const member of members) {
    const email = (await loadInstructorCandidate(tx, instructor.eventId, member.id))?.emailOnFile;
    if (!email) continue;
    const found = await tx.person.findUnique({ where: { normalizedEmail: email }, select: { id: true, firstName: true, lastName: true } });
    if (found && found.id !== instructor.personId && !namesAgree(instructor.name, found)) continue;
    if (await tx.honorInstructor.findUnique({ where: { eventId_email: { eventId: instructor.eventId, email } }, select: { id: true } })) continue;
    return { email, fromRoster: true };
  }
  return null;
}

const firstInviteSelect = {
  id: true, personId: true, name: true, email: true, eventId: true,
  _count: { select: { classes: true, tracks: true } },
} as const;

/** Still listed, never emailed, not accepted. */
const notYetInvited = { revokedAt: null, acceptedAt: null, sentAt: null } as const;

/**
 * Staff email a first invite to the listed instructors they confirmed on screen: one email each, however many classes
 * they teach. Anyone already emailed, accepted, removed or without a usable address is skipped, so pressing twice
 * sends nothing new. Each instructor is their own transaction: one that can't be sent doesn't hold back the rest.
 */
export async function inviteUninvitedHonorInstructors(eventId: string, instructorIds: readonly string[], actorUserId: string, now = new Date()) {
  if (!isAccountEmailConfigured()) {
    throw new HonorInstructorError("INVALID_INSTRUCTOR", "Account email isn't set up on this server, so invites can't be sent yet.");
  }
  let sent = 0;
  let failed = 0;
  const personIds: string[] = [];
  for (const id of new Set(instructorIds)) {
    try {
      const personId = await getPrisma().$transaction(async (tx) => {
        const instructor = await tx.honorInstructor.findFirst({ where: { id, eventId, ...notYetInvited }, select: firstInviteSelect });
        const address = instructor && await firstInviteAddress(tx, instructor);
        if (!instructor || !address) return null;
        // Claimed before anything else is written, so two presses at once can't both send.
        if (!(await claimInviteSend(tx, instructor.id, now))) return null;
        if (address.fromRoster) {
          await tx.honorInstructor.update({ where: { id: instructor.id }, data: { email: address.email, emailFromRoster: true } });
        }
        await queueInviteEmail(tx, { ...instructor, email: address.email });
        await writeAuditLog({
          eventId, actorUserId, action: "HONOR_INSTRUCTOR_INVITED", entityType: "HonorInstructor", entityId: instructor.id,
          summary: "Emailed an instructor invite.", metadata: { eventId, emailQueued: true, bulk: true, fromClubRoster: address.fromRoster },
        }, tx);
        return instructor.personId;
      });
      if (personId) {
        sent += 1;
        personIds.push(personId);
      }
    } catch (error) {
      // P2002: someone else was listed under that address a moment ago, so this one is skipped. Anything else is
      // counted and logged, and the rest still go.
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        failed += 1;
        logError("Sending one instructor invite failed", error);
      }
    }
  }
  await refreshBackgroundCheckMatchesSafely(personIds);
  return { sent, failed, skipped: new Set(instructorIds).size - sent - failed };
}

/** Takes an instructor's access away. Their past marks and the honors already recorded stay. */
export async function removeHonorInstructor(eventId: string, instructorId: string, actorUserId: string, now = new Date()) {
  await getPrisma().$transaction(async (tx) => {
    const updated = await tx.honorInstructor.updateMany({
      where: { id: instructorId, eventId, revokedAt: null },
      data: { revokedAt: now, revokedByUserId: actorUserId },
    });
    if (updated.count === 0) throw new HonorInstructorError("INSTRUCTOR_NOT_FOUND", "That instructor could not be found.");
    // Their classes go with their access, so a later invite can't bring old ones back.
    await tx.honorInstructorClass.deleteMany({ where: { instructorId } });
    await tx.honorInstructorTrack.deleteMany({ where: { instructorId } });
    await writeAuditLog({
      eventId, actorUserId, action: "HONOR_INSTRUCTOR_REMOVED", entityType: "HonorInstructor", entityId: instructorId,
      summary: "Removed an instructor.", metadata: { eventId },
    }, tx);
  });
}

export type StaffInstructorRow = {
  id: string;
  name: string;
  /** Null when there is none, or when it came from their club record (`emailFromClubRecord`). */
  email: string | null;
  emailFromClubRecord: boolean;
  /** False: listed as the teacher only, with no invite or sign-in until an email is added. */
  hasEmail: boolean;
  status: ReturnType<typeof instructorStatus>;
  sentAt: string | null;
  /** Never emailed, and there is an address a first invite can go to (theirs, or the one on their club record). */
  readyToInvite: boolean;
  sterlingCurrent: boolean;
  /** CURRENT, FLAGGED ("!" counts as not current here), EXPIRED, MISSING or NOT_COMPLIANT. */
  sterlingState: string;
  offeringIds: string[];
  /** Training track choices they teach. */
  tracks: string[];
  /** How the instructor hears about youth joining or leaving their classes (#1098). Staff see it; only the instructor sets it. */
  classChangeEmails: ClassChangeEmailChoice;
};

export async function listHonorInstructors(eventId: string): Promise<{ instructors: StaffInstructorRow[]; classes: Array<{ id: string; label: string }>; tracks: TrackChoice[] }> {
  const prisma = getPrisma();
  const [rows, offerings, tracks] = await Promise.all([
    prisma.honorInstructor.findMany({
      where: { eventId, revokedAt: null },
      orderBy: [{ name: "asc" }, { createdAt: "asc" }],
      select: { id: true, eventId: true, name: true, email: true, emailFromRoster: true, personId: true, sentAt: true, acceptedAt: true, revokedAt: true, classChangeEmails: true, classes: { select: { offeringId: true } }, tracks: { orderBy: { createdAt: "asc" }, select: { choice: true } } },
    }),
    prisma.honorOffering.findMany({
      where: { eventId },
      orderBy: [{ session: { sortOrder: "asc" } }, { createdAt: "asc" }],
      select: { id: true, span: true, session: { select: { name: true } }, site: { select: { name: true } }, teacherName: true, honors: offeringHonorsSelect },
    }),
    listEventTrackChoices(eventId),
  ]);
  // One at a time: the club record check is several queries per instructor.
  const ready = new Set<string>();
  for (const row of rows) {
    if (row.sentAt || row.acceptedAt) continue;
    const counts = { classes: row.classes.length, tracks: row.tracks.length };
    if (await firstInviteAddress(prisma, { ...row, _count: counts })) ready.add(row.id);
  }
  const instructors = await Promise.all(rows.map(async (row) => {
    const sterlingState = await currentCheckStateForPerson(row.personId);
    return {
    id: row.id,
    name: row.name,
    email: row.emailFromRoster ? null : row.email,
    emailFromClubRecord: row.emailFromRoster,
    hasEmail: Boolean(row.email),
    status: instructorStatus(row),
    sentAt: row.sentAt?.toISOString() ?? null,
    readyToInvite: ready.has(row.id),
    sterlingCurrent: sterlingIsCurrent(sterlingState),
    sterlingState,
    offeringIds: row.classes.map((entry) => entry.offeringId),
    tracks: row.tracks.map((entry) => entry.choice),
    classChangeEmails: row.classChangeEmails,
  };
  }));
  return {
    instructors,
    classes: offerings.map((offering) => ({
      id: offering.id,
      label: [summarizeOfferingHonors(offering.honors).honorName, offering.span === "ALL_SESSIONS" ? "All sessions" : offering.session?.name, offering.site?.name]
        .filter(Boolean).join(" · "),
    })),
    tracks,
  };
}

// ------------------------------------------------------------- account side

export type InstructorInviteForAccount = { id: string; eventName: string; classNames: string[] };

/** Invites waiting on this verified email, for the account page (accepted only by the person themselves). */
export async function listInstructorInvitesForAccount(verifiedEmail: string, now = new Date()): Promise<InstructorInviteForAccount[]> {
  const rows = await getPrisma().honorInstructor.findMany({
    where: { email: verifiedEmail.trim().toLowerCase(), acceptedAt: null, revokedAt: null, ...HAS_TEACHING_ASSIGNMENT },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      eventId: true,
      event: { select: { name: true, endsAt: true } },
      classes: { select: { offering: { select: { honors: offeringHonorsSelect } } } },
      tracks: { orderBy: { createdAt: "asc" }, select: { choice: true } },
    },
  });
  return Promise.all(rows
    .filter((row) => instructorMarksOpen(row.event.endsAt, now))
    .map(async (row) => {
      const choices = row.tracks.length > 0 ? await listEventTrackChoices(row.eventId) : [];
      return {
        id: row.id,
        eventName: row.event.name,
        classNames: [
          ...row.classes.map((entry) => summarizeOfferingHonors(entry.offering.honors).honorName),
          ...row.tracks.map((entry) => trackLabel(choices, entry.choice)),
        ],
      };
    }));
}

/**
 * Whether the club menu shows "Teaching": the account teaches a class, or has an invite waiting to be accepted, on an
 * event whose roster is still open. It decides only whether to draw the link; the instructor pages check again.
 */
export async function hasTeachingAssignment(account: { id: string; verifiedEmail: string }, now = new Date()): Promise<boolean> {
  const rows = await getPrisma().honorInstructor.findMany({
    where: {
      revokedAt: null,
      AND: [HAS_TEACHING_ASSIGNMENT],
      OR: [
        { attendeeAccountId: account.id, acceptedAt: { not: null } },
        { email: account.verifiedEmail.trim().toLowerCase(), acceptedAt: null },
      ],
    },
    select: { event: { select: { endsAt: true } } },
  });
  return rows.some((row) => instructorMarksOpen(row.event.endsAt, now));
}

/**
 * The invited person accepts, from their own signed-in account. The account's
 * verified email must be the invite's address; nothing else links an account
 * to an instructor row.
 */
export async function acceptInstructorInvite(instructorId: string, account: { id: string; verifiedEmail: string }, now = new Date()) {
  return getPrisma().$transaction(async (tx) => {
    const invite = await tx.honorInstructor.findUnique({
      where: { id: instructorId },
      select: { id: true, eventId: true, email: true, acceptedAt: true, revokedAt: true, attendeeAccountId: true, event: { select: { endsAt: true } } },
    });
    if (!invite) throw new HonorInstructorError("INVITE_NOT_FOUND", "That invite could not be found.");
    if (invite.email !== account.verifiedEmail.trim().toLowerCase()) {
      throw new HonorInstructorError("INVITE_EMAIL_MISMATCH", "This invite was sent to a different email address. Sign in with the account that uses that address.");
    }
    if (invite.revokedAt || invite.acceptedAt || !instructorMarksOpen(invite.event.endsAt, now)) {
      throw new HonorInstructorError("INVITE_NOT_OPEN", "That invite was already accepted or is no longer open.");
    }
    if (await isYouthLimitedAccountId(tx, account.id, now)) {
      throw new HonorInstructorError("INVITE_NOT_OPEN", "Instructors are adults.");
    }
    await tx.honorInstructor.update({ where: { id: invite.id }, data: { attendeeAccountId: account.id, acceptedAt: now } });
    await writeAuditLog({
      eventId: invite.eventId,
      action: "HONOR_INSTRUCTOR_ACCEPTED",
      entityType: "HonorInstructor",
      entityId: invite.id,
      summary: "An instructor accepted their invite.",
      metadata: { eventId: invite.eventId, actorAttendeeAccountId: account.id },
    }, tx);
    return { instructorId: invite.id };
  });
}

export type InstructorEmailPreference = { instructorId: string; eventName: string; classChangeEmails: ClassChangeEmailChoice };

/** How this account hears about class list changes, one entry per event they teach at (#1098). No person data. */
export async function listInstructorEmailPreferences(accountId: string, now = new Date()): Promise<InstructorEmailPreference[]> {
  const rows = await getPrisma().honorInstructor.findMany({
    where: { attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null, classes: { some: {} } },
    orderBy: [{ event: { startsAt: "asc" } }, { createdAt: "asc" }],
    select: { id: true, classChangeEmails: true, event: { select: { name: true, endsAt: true } } },
  });
  return rows
    .filter((row) => instructorMarksOpen(row.event.endsAt, now))
    .map((row) => ({ instructorId: row.id, eventName: row.event.name, classChangeEmails: row.classChangeEmails }));
}

/**
 * The instructor chooses how they hear about youth joining or leaving their classes (#1098). Only the signed-in person's own
 * accepted, un-revoked row can change; staff can see the choice but never set it. Coming back to the daily summary starts
 * it from now, so changes already emailed right away (or that they chose not to hear about) don't come back in a summary.
 */
export async function setInstructorClassChangeEmails(accountId: string, instructorId: string, choice: ClassChangeEmailChoice, now = new Date()) {
  const saved = await getPrisma().$transaction(async (tx) => {
    const row = await tx.honorInstructor.findFirst({
      where: { id: instructorId, attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null },
      select: { id: true, eventId: true, classChangeEmails: true },
    });
    if (!row) throw new HonorInstructorError("NOT_ASSIGNED", "That instructor assignment isn't yours.");
    if (row.classChangeEmails === choice) return { classChangeEmails: choice, leftDaily: false };
    // Conditional on the value just read: of two requests that read the same choice, only one changes it (and so sees
    // that it left the daily summary); the other changes nothing and sends nothing.
    const changed = await tx.honorInstructor.updateMany({
      where: { id: row.id, classChangeEmails: row.classChangeEmails },
      data: { classChangeEmails: choice, ...(choice === "DAILY" ? { classChangeSummaryAt: now } : {}) },
    });
    if (changed.count === 0) return { classChangeEmails: choice, leftDaily: false };
    await writeAuditLog({
      eventId: row.eventId,
      action: "HONOR_INSTRUCTOR_CLASS_EMAILS_CHANGED",
      entityType: "HonorInstructor",
      entityId: row.id,
      summary: "An Honors Weekend instructor changed how they hear about their class list changes.",
      metadata: { eventId: row.eventId, actorAttendeeAccountId: accountId, from: row.classChangeEmails, to: choice },
    }, tx);
    return { classChangeEmails: choice, leftDaily: row.classChangeEmails === "DAILY" };
  });
  // Leaving the daily summary sends one last summary of what changed since the previous one, after the choice has committed (#1098).
  if (saved.leftDaily) await (await import("@/modules/honors/class-change-emails")).sendFinalClassChangeSummary(instructorId, now);
  return { classChangeEmails: saved.classChangeEmails };
}

/**
 * What this account teaches, a cheap check for the account home page: "classes" when it teaches any class, "tracks"
 * when it only has training tracks, false when it teaches nothing.
 */
export async function accountIsInstructor(accountId: string): Promise<false | "classes" | "tracks"> {
  const teaching = { attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null };
  if (await getPrisma().honorInstructor.count({ where: { ...teaching, classes: { some: {} } } }) > 0) return "classes";
  return await getPrisma().honorInstructor.count({ where: { ...teaching, tracks: { some: {} } } }) > 0 ? "tracks" : false;
}

export type InstructorClassSummary = {
  offeringId: string;
  honorName: string;
  session: string;
  room: string;
  eventName: string;
  editable: boolean;
};

export type InstructorTrackSummary = { trackId: string; name: string; eventName: string; open: boolean };

/** The classes and training tracks this account teaches: names only, no person data. */
export async function listInstructorClasses(accountId: string, now = new Date()): Promise<{ classes: InstructorClassSummary[]; tracks: InstructorTrackSummary[]; sterlingCurrent: boolean | null }> {
  const trackRecords = await getPrisma().honorInstructorTrack.findMany({
    where: { instructor: { attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null } },
    orderBy: [{ instructor: { event: { startsAt: "asc" } } }, { createdAt: "asc" }],
    select: { id: true, choice: true, instructor: { select: { personId: true, eventId: true, event: { select: { name: true, endsAt: true } } } } },
  });
  const choicesByEvent = new Map(await Promise.all([...new Set(trackRecords.map((row) => row.instructor.eventId))]
    .map(async (eventId) => [eventId, await listEventTrackChoices(eventId)] as const)));
  const tracks = trackRecords.map((row) => ({
    trackId: row.id,
    name: trackLabel(choicesByEvent.get(row.instructor.eventId) ?? [], row.choice),
    eventName: row.instructor.event.name,
    open: instructorMarksOpen(row.instructor.event.endsAt, now),
  }));
  const rows = await getPrisma().honorInstructorClass.findMany({
    where: { instructor: { attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null } },
    orderBy: [{ offering: { event: { startsAt: "asc" } } }, { offering: { session: { sortOrder: "asc" } } }],
    select: {
      instructor: { select: { personId: true } },
      offering: {
        select: {
          id: true, span: true, location: true,
          session: { select: { name: true } },
          honors: offeringHonorsSelect,
          event: { select: { name: true, endsAt: true } },
        },
      },
    },
  });
  const personIds = [...new Set([...rows.map((row) => row.instructor.personId), ...trackRecords.map((row) => row.instructor.personId)])];
  const states = await Promise.all(personIds.map(async (personId) => sterlingIsCurrent(await currentCheckStateForPerson(personId, now))));
  return {
    classes: rows.map((row) => ({
      offeringId: row.offering.id,
      honorName: summarizeOfferingHonors(row.offering.honors).honorName,
      session: row.offering.span === "ALL_SESSIONS" ? "All sessions" : row.offering.session?.name ?? "Session",
      room: row.offering.location,
      eventName: row.offering.event.name,
      editable: instructorMarksOpen(row.offering.event.endsAt, now),
    })),
    tracks,
    sterlingCurrent: personIds.length === 0 ? null : states.every(Boolean),
  };
}

async function loadAssignment(accountId: string, offeringId: string) {
  const row = await getPrisma().honorInstructorClass.findFirst({
    where: { offeringId, instructor: { attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null } },
    select: {
      instructor: { select: { id: true, personId: true, eventId: true } },
      offering: {
        select: {
          id: true, eventId: true, span: true, location: true,
          session: { select: { name: true } },
          honors: offeringHonorsSelect,
          event: { select: { id: true, name: true, startsAt: true, endsAt: true } },
        },
      },
    },
  });
  // An assignment only counts for the event its instructor row belongs to.
  if (!row || row.instructor.eventId !== row.offering.eventId) throw new HonorInstructorError("NOT_ASSIGNED", NOT_ASSIGNED_MESSAGE);
  return row;
}

type Assignment = Awaited<ReturnType<typeof loadAssignment>>;

function classHeader(assignment: Assignment, now: Date) {
  const { offering } = assignment;
  return {
    offeringId: offering.id,
    honorName: summarizeOfferingHonors(offering.honors).honorName,
    session: offering.span === "ALL_SESSIONS" ? "All sessions" : offering.session?.name ?? "Session",
    room: offering.location,
    eventName: offering.event.name,
    editable: instructorMarksStarted(offering.event.startsAt, now) && instructorMarksOpen(offering.event.endsAt, now),
    notOpenYet: !instructorMarksStarted(offering.event.startsAt, now),
    editDeadline: instructorEditDeadline(offering.event.endsAt).toISOString(),
    editGraceDays: INSTRUCTOR_EDIT_GRACE_DAYS,
  };
}

export type InstructorRosterView =
  | { status: "OK"; header: ReturnType<typeof classHeader>; rows: InstructorRosterRow[]; sterlingWarning: string | null };

const rosterEnrollmentSelect = {
  id: true,
  organization: { select: { name: true } },
  registrationAttendee: { select: { person: { select: { firstName: true, lastName: true } } } },
  instructorMark: { select: { attended: true, completed: true } },
  weekendCompletions: { select: { memberHonorEntry: { select: { void: { select: { id: true } } } } } },
} satisfies Prisma.HonorEnrollmentSelect;

function rosterRows(enrollments: Array<Prisma.HonorEnrollmentGetPayload<{ select: typeof rosterEnrollmentSelect }>>) {
  return sortInstructorRoster(enrollments.map((enrollment) => toInstructorRosterRow({
    enrollmentId: enrollment.id,
    firstName: enrollment.registrationAttendee.person.firstName,
    lastName: enrollment.registrationAttendee.person.lastName,
    clubName: enrollment.organization?.name ?? null,
    mark: enrollment.instructorMark,
    links: enrollment.weekendCompletions.map((link) => ({ voided: Boolean(link.memberHonorEntry.void) })),
  })));
}

/** The warning for an instructor whose Sterling Volunteers check isn't current; null when it is. Never blocks. */
async function sterlingWarningFor(assignment: Assignment, now: Date) {
  return sterlingIsCurrent(await currentCheckStateForPerson(assignment.instructor.personId, now)) ? null : STERLING_WARNING_MESSAGE;
}

/** One class roster for the signed-in instructor: name and club only, with a Sterling Volunteers warning when their check isn't current. */
export async function getInstructorRoster(accountId: string, offeringId: string, now = new Date()): Promise<InstructorRosterView> {
  const assignment = await loadAssignment(accountId, offeringId);
  // Reads close at the same deadline as marks.
  if (!instructorMarksOpen(assignment.offering.event.endsAt, now)) throw new HonorInstructorError("ROSTER_CLOSED", ROSTER_CLOSED_MESSAGE);
  const header = classHeader(assignment, now);
  const enrollments = await getPrisma().honorEnrollment.findMany({
    where: { offeringId, registration: ACTIVE_REGISTRATION },
    select: rosterEnrollmentSelect,
  });
  return { status: "OK", header, rows: rosterRows(enrollments), sterlingWarning: await sterlingWarningFor(assignment, now) };
}

/**
 * One training track's roster for the signed-in instructor: name and club only, nothing to mark. It starts from the
 * account's own track row, so a track that isn't theirs is the same 404 as a class that isn't.
 */
export async function getInstructorTrackRoster(accountId: string, trackId: string, now = new Date()) {
  const row = await getPrisma().honorInstructorTrack.findFirst({
    where: { id: trackId, instructor: { attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null } },
    select: { choice: true, instructor: { select: { personId: true, eventId: true, event: { select: { name: true, endsAt: true } } } } },
  });
  if (!row) throw new HonorInstructorError("NOT_ASSIGNED", TRACK_NOT_YOURS_MESSAGE);
  if (!instructorMarksOpen(row.instructor.event.endsAt, now)) throw new HonorInstructorError("ROSTER_CLOSED", "This roster has closed.");
  const [choices, rows, sterling] = await Promise.all([
    listEventTrackChoices(row.instructor.eventId),
    loadTrackRoster(row.instructor.eventId, row.choice),
    currentCheckStateForPerson(row.instructor.personId, now),
  ]);
  return {
    name: trackLabel(choices, row.choice),
    eventName: row.instructor.event.name,
    rows,
    sterlingWarning: sterlingIsCurrent(sterling) ? null : STERLING_TRACK_WARNING_MESSAGE,
  };
}

/**
 * What the instructor is teaching (#833): the class's own limits and, for each honor it teaches, what the honor is and
 * its requirement text. Catalog facts only, nothing about any person; the same assignment check as the roster.
 */
export async function getInstructorClassInfo(accountId: string, offeringId: string) {
  await loadAssignment(accountId, offeringId);
  const offering = await getPrisma().honorOffering.findUniqueOrThrow({
    where: { id: offeringId },
    select: {
      capacity: true,
      minimumAge: true,
      minimumClassLevel: true,
      requirementNote: true,
      prerequisites: { select: { honor: { select: { name: true } } } },
      honors: {
        ...offeringHonorsSelect,
        select: { honor: { select: { id: true, name: true, description: true, category: true, skillLevel: true } } },
      },
    },
  });
  return {
    capacity: offering.capacity,
    minimumAge: offering.minimumAge,
    minimumClassLevel: offering.minimumClassLevel ? anyClubClassLevelLabels[offering.minimumClassLevel] : null,
    requirementNote: offering.requirementNote,
    prerequisites: offering.prerequisites.map((row) => row.honor.name).sort((a, b) => a.localeCompare(b)),
    honors: await Promise.all(offering.honors.map(async ({ honor }) => ({ ...honor, requirements: await getHonorRequirements(honor.id) }))),
  };
}

export type InstructorClassInfo = Awaited<ReturnType<typeof getInstructorClassInfo>>;

export type InstructorMarkInput =
  | { action: BulkMarkAction }
  | { action: "SET"; enrollmentId: string; attended?: boolean; completed?: boolean };

export type InstructorMarkResult = {
  view: Omit<Extract<InstructorRosterView, { status: "OK" }>, "sterlingWarning">;
  changed: number;
  /** People skipped because their completion is already in the honor record (staff void it instead). */
  locked: number;
  writeBack: HonorsWeekendWriteBackResult | null;
};

/**
 * One-click or per-person marks on one of the instructor's own classes.
 * Order of checks: the class is theirs, the 14-day window is open. A Sterling
 * Volunteers check that isn't current never blocks a mark (#896). The marks, then Completed's honor-record
 * write (the existing write-back, in its own transaction after the marks
 * commit; a person it couldn't write stays marked and staff can run the
 * write-back), then the audit row, hold counts and ids only.
 */
export async function markInstructorClass(accountId: string, offeringId: string, input: InstructorMarkInput, now = new Date()): Promise<InstructorMarkResult> {
  const assignment = await loadAssignment(accountId, offeringId);
  if (!instructorMarksStarted(assignment.offering.event.startsAt, now)) {
    throw new HonorInstructorError("MARKS_NOT_OPEN", "Marks open when the event starts. You can already see your roster.");
  }
  if (!instructorMarksOpen(assignment.offering.event.endsAt, now)) {
    throw new HonorInstructorError("MARKS_CLOSED", `Marks closed ${INSTRUCTOR_EDIT_GRACE_DAYS} days after the event ended. Ask the conference office if something needs to change.`);
  }
  const prisma = getPrisma();
  const instructorId = assignment.instructor.id;
  const outcome = await prisma.$transaction(async (tx) => {
    // The write-back's own per-event lock, so "recorded" is read under the lock the write-back writes under. It also
    // serializes marks calls on a class. A staff write-back can hold it for a while: hence the write-back's timeouts.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`honors-weekend-write-back:${assignment.offering.eventId}`}))`;
    // Access can change while waiting for the lock: check the assignment again under it.
    const stillAssigned = await tx.honorInstructorClass.count({
      where: { offeringId, instructorId, instructor: { attendeeAccountId: accountId, acceptedAt: { not: null }, revokedAt: null } },
    });
    if (stillAssigned === 0) throw new HonorInstructorError("NOT_ASSIGNED", NOT_ASSIGNED_MESSAGE);
    const enrollments = await tx.honorEnrollment.findMany({ where: { offeringId, registration: ACTIVE_REGISTRATION }, select: rosterEnrollmentSelect });
    const rows = rosterRows(enrollments);
    const targets = input.action === "SET" ? rows.filter((row) => row.enrollmentId === input.enrollmentId) : rows;
    if (input.action === "SET" && targets.length === 0) throw new HonorInstructorError("ENROLLMENT_NOT_FOUND", "That person isn't in this class.");
    let changed = 0;
    let locked = 0;
    for (const row of targets) {
      const current = { attended: row.attended, completed: row.completed };
      const next = input.action === "SET"
        ? applyPersonMark(current, { ...(input.attended === undefined ? {} : { attended: input.attended }), ...(input.completed === undefined ? {} : { completed: input.completed }) })
        : applyBulkMark(input.action, current);
      if (markChangeIsLocked(row, next)) {
        if (input.action === "SET") throw new HonorInstructorError("MARK_LOCKED", "This completion is already in the member's honor record. Ask the conference office to void it if it was a mistake.");
        locked += 1;
        continue;
      }
      const hasMark = row.attended || row.completed;
      if (next === null) {
        const removed = await tx.honorEnrollmentMark.deleteMany({ where: { enrollmentId: row.enrollmentId } });
        if (removed.count > 0 && hasMark) changed += 1;
        continue;
      }
      if (next.attended === row.attended && next.completed === row.completed && hasMark) continue;
      await tx.honorEnrollmentMark.upsert({
        where: { enrollmentId: row.enrollmentId },
        create: { enrollmentId: row.enrollmentId, attended: next.attended, completed: next.completed, markedByInstructorId: instructorId },
        update: { attended: next.attended, completed: next.completed, markedByInstructorId: instructorId },
      });
      changed += 1;
    }
    await writeAuditLog({
      eventId: assignment.offering.eventId,
      action: "HONOR_CLASS_MARKS_UPDATED",
      entityType: "HonorOffering",
      entityId: offeringId,
      summary: input.action === "SET" ? "An instructor changed one person's class marks." : "An instructor used a one-click class mark.",
      metadata: {
        eventId: assignment.offering.eventId,
        offeringId,
        instructorId,
        actorAttendeeAccountId: accountId,
        action: input.action,
        changed,
        locked,
        ...(input.action === "SET" ? { enrollmentId: input.enrollmentId } : {}),
      },
    }, tx);
    return { changed, locked };
  }, WRITE_BACK_TRANSACTION).catch((error: unknown) => {
    // Waiting on a long write-back can outlast the transaction's own limits: a clean "try again", not a 500.
    if (typeof error === "object" && error !== null && "code" in error && ((error as { code: unknown }).code === "P2028" || (error as { code: unknown }).code === "P2034")) {
      throw new HonorInstructorError("TRY_AGAIN", "The honor records are being updated right now. Try again in a moment.");
    }
    throw error;
  });

  // Completed feeds the honor record: everyone in this class who is marked completed and not yet written.
  const afterMarks = await prisma.honorEnrollment.findMany({ where: { offeringId, registration: ACTIVE_REGISTRATION }, select: rosterEnrollmentSelect });
  const pending = rosterRows(afterMarks).filter((row) => row.completed && !row.recorded).map((row) => row.enrollmentId);
  const writeBack = pending.length > 0 ? await writeBackInstructorCompletions(assignment.offering.eventId, pending, accountId) : null;
  const finalEnrollments = writeBack
    ? await prisma.honorEnrollment.findMany({ where: { offeringId, registration: ACTIVE_REGISTRATION }, select: rosterEnrollmentSelect })
    : afterMarks;
  return {
    view: { status: "OK", header: classHeader(assignment, now), rows: rosterRows(finalEnrollments) },
    changed: outcome.changed,
    locked: outcome.locked,
    writeBack,
  };
}
