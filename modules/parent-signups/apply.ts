import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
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
import { loadOfferings, setClassSelections } from "@/modules/honors/enrollment-repository";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { classProblems } from "@/modules/parent-signups/class-rules";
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
  /** Classes the director confirms the child meets, and classes to leave out of this approval. */
  confirmClassIds?: string[];
  skipClassIds?: string[];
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
  | { kind: "DRAFT"; draftKey: string; teamName: string; locationId: string | null; responses: Record<string, unknown>; classOfferingIds: string[] };

/**
 * Where these roster people already are for the event: a submitted registration first, else a draft. Read once for
 * everyone asked about. A draft keeps answers under the roster member id and class picks under "member:<id>".
 */
export async function loadPlacements(eventId: string, organizationIds: string[], memberIds: string[]) {
  const found = new Map<string, Placement>();
  const key = (organizationId: string, memberId: string) => `${organizationId}:${memberId}`;
  if (memberIds.length > 0) {
    const wanted = new Set(memberIds);
    const [registrations, drafts] = await Promise.all([
      getPrisma().clubEventRegistration.findMany({
        where: { eventId, organizationId: { in: organizationIds }, registration: { status: { not: "CANCELLED" } } },
        select: { organizationId: true, teamKey: true, teamName: true, registration: { select: { attendees: { select: { id: true, profileSnapshot: true, formResponses: true } } } } },
      }),
      getPrisma().clubRegistrationDraft.findMany({ where: { eventId, organizationId: { in: organizationIds } } }),
    ]);
    const seated = registrations.flatMap((row) => row.registration.attendees.flatMap((attendee) => {
      const memberId = recordFromJson(attendee.profileSnapshot).clubRosterMemberId;
      return typeof memberId === "string" && wanted.has(memberId) ? [{ row, attendee, memberId }] : [];
    }));
    const picks = seated.length > 0
      ? await getPrisma().honorEnrollment.findMany({ where: { registrationAttendeeId: { in: seated.map((entry) => entry.attendee.id) } }, select: { registrationAttendeeId: true, offeringId: true } })
      : [];
    for (const { row, attendee, memberId } of seated) {
      found.set(key(row.organizationId, memberId), {
        kind: "REGISTRATION", teamKey: row.teamKey, teamName: row.teamName ?? "", attendeeId: attendee.id, responses: recordFromJson(attendee.formResponses),
        classOfferingIds: picks.filter((pick) => pick.registrationAttendeeId === attendee.id).map((pick) => pick.offeringId),
      });
    }
    for (const draft of drafts) {
      for (const memberId of draft.selectedMemberIds) {
        if (!wanted.has(memberId) || found.has(key(draft.organizationId, memberId))) continue;
        const chosen = recordFromJson(draft.honorSelections)[clubAttendeeClientId(memberId)];
        found.set(key(draft.organizationId, memberId), {
          kind: "DRAFT",
          draftKey: draft.draftKey,
          teamName: draft.teamName,
          locationId: draft.locationId,
          responses: recordFromJson(recordFromJson(draft.attendeeResponses)[memberId]),
          classOfferingIds: Array.isArray(chosen) ? chosen.map(String) : [],
        });
      }
    }
  }
  return (organizationId: string, memberId: string) => found.get(key(organizationId, memberId)) ?? null;
}

