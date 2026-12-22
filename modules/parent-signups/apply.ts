import "server-only";

import { randomUUID } from "node:crypto";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { clubAttendeeClientId, type ClubRegistrationEditInput } from "@/modules/club-registrations/domain";
import {
  amendClubRegistration,
  ClubRegistrationError,
  getClubEventWorkspace,
  recordFromJson,
  requireClubEventForClub,
  saveClubRegistrationDraft,
  type ClubEventWorkspace,
  type ClubRegistrationActor,
} from "@/modules/club-registrations/repository";
import { openBirthDate } from "@/modules/club-rosters/birth-dates";
import { ageOn, clubYearFor } from "@/modules/club-rosters/domain";
import { addRosterMember, findRosterNameMatches, removeRosterMember, updateRosterMember } from "@/modules/club-rosters/repository";
import { getTeamSettings } from "@/modules/club-teams/settings-repository";
import { processQueuedMessageIdsAfterCommit } from "@/modules/communications/messaging-repository";
import { getRegistrationHonorsCatalog, loadOfferings, setClassSelections } from "@/modules/honors/enrollment-repository";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { classSessionKey, comparableAnswer, mergeClassChoices, sameChoices, withoutBlanks } from "@/modules/parent-signups/domain";
import { ParentSignupError } from "@/modules/parent-signups/errors";

/**
 * Puts an approved sign-up on the club's roster and registration, and takes it off again (#485). Every seat and charge
 * comes from the ordinary paths: the roster writes, the director's draft, and the director's amendment of a submitted
 * registration. Nothing here writes a registration row itself.
 */

export type ApplyOptions = {
  teamKey?: string;
  draftKey?: string;
  linkMemberId?: string;
  /** Conference staff overriding a director (#485). */
  conferenceOverride?: boolean;
};

export type SubmissionToApply = {
  eventId: string;
  organizationId: string;
  rosterMemberId: string | null;
  childFirstName: string;
  childLastName: string;
  sealedBirthDate: string | null;
  gender: "FEMALE" | "MALE" | null;
  invitationId: string | null;
  answers: unknown;
  classOfferingIds: string[];
  appliedClassOfferingIds: string[];
};

/** How the event's classes fall into sessions, for merging a parent's choices with what is there. */
export async function classSessionKeys(eventId: string) {
  const offerings = await loadOfferings(getPrisma(), eventId);
  const keys = new Map(offerings.map((offering) => [offering.id, classSessionKey(offering)]));
  return (id: string) => keys.get(id) ?? id;
}

/** The roster person a sign-up is about, and others with the same name the director may choose instead. */
export async function matchRosterMember(
  submission: Pick<SubmissionToApply, "organizationId" | "rosterMemberId" | "childFirstName" | "childLastName">,
  clubYear: string,
  birthDate: string,
) {
  if (submission.rosterMemberId) {
    const linked = await getPrisma().clubRosterMember.findFirst({
      where: { id: submission.rosterMemberId, organizationId: submission.organizationId, clubYear, status: { not: "REMOVED" } },
      select: { id: true },
    });
    if (linked) return { memberId: linked.id, sameName: [] as string[] };
  }
  const matches = await findRosterNameMatches(submission.organizationId, clubYear, submission.childFirstName, submission.childLastName, birthDate);
  const exact = matches.find((match) => match.exact);
  return { memberId: exact?.id ?? null, sameName: exact ? [] : matches.map((match) => match.id) };
}

export type Placement =
  | { kind: "REGISTRATION"; teamKey: string; teamName: string; attendeeId: string; responses: Record<string, unknown>; classOfferingIds: string[] }
  | { kind: "DRAFT"; draftKey: string; teamName: string; responses: Record<string, unknown>; classOfferingIds: string[] };

/** Where this roster person already is for the event: a submitted registration first, else a draft. */
export async function findPlacement(organizationId: string, eventId: string, memberId: string): Promise<Placement | null> {
  const registrations = await getPrisma().clubEventRegistration.findMany({
    where: { eventId, organizationId, registration: { status: { not: "CANCELLED" } } },
    select: { teamKey: true, teamName: true, registration: { select: { attendees: { select: { id: true, profileSnapshot: true, formResponses: true } } } } },
  });
  for (const row of registrations) {
    const attendee = row.registration.attendees.find((candidate) => recordFromJson(candidate.profileSnapshot).clubRosterMemberId === memberId);
    if (!attendee) continue;
    const picks = await getPrisma().honorEnrollment.findMany({ where: { registrationAttendeeId: attendee.id }, select: { offeringId: true } });
    return { kind: "REGISTRATION", teamKey: row.teamKey, teamName: row.teamName ?? "", attendeeId: attendee.id, responses: recordFromJson(attendee.formResponses), classOfferingIds: picks.map((pick) => pick.offeringId) };
  }
  const draft = await getPrisma().clubRegistrationDraft.findFirst({ where: { eventId, organizationId, selectedMemberIds: { has: memberId } } });
  if (!draft) return null;
  const clientId = clubAttendeeClientId(memberId);
  const picks = recordFromJson(draft.honorSelections)[clientId];
  return {
    kind: "DRAFT",
    draftKey: draft.draftKey,
    teamName: draft.teamName,
    responses: recordFromJson(recordFromJson(draft.attendeeResponses)[clientId]),
    classOfferingIds: Array.isArray(picks) ? picks.map(String) : [],
  };
}

type RegisteredWorkspace = ClubEventWorkspace & { registration: NonNullable<ClubEventWorkspace["registration"]> };

/** The director's amendment with everyone kept as registered, plus or minus one roster person. */
function amendmentInput(workspace: RegisteredWorkspace, change: { add?: string; remove?: string; responses?: Record<string, Record<string, unknown>> }): ClubRegistrationEditInput {
  const attendees = workspace.registration.attendees;
  const selected = attendees
    .filter((attendee) => !attendee.temporary && !attendee.offRoster && attendee.clubRosterMemberId)
    .map((attendee) => attendee.clubRosterMemberId!);
  return {
    clientRequestId: randomUUID(),
    expectedUpdatedAt: workspace.registration.updatedAt,
    selectedMemberIds: [...selected, ...(change.add ? [change.add] : [])].filter((memberId) => memberId !== change.remove),
    keptGuestIds: attendees.filter((attendee) => attendee.temporary && attendee.guestId).map((attendee) => attendee.guestId!),
    keptOffRosterAttendeeIds: attendees
      .filter((attendee) => attendee.offRoster && attendee.clubRosterMemberId !== change.remove)
      .map((attendee) => attendee.attendeeId),
    newGuests: [],
    attendeeResponses: change.responses ?? {},
    ...(workspace.registration.teamKey ? { teamKey: workspace.registration.teamKey } : {}),
  };
}

async function amend(organizationId: string, eventId: string, actor: ClubRegistrationActor, input: ClubRegistrationEditInput, override: boolean, now: Date) {
  const { pendingMessageIds } = await amendClubRegistration(organizationId, eventId, actor, input, now, override ? { conferenceOverride: true } : {});
  try {
    await processQueuedMessageIdsAfterCommit(pendingMessageIds);
  } catch (error) {
    logError("Parent sign-up registration notice processing failed after commit", error);
  }
}

async function registeredWorkspace(organizationId: string, eventId: string, teamKey: string, now: Date): Promise<RegisteredWorkspace> {
  const workspace = await getClubEventWorkspace(organizationId, eventId, now, { teamKey: teamKey || null });
  if (!workspace.registration) throw new ParentSignupError("NOT_POSSIBLE", "That team's registration could not be found. Refresh the page and choose again.");
  return workspace as RegisteredWorkspace;
}

function attendeeIdFor(workspace: RegisteredWorkspace, memberId: string) {
  const attendee = workspace.registration.attendees.find((candidate) => candidate.clubRosterMemberId === memberId);
  if (!attendee) throw new ParentSignupError("NOT_POSSIBLE", "The person wasn't added to the registration. Try again.");
  return attendee.attendeeId;
}

async function setClasses(organizationId: string, eventId: string, actor: ClubRegistrationActor, attendeeId: string, offeringIds: string[], now: Date) {
  await setClassSelections(organizationId, eventId, actor, { [attendeeId]: offeringIds }, now);
}

type Person = { memberId: string; firstName: string; lastName: string; age: number };