export async function findPlacement(organizationId: string, eventId: string, memberId: string): Promise<Placement | null> {
  return (await loadPlacements(eventId, [organizationId], [memberId]))(organizationId, memberId);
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

/** `from` is what the person held when this approval read it, so a class chosen since is never replaced. */
async function setClasses(organizationId: string, eventId: string, actor: ClubRegistrationActor, attendeeId: string, from: string[], offeringIds: string[], now: Date, confirmed: string[] = []) {
  await setClassSelections(organizationId, eventId, actor, { [attendeeId]: offeringIds }, now, { confirmations: { [attendeeId]: confirmed } }, { [attendeeId]: from });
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
      await setClasses(organizationId, eventId, actor, attendeeIdFor(added, person.memberId), [], submission.classOfferingIds, now, options.confirmClassIds);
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
  if (wantsClasses) await setClasses(organizationId, eventId, actor, attendee.attendeeId, current, merged, now, options.confirmClassIds);

  const changed = attendee.firstName !== person.firstName
    || attendee.lastName !== person.lastName
    || attendee.ageOnEventDate !== person.age
    || Object.entries(answers).some(([key, value]) => comparableAnswer(attendee.responses[key]) !== comparableAnswer(value));
  if (changed) {
    try {
      await amend(organizationId, eventId, actor, amendmentInput(await registeredWorkspace(organizationId, eventId, teamKey, now), { responses: { [clientId]: { ...attendee.responses, ...answers } } }), override, now);
    } catch (error) {
      if (wantsClasses) {
        try {
          await setClasses(organizationId, eventId, actor, attendee.attendeeId, merged, current, now, current);
        } catch (undoError) {
          logError("A refused parent sign-up approval could not put the classes back.", undoError, { organizationId, eventId });
        }
      }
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
        // The draft keeps a roster person's answers under their member id (only class picks use "member:<id>").
        [memberId]: { ...prefill, ...(draft?.attendeeResponses[memberId] ?? {}), ...withoutBlanks(recordFromJson(submission.answers)) },
      },
      honorSelections: picks,
    };
  }, now);
  return submission.classOfferingIds;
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
  const identified = raw.invitationId
    ? await withRosterIdentity(raw, clubYear)
    : { submission: raw, birthDate: openBirthDate(raw.sealedBirthDate!) };
  const { birthDate } = identified;
  // A class left out of this approval: what the child already has in that session stays as it is.
  const skipped = new Set(options.skipClassIds ?? []);
  const sessionKeyOf = await classSessionKeys(eventId);
  const clashes = (a: string, b: string) => {
    const [first, second] = [sessionKeyOf(a), sessionKeyOf(b)];
    return first === second || first === "ALL" || second === "ALL";
  };
  const chosen = identified.submission.classOfferingIds.filter((id) => !skipped.has(id));
  const keptApplied = identified.submission.appliedClassOfferingIds.filter((id) => (
    [...skipped].some((other) => clashes(id, other)) && !chosen.some((other) => other !== id && clashes(id, other))
  ));
  const submission = {
    ...identified.submission,
    classOfferingIds: chosen,
    appliedClassOfferingIds: identified.submission.appliedClassOfferingIds.filter((id) => !keptApplied.includes(id)),
  };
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
  }

  const eventDate = calendarDateInEventTimeZone(event.startsAt, event.timezone);
  const age = ageOn(birthDate, settings?.ageAsOf ?? eventDate) ?? 0;
  // Every class rule, before the first write.
  const seated = workspace.registration?.status === "SUBMITTED" || workspace.registration?.status === "CONFIRMED";
  if (!multiple && (target.kind === "DRAFT" || seated)) {
    const current = placement?.classOfferingIds ?? [];
    const wanted = mergeClassChoices(submission.classOfferingIds, current, submission.appliedClassOfferingIds, sessionKeyOf);
    const problems = await classProblems({
      organizationId,
      eventId,
      memberId,
      ageOnEventDate: age,
      wanted,
      current,
      target: target.kind === "REGISTRATION"
        ? { kind: "REGISTRATION", attendeeId: placement?.kind === "REGISTRATION" ? placement.attendeeId : null }
        : { kind: "DRAFT", locationId: placement?.kind === "DRAFT" ? placement.locationId : workspace.draft?.locationId ?? null },
      confirmed: new Set(options.confirmClassIds ?? []),
      now,
    });
    if (problems.length > 0) {
      throw new ParentSignupError("CLASS_RULE", problems.map((entry) => entry.message).join(" "), [], problems);
    }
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
      select: { status: true, gender: true, sealedBirthDate: true, reportedAge: true, person: { select: { firstName: true, lastName: true } } },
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
        // A birth date that was only filled in by this approval comes off again, and the reported age it replaced returns.
        if ("birthDate" in update && !previousBirthDate) await getPrisma().clubRosterMember.update({ where: { id }, data: { sealedBirthDate: null, reportedAge: member.reportedAge } });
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

  const person = { memberId, firstName: submission.childFirstName, lastName: submission.childLastName, age };
  try {
    const appliedClassOfferingIds = target.kind === "REGISTRATION"
      ? await applyToRegistration(submission, actor, target.teamKey, person, options, now)
      : await applyToDraft(submission, actor, target.draftKey, memberId, now);
    // An earlier class that stays in place of one left out is still this sign-up's, or a later approval would drop it.
    const stillHeld = keptApplied.filter((id) => placement?.classOfferingIds.includes(id));
    return {
      memberId,
      appliedClassOfferingIds: [...new Set([...appliedClassOfferingIds, ...stillHeld])],
      classOfferingIds: [...new Set([...submission.classOfferingIds, ...stillHeld])],
      leftOutClassOfferingIds: raw.classOfferingIds.filter((id) => skipped.has(id)),
      added: placement === null,
    };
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
        delete answers[memberId];
        return {
          selectedMemberIds: (workspace.draft?.selectedMemberIds ?? []).filter((id) => id !== memberId && rosterIds.has(id)),
          attendeeResponses: answers,
          honorSelections: picks,
        };
      }, now);
    }
  }
}