async function applyToRegistration(
  submission: SubmissionToApply,
  actor: ClubRegistrationActor,
  teamKey: string,
  person: Person,
  options: ApplyOptions,
  now: Date,
): Promise<string[]> {
  const { organizationId, eventId } = submission;
  const workspace = await registeredWorkspace(organizationId, eventId, teamKey, now);
  const answers = withoutBlanks(recordFromJson(submission.answers));
  const clientId = clubAttendeeClientId(person.memberId);
  const seated = workspace.registration.status === "SUBMITTED" || workspace.registration.status === "CONFIRMED";
  const classesUsable = seated && !workspace.teams.multiple;
  const attendee = workspace.registration.attendees.find((candidate) => candidate.clubRosterMemberId === person.memberId);
  const override = options.conferenceOverride === true;

  if (!attendee) {
    const prefill = workspace.roster.find((entry) => entry.memberId === person.memberId)?.prefillResponses ?? {};
    await amend(organizationId, eventId, actor, amendmentInput(workspace, { add: person.memberId, responses: { [clientId]: { ...prefill, ...answers } } }), override, now);
    if (!classesUsable || submission.classOfferingIds.length === 0) return [];
    const added = await registeredWorkspace(organizationId, eventId, teamKey, now);
    try {
      await setClasses(organizationId, eventId, actor, attendeeIdFor(added, person.memberId), submission.classOfferingIds, now);
    } catch (error) {
      // A full or unsuitable class leaves the sign-up waiting: the person comes off again.
      await amend(organizationId, eventId, actor, amendmentInput(added, { remove: person.memberId }), override, now);
      throw error;
    }
    return submission.classOfferingIds;
  }

  // Classes first: the class save is all or nothing, so a refusal leaves the registration as it was.
  const current = (await getPrisma().honorEnrollment.findMany({ where: { registrationAttendeeId: attendee.attendeeId }, select: { offeringId: true } })).map((row) => row.offeringId);
  const merged = mergeClassChoices(submission.classOfferingIds, current, submission.appliedClassOfferingIds, await classSessionKeys(eventId));
  const wantsClasses = classesUsable && !sameChoices(merged, current);
  if (wantsClasses) await setClasses(organizationId, eventId, actor, attendee.attendeeId, merged, now);

  const changed = attendee.firstName !== person.firstName
    || attendee.lastName !== person.lastName
    || attendee.ageOnEventDate !== person.age
    || Object.entries(answers).some(([key, value]) => comparableAnswer(attendee.responses[key]) !== comparableAnswer(value));
  if (changed) {
    try {
      await amend(organizationId, eventId, actor, amendmentInput(await registeredWorkspace(organizationId, eventId, teamKey, now), { responses: { [clientId]: { ...attendee.responses, ...answers } } }), override, now);
    } catch (error) {
      if (wantsClasses) await setClasses(organizationId, eventId, actor, attendee.attendeeId, current, now);
      throw error;
    }
  }
  return classesUsable ? submission.classOfferingIds : submission.appliedClassOfferingIds;
}

/** Writes one person into (or out of) a draft, retrying once when the director saved it at the same moment. */
async function changeDraft(
  organizationId: string,
  eventId: string,
  actor: ClubRegistrationActor,
  draftKey: string,
  change: (workspace: ClubEventWorkspace) => {
    selectedMemberIds: string[];
    attendeeResponses: Record<string, Record<string, unknown>>;
    honorSelections: Record<string, string[]>;
  },
  now: Date,
) {
  for (let attempt = 0; ; attempt += 1) {
    const workspace = await getClubEventWorkspace(organizationId, eventId, now, { draftKey: draftKey || null });
    const draft = workspace.draft;
    try {
      await saveClubRegistrationDraft(organizationId, eventId, actor, {
        ...change(workspace),
        guests: draft?.guests ?? [],
        responses: draft?.responses ?? { ...workspace.directory.prefillResponses },
        rosterAges: draft?.rosterAges ?? {},
        rosterAgeSaveOff: draft?.rosterAgeSaveOff ?? [],
        locationId: draft?.locationId ?? null,
        draftKey,
        teamName: draft?.teamName ?? "",
        baseRevision: draft?.revision ?? 0,
        saveId: randomUUID(),
      });
      return;
    } catch (error) {
      if (attempt === 0 && error instanceof ClubRegistrationError && error.code === "DRAFT_CONFLICT") continue;
      throw error;
    }
  }
}

async function applyToDraft(submission: SubmissionToApply, actor: ClubRegistrationActor, draftKey: string, memberId: string, now: Date): Promise<string[]> {
  const { organizationId, eventId } = submission;
  const clientId = clubAttendeeClientId(memberId);
  const sessionKeyOf = await classSessionKeys(eventId);
  await changeDraft(organizationId, eventId, actor, draftKey, (workspace) => {
    const draft = workspace.draft;
    const rosterIds = new Set(workspace.roster.map((entry) => entry.memberId));
    const prefill = workspace.roster.find((entry) => entry.memberId === memberId)?.prefillResponses ?? {};
    const selected = [...new Set([...(draft?.selectedMemberIds ?? []), memberId])].filter((id) => rosterIds.has(id));
    const picks = { ...(draft?.honorSelections ?? {}) };
    const merged = mergeClassChoices(submission.classOfferingIds, picks[clientId] ?? [], submission.appliedClassOfferingIds, sessionKeyOf);
    if (merged.length > 0) picks[clientId] = merged;
    else delete picks[clientId];
    return {
      selectedMemberIds: selected,
      attendeeResponses: {
        ...(draft?.attendeeResponses ?? {}),
        [clientId]: { ...prefill, ...(draft?.attendeeResponses[clientId] ?? {}), ...withoutBlanks(recordFromJson(submission.answers)) },
      },
      honorSelections: picks,
    };
  }, now);
  return submission.classOfferingIds;
}

async function assertDraftClassesOpen(submission: SubmissionToApply) {
  const added = submission.classOfferingIds.filter((id) => !submission.appliedClassOfferingIds.includes(id));
  if (added.length === 0) return;
  const catalog = await getRegistrationHonorsCatalog(submission.organizationId, submission.eventId);
  for (const id of added) {
    const offering = catalog.offerings.find((candidate) => candidate.id === id);
    if (!offering) throw new ParentSignupError("NOT_POSSIBLE", "A class on this sign-up is no longer offered. Decline it or ask the parent to change the class.");
    if (offering.seatsTaken >= offering.capacity) throw new ParentSignupError("NOT_POSSIBLE", `${offering.honorName} is full. Ask the parent to choose another class.`);
  }
}

/**
 * An invitation's sign-up holds no roster value: the name, gender and birth date are the roster's. The parent's birth
 * date counts only while the roster still has none.
 */
async function withRosterIdentity(raw: SubmissionToApply, clubYear: string) {
  const member = await getPrisma().clubRosterMember.findFirst({
    where: { id: raw.rosterMemberId ?? "", organizationId: raw.organizationId, clubYear, status: { not: "REMOVED" } },
    select: { gender: true, sealedBirthDate: true, person: { select: { firstName: true, lastName: true } } },
  });
  const sealed = member?.sealedBirthDate ?? raw.sealedBirthDate;
  if (!member?.person || !sealed) throw new ParentSignupError("NOT_POSSIBLE", "This child is no longer on your roster with what the sign-up needs. Decline it and send a new invitation.");
  return {
    submission: { ...raw, childFirstName: member.person.firstName, childLastName: member.person.lastName, gender: member.gender },
    birthDate: openBirthDate(sealed),
  };
}

/**
 * Approves a sign-up: creates or updates the roster person, then adds them to the club's registration or draft. When
 * the registration step is refused the roster is put back and the error is thrown, so the sign-up stays waiting.
 */