const DRAFT_WRITE_ATTEMPTS = 5;

/** Contact answers (no price, no approval) written straight onto the person's existing answers. */
export async function applyContactAnswers(organizationId: string, eventId: string, memberId: string, answers: Record<string, unknown>) {
  const supplied = withoutBlanks(answers);
  if (Object.keys(supplied).length === 0) return;
  // Each try looks the person up again: a draft can be submitted, or the person taken off it, in between.
  let lostWrite = false;
  for (let attempt = 0; attempt < DRAFT_WRITE_ATTEMPTS; attempt += 1) {
    const placement = await findPlacement(organizationId, eventId, memberId);
    if (!placement) return;
    if (placement.kind === "REGISTRATION") {
      await getPrisma().$transaction(async (tx) => {
        // The registration row is locked so another edit of these answers waits, then they are read again and merged.
        const [locked] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT r."id" FROM "Registration" r JOIN "RegistrationAttendee" a ON a."registrationId" = r."id" WHERE a."id" = ${placement.attendeeId} FOR UPDATE OF r`);
        if (!locked) return;
        const attendee = await tx.registrationAttendee.findUniqueOrThrow({ where: { id: placement.attendeeId }, select: { formResponses: true } });
        await tx.registrationAttendee.update({
          where: { id: placement.attendeeId },
          data: { formResponses: { ...recordFromJson(attendee.formResponses), ...supplied } as object },
        });
        await tx.registration.update({ where: { id: locked.id }, data: { updatedAt: new Date() } });
      });
      return;
    }
    // A draft has a revision number instead: a save that lands in between is read again and merged.
    const draft = await getPrisma().clubRegistrationDraft.findUnique({
      where: { eventId_organizationId_draftKey: { eventId, organizationId, draftKey: placement.draftKey } },
      select: { selectedMemberIds: true, attendeeResponses: true, revision: true },
    });
    // Nothing is written for someone who is no longer on the draft.
    if (!draft || !draft.selectedMemberIds.includes(memberId)) continue;
    const all = recordFromJson(draft.attendeeResponses);
    const written = await getPrisma().clubRegistrationDraft.updateMany({
      where: { eventId, organizationId, draftKey: placement.draftKey, revision: draft.revision },
      data: { attendeeResponses: { ...all, [memberId]: { ...recordFromJson(all[memberId]), ...supplied } } as object, revision: { increment: 1 } },
    });
    if (written.count > 0) return;
    lostWrite = true;
  }
  if (!lostWrite) return;
  throw new ParentSignupError("STALE", "The club's saved registration changed at the same time. Reload the page and save again.");
}