export async function applySubmission(raw: SubmissionToApply, actor: ClubRegistrationActor, options: ApplyOptions, now = new Date()) {
  const { organizationId, eventId } = raw;
  const event = await requireClubEventForClub(organizationId, eventId);
  const clubYear = clubYearFor(event.startsAt);
  const { submission, birthDate } = raw.invitationId
    ? await withRosterIdentity(raw, clubYear)
    : { submission: raw, birthDate: openBirthDate(raw.sealedBirthDate!) };
  const settings = await getTeamSettings(eventId);
  const multiple = settings?.allowMultipleTeams === true;

  const match = await matchRosterMember(submission, clubYear, birthDate);
  let memberId = match.memberId ?? (options.linkMemberId && match.sameName.includes(options.linkMemberId) ? options.linkMemberId : null);
  if (options.linkMemberId && memberId !== options.linkMemberId) {
    throw new ParentSignupError("STALE", "That roster person can't be linked any more. Reload the page.");
  }

  // Decide where the person goes, and refuse a closed window, before anything is written.
  const placement = memberId ? await findPlacement(organizationId, eventId, memberId) : null;
  let target: { kind: "REGISTRATION"; teamKey: string } | { kind: "DRAFT"; draftKey: string };
  if (placement) {
    target = placement.kind === "REGISTRATION" ? { kind: "REGISTRATION", teamKey: placement.teamKey } : { kind: "DRAFT", draftKey: placement.draftKey };
  } else if (multiple) {
    if (options.teamKey) target = { kind: "REGISTRATION", teamKey: options.teamKey };
    else if (options.draftKey && await getPrisma().clubRegistrationDraft.findUnique({ where: { eventId_organizationId_draftKey: { eventId, organizationId, draftKey: options.draftKey } }, select: { id: true } })) {
      target = { kind: "DRAFT", draftKey: options.draftKey };
    } else throw new ParentSignupError("NOT_POSSIBLE", "Choose a team for this person. Start the team on the event page first if you haven't.");
  } else {
    const registered = await getPrisma().clubEventRegistration.findUnique({
      where: { eventId_organizationId_teamKey: { eventId, organizationId, teamKey: "" } },
      select: { registration: { select: { status: true } } },
    });
    if (registered?.registration.status === "CANCELLED") {
      throw new ParentSignupError("NOT_POSSIBLE", "Your club's registration for this event was cancelled. Contact the event office.");
    }
    target = registered ? { kind: "REGISTRATION", teamKey: "" } : { kind: "DRAFT", draftKey: "" };
  }
  const workspace = await getClubEventWorkspace(organizationId, eventId, now, target.kind === "REGISTRATION" ? { teamKey: target.teamKey || null } : { draftKey: target.draftKey || null });
  if (target.kind === "REGISTRATION") {
    if (!workspace.registration) throw new ParentSignupError("NOT_POSSIBLE", "That team's registration could not be found. Reload the page.");
    if (!workspace.event.edit.open) throw new ParentSignupError("NOT_POSSIBLE", workspace.event.edit.message);
  } else {
    if (workspace.problem) throw new ParentSignupError("NOT_POSSIBLE", workspace.problem);
    if (workspace.event.phase !== "OPEN") throw new ParentSignupError("NOT_POSSIBLE", "Registration for this event isn't open, so this can't be approved yet.");
    await assertDraftClassesOpen(submission);
  }

  // Roster.
  let revert: (() => Promise<unknown>) | null = null;
  const rosterActor = "accountId" in actor ? actor : { userId: actor.userId, ...(actor.actAsId ? { actAsId: actor.actAsId } : {}) };
  if (!memberId) {
    if (!submission.gender) throw new ParentSignupError("NOT_POSSIBLE", "This sign-up has no gender for a new person. Ask the parent to send it again.");
    const added = await addRosterMember(organizationId, clubYear, {
      firstName: submission.childFirstName,
      lastName: submission.childLastName,
      birthDate,
      attendeeType: "YOUTH",
      role: "Pathfinder",
      classLevel: null,
      gender: submission.gender,
    }, rosterActor, { now });
    memberId = added.memberId;
    revert = () => removeRosterMember(organizationId, added.memberId, rosterActor, now);
  } else {
    const member = await getPrisma().clubRosterMember.findUniqueOrThrow({
      where: { id: memberId },
      select: { status: true, gender: true, sealedBirthDate: true, person: { select: { firstName: true, lastName: true } } },
    });
    const previousBirthDate = member.sealedBirthDate ? openBirthDate(member.sealedBirthDate) : null;
    const update = {
      ...(member.person?.firstName !== submission.childFirstName ? { firstName: submission.childFirstName } : {}),
      ...(member.person?.lastName !== submission.childLastName ? { lastName: submission.childLastName } : {}),
      ...(previousBirthDate !== birthDate ? { birthDate } : {}),
      ...(submission.gender && member.gender !== submission.gender ? { gender: submission.gender } : {}),
      ...(member.status !== "ACTIVE" ? { status: "ACTIVE" as const } : {}),
    };
    if (Object.keys(update).length > 0) {
      await updateRosterMember(organizationId, memberId, update, rosterActor, now);
      const id = memberId;
      revert = async () => {
        // A birth date that was only filled in by this approval comes off again.
        if ("birthDate" in update && !previousBirthDate) await getPrisma().clubRosterMember.update({ where: { id }, data: { sealedBirthDate: null } });
        await updateRosterMember(organizationId, id, {
        ...("firstName" in update && member.person ? { firstName: member.person.firstName } : {}),
        ...("lastName" in update && member.person ? { lastName: member.person.lastName } : {}),
        ...("birthDate" in update && previousBirthDate ? { birthDate: previousBirthDate } : {}),
        ...("gender" in update && member.gender ? { gender: member.gender } : {}),
        ...("status" in update ? { status: "INACTIVE" as const } : {}),
        }, rosterActor, now);
      };
    }
  }

  const eventDate = calendarDateInEventTimeZone(event.startsAt, event.timezone);
  const person = { memberId, firstName: submission.childFirstName, lastName: submission.childLastName, age: ageOn(birthDate, settings?.ageAsOf ?? eventDate) ?? 0 };
  try {
    const appliedClassOfferingIds = target.kind === "REGISTRATION"
      ? await applyToRegistration(submission, actor, target.teamKey, person, options, now)
      : await applyToDraft(submission, actor, target.draftKey, memberId, now);
    return { memberId, appliedClassOfferingIds, added: placement === null };
  } catch (error) {
    if (revert) {
      try {
        await revert();
      } catch (revertError) {
        logError("A refused parent sign-up approval could not put the roster back.", revertError, { organizationId, eventId });
      }
    }
    throw error;
  }
}

/** Takes a person off the event again (a conference override): the same amendment and draft paths, roster kept. */
export async function removeFromEvent(organizationId: string, eventId: string, memberId: string, actor: ClubRegistrationActor, override: boolean, now = new Date()) {
  for (let found = await findPlacement(organizationId, eventId, memberId); found; found = await findPlacement(organizationId, eventId, memberId)) {
    if (found.kind === "REGISTRATION") {
      const workspace = await registeredWorkspace(organizationId, eventId, found.teamKey, now);
      if (workspace.registration.attendees.length <= 1) {
        throw new ParentSignupError("NOT_POSSIBLE", "This is the only person on the registration. Cancel the registration instead.");
      }
      await amend(organizationId, eventId, actor, amendmentInput(workspace, { remove: memberId }), override, now);
    } else {
      const clientId = clubAttendeeClientId(memberId);
      await changeDraft(organizationId, eventId, actor, found.draftKey, (workspace) => {
        const rosterIds = new Set(workspace.roster.map((entry) => entry.memberId));
        const picks = { ...(workspace.draft?.honorSelections ?? {}) };
        delete picks[clientId];
        const answers = { ...(workspace.draft?.attendeeResponses ?? {}) };
        delete answers[clientId];
        return {
          selectedMemberIds: (workspace.draft?.selectedMemberIds ?? []).filter((id) => id !== memberId && rosterIds.has(id)),
          attendeeResponses: answers,
          honorSelections: picks,
        };
      }, now);
    }
  }
}

/** Contact answers (no price, no approval) written straight onto the person's existing answers. */
export async function applyContactAnswers(organizationId: string, eventId: string, memberId: string, answers: Record<string, unknown>) {
  const supplied = withoutBlanks(answers);
  if (Object.keys(supplied).length === 0) return;
  const placement = await findPlacement(organizationId, eventId, memberId);
  if (!placement) return;
  if (placement.kind === "REGISTRATION") {
    await getPrisma().registrationAttendee.update({
      where: { id: placement.attendeeId },
      data: { formResponses: { ...placement.responses, ...supplied } as object },
    });
    return;
  }
  const draft = await getPrisma().clubRegistrationDraft.findUniqueOrThrow({
    where: { eventId_organizationId_draftKey: { eventId, organizationId, draftKey: placement.draftKey } },
    select: { attendeeResponses: true, revision: true },
  });
  const all = recordFromJson(draft.attendeeResponses);
  const clientId = clubAttendeeClientId(memberId);
  await getPrisma().clubRegistrationDraft.updateMany({
    where: { eventId, organizationId, draftKey: placement.draftKey, revision: draft.revision },
    data: { attendeeResponses: { ...all, [clientId]: { ...placement.responses, ...supplied } } as object, revision: { increment: 1 } },
  });
}
