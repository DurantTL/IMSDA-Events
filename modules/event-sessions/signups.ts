import "server-only";

import type { Prisma } from "@prisma/client";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { isArchivedReadOnly } from "@/modules/events/archived-read-only";
import { activeRegistrationStatuses } from "@/modules/events/lifecycle";
import { EVENT_SESSIONS_MODULE_KEY, feeText, whenText } from "@/modules/event-sessions/domain";
import { holdRegistration, reconcileSessionFees, retrying } from "@/modules/event-sessions/fees";
import { EventSessionError, lockSession } from "@/modules/event-sessions/repository";
import {
  overlaps,
  signupProblem,
  signupProblemLabels,
  signupProblemMessages,
  typeAllowed,
  type HeldSignup,
  type RegistrantSessionView,
  type Roster,
} from "@/modules/event-sessions/signup-domain";
import { localToInstant } from "@/modules/online-sessions/domain";
import { listMergedRecordIds, resolveCanonicalPersonIds } from "@/modules/people/person-merge-repository";
import { publicAttendeeName } from "@/modules/public-access/domain";

/**
 * Session sign-up (#207). Every add locks, in this order: the registration row, the attendee row, the person (an advisory
 * lock, so the overlap check can't be raced from another registration) and the session row (so capacity can't). Database
 * triggers remove sign-ups when a registration stops being active or a row gets another person. Audit entries hold ids only.
 * A sign-up keeps the fee it was made at, and every change brings the registration's fee lines up to date (#2428, `fees.ts`).
 */

export type RegistrantSessionAccess = { registrationId: string; eventId: string };

type Tx = Prisma.TransactionClient;
const active = new Set<string>(activeRegistrationStatuses);

const attendeeSelect = {
  id: true,
  personId: true,
  attendeeTypeDefinitionId: true,
  profileSnapshot: true,
  person: { select: { firstName: true, lastName: true, anonymizedAt: true } },
} as const;

/** An anonymized person's old name stays in the row's snapshot, so it is never read for them. */
const nameOf = (row: { profileSnapshot: unknown; person: { firstName: string; lastName: string; anonymizedAt: Date | null } }) =>
  row.person.anonymizedAt ? formatPersonName(row.person) : publicAttendeeName(row.profileSnapshot, row.person);

const occurrenceInclude = { session: { include: { attendeeTypes: { select: { attendeeTypeId: true } } } } } as const;
type OccurrenceRow = Prisma.EventSessionOccurrenceGetPayload<{ include: typeof occurrenceInclude }>;

const target = (row: OccurrenceRow) => ({
  id: row.id,
  startsAt: row.startsAtLocal,
  endsAt: row.endsAtLocal,
  cancelled: row.cancelledAt !== null || row.session.cancelledAt !== null,
  capacity: row.capacity,
  attendeeTypeIds: row.session.attendeeTypes.map((type) => type.attendeeTypeId),
});

const held = (row: { occurrenceId: string; occurrence: { startsAtLocal: string; endsAtLocal: string; cancelledAt: Date | null; session: { cancelledAt: Date | null } } }): HeldSignup => ({
  occurrenceId: row.occurrenceId,
  startsAt: row.occurrence.startsAtLocal,
  endsAt: row.occurrence.endsAtLocal,
  cancelled: row.occurrence.cancelledAt !== null || row.occurrence.session.cancelledAt !== null,
});

const heldSelect = { occurrenceId: true, occurrence: { select: { startsAtLocal: true, endsAtLocal: true, cancelledAt: true, session: { select: { cancelledAt: true } } } } } as const;

/** Every sign-up in the event grouped by the person behind it, so merged records and second registrations count. */
async function heldByPerson(eventId: string, personIds: string[]) {
  const signups = await getPrisma().eventSessionSignup.findMany({
    where: { eventId },
    select: { ...heldSelect, id: true, attendeeId: true, createdAt: true, createdByUserId: true, feeCents: true, attendee: { select: { personId: true } } },
  });
  const canonical = await resolveCanonicalPersonIds([...personIds, ...signups.map((row) => row.attendee.personId)]);
  const groups = new Map<string, HeldSignup[]>();
  for (const signup of signups) {
    const key = canonical.get(signup.attendee.personId)!;
    groups.set(key, [...(groups.get(key) ?? []), held(signup)]);
  }
  return { signups, of: (personId: string) => groups.get(canonical.get(personId)!) ?? [] };
}

function started(startsAtLocal: string, timeZone: string, now: Date) {
  const instant = localToInstant(startsAtLocal, timeZone);
  return instant !== null && instant.getTime() <= now.getTime();
}

/**
 * Whether this registrant has anything to do with session sign-up: the module on, a published event, and an active
 * registration that isn't a club's. `open` says whether sign-up is open; an archived event is view-only.
 */
async function registrantContext(access: RegistrantSessionAccess) {
  const prisma = getPrisma();
  if (!(await isModuleEnabled(access.eventId, EVENT_SESSIONS_MODULE_KEY))) return null;
  const registration = await prisma.registration.findFirst({
    where: { id: access.registrationId, eventId: access.eventId },
    select: {
      status: true,
      clubRegistration: { select: { id: true } },
      event: { select: { isPublished: true, archivedAt: true, isBillingContainer: true, timezone: true, eventSessionSignupSetting: { select: { isOpen: true } } } },
    },
  });
  if (!registration || registration.clubRegistration || !active.has(registration.status)) return null;
  const { event } = registration;
  if (!event.isPublished) return null;
  return { timeZone: event.timezone, open: event.eventSessionSignupSetting?.isOpen ?? false, readOnly: isArchivedReadOnly(event) };
}

async function requireRegistrantWrite(access: RegistrantSessionAccess) {
  const context = await registrantContext(access);
  if (!context?.open) throw new EventSessionError("SIGNUP_CLOSED", "Session sign-up isn't open for this registration.");
  if (context.readOnly) throw new EventSessionError("ARCHIVED", "This event is archived, so sign-ups can't be changed.");
  return context;
}

/**
 * What the private page shows, or null when there is nothing to show. Sessions staff hid are never offered. A sign-up
 * this registration already holds is always listed (a hidden one by its time only), also after sign-up closes.
 */
export async function getRegistrantSessionView(access: RegistrantSessionAccess, now = new Date()): Promise<RegistrantSessionView | null> {
  const context = await registrantContext(access);
  if (!context) return null;
  const prisma = getPrisma();
  const attendees = await prisma.registrationAttendee.findMany({ where: { registrationId: access.registrationId, eventId: access.eventId }, orderBy: [{ position: "asc" }, { id: "asc" }], select: attendeeSelect });
  // Only these people's own sign-ups are read, under every record merged into them; everyone else is just a number.
  const records = await Promise.all(attendees.map((row) => listMergedRecordIds(row.personId)));
  const [signups, counts, occurrences] = await Promise.all([
    prisma.eventSessionSignup.findMany({ where: { eventId: access.eventId, attendee: { personId: { in: records.flat() } } }, select: { ...heldSelect, attendeeId: true, feeCents: true, attendee: { select: { personId: true } } } }),
    prisma.eventSessionSignup.groupBy({ by: ["occurrenceId"], where: { eventId: access.eventId }, _count: { _all: true } }),
    prisma.eventSessionOccurrence.findMany({ where: { eventId: access.eventId }, orderBy: [{ startsAtLocal: "asc" }, { id: "asc" }], include: occurrenceInclude }),
  ]);
  const taken = new Map(counts.map((row) => [row.occurrenceId, row._count._all]));
  const readOnly = context.readOnly || !context.open;
  const ownAttendees = new Set(attendees.map((row) => row.id));
  const ownKeys = new Set(signups.map((row) => `${row.attendeeId}:${row.occurrenceId}`));
  const mine = new Set(signups.filter((row) => ownAttendees.has(row.attendeeId)).map((row) => row.occurrenceId));
  const listed = occurrences.filter((row) => (
    row.session.isVisible
      ? mine.has(row.id) || (context.open && !target(row).cancelled)
      : mine.has(row.id) && !target(row).cancelled
  ));
  if (listed.length === 0) return null;
  const times = listed.map((row) => {
    const hidden = !row.session.isVisible;
    return {
      id: row.id,
      hidden,
      title: hidden ? "Reserved time" : row.session.title,
      instructions: hidden ? "" : row.session.instructions,
      when: whenText({ startsAt: row.startsAtLocal, endsAt: row.endsAtLocal }, context.timeZone),
      location: hidden ? "" : row.locationText,
      leader: hidden ? "" : row.leaderName,
      spotsLeft: hidden || row.capacity === null ? null : Math.max(row.capacity - (taken.get(row.id) ?? 0), 0),
      cancelled: target(row).cancelled,
      feeCents: hidden ? 0 : row.session.feeCents,
      started: started(row.startsAtLocal, context.timeZone, now),
    };
  });
  return {
    readOnly,
    times,
    people: attendees.map((attendee, index) => {
      const signedUp = listed.filter((row) => ownKeys.has(`${attendee.id}:${row.id}`)).map((row) => row.id);
      const theirs = signups.filter((row) => records[index]!.includes(row.attendee.personId)).map(held);
      const person = { attendeeTypeId: attendee.attendeeTypeDefinitionId, held: theirs };
      const unavailable: Record<string, string> = {};
      for (const row of listed) {
        if (readOnly || !row.session.isVisible || signedUp.includes(row.id)) continue;
        const problem = signupProblem(target(row), person, taken.get(row.id) ?? 0);
        if (problem) unavailable[row.id] = signupProblemLabels[problem];
        else if (started(row.startsAtLocal, context.timeZone, now)) unavailable[row.id] = "already started";
      }
      const fees = Object.fromEntries(signups.flatMap((row) => (row.attendeeId === attendee.id && row.feeCents > 0 ? [[row.occurrenceId, row.feeCents]] : [])));
      return { attendeeId: attendee.id, name: nameOf(attendee), signedUp, unavailable, fees };
    }),
  };
}

async function lockRegistration(tx: Tx, eventId: string, registrationId: string) {
  await holdRegistration(tx, eventId, registrationId);
  const registration = await tx.registration.findFirst({ where: { id: registrationId, eventId }, select: { status: true, event: { select: { timezone: true, archivedAt: true, isBillingContainer: true } } } });
  if (!registration) throw new EventSessionError("NOT_FOUND", "That registration no longer exists.");
  if (!active.has(registration.status)) throw new EventSessionError("REGISTRATION_INACTIVE", "Only a submitted or confirmed registration can change sign-ups.");
  if (isArchivedReadOnly(registration.event)) throw new EventSessionError("ARCHIVED", "This event is archived, so sign-ups can't be changed.");
  return registration;
}

type AddInput = {
  eventId: string;
  registrationId: string;
  attendeeId: string;
  occurrenceId: string;
  /** Null for the registrant, who also can't pick a hidden session or a time that has started. */
  actorUserId: string | null;
  now: Date;
  /** The fee the registrant was shown. A different one now is refused, so nobody is charged a fee they never saw. */
  expectedFeeCents?: number;
};

async function addSignup({ eventId, registrationId, attendeeId, occurrenceId, actorUserId, now, expectedFeeCents }: AddInput) {
  await retrying(async (tx) => {
    const registration = await lockRegistration(tx, eventId, registrationId);
    // The same for a substitution or transfer of this row.
    await tx.$executeRaw`UPDATE "RegistrationAttendee" SET "updatedAt" = "updatedAt" WHERE "id" = ${attendeeId} AND "registrationId" = ${registrationId}`;
    const attendee = await tx.registrationAttendee.findFirst({ where: { id: attendeeId, eventId, registrationId }, select: attendeeSelect });
    if (!attendee) throw new EventSessionError("NOT_FOUND", "That person isn't on this registration.");
    const personIds = await listMergedRecordIds(attendee.personId, tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`session-signup:${eventId}:${personIds[0]}`}, 0))`;
    const found = await tx.eventSessionOccurrence.findFirst({ where: { id: occurrenceId, eventId }, select: { sessionId: true } });
    if (!found) throw new EventSessionError("NOT_FOUND", "That session time no longer exists.");
    await lockSession(tx, eventId, found.sessionId);
    const occurrence = await tx.eventSessionOccurrence.findUniqueOrThrow({ where: { id: occurrenceId }, include: occurrenceInclude });
    if (actorUserId === null) {
      if (!occurrence.session.isVisible) throw new EventSessionError("NOT_FOUND", "That session time no longer exists.");
      if (started(occurrence.startsAtLocal, registration.event.timezone, now)) throw new EventSessionError("STARTED", "That time has already started.");
    }
    const signups = await tx.eventSessionSignup.findMany({ where: { eventId, attendee: { personId: { in: personIds } } }, select: heldSelect });
    const taken = await tx.eventSessionSignup.count({ where: { occurrenceId } });
    const problem = signupProblem(target(occurrence), { attendeeTypeId: attendee.attendeeTypeDefinitionId, held: signups.map(held) }, taken);
    if (problem) throw new EventSessionError(problem, signupProblemMessages[problem]);
    const { feeCents } = occurrence.session;
    if (expectedFeeCents !== undefined && expectedFeeCents !== feeCents) throw new EventSessionError("FEE_CHANGED", `The fee for this session is now ${feeText(feeCents)}. Reload the page, then choose again.`);
    const row = await tx.eventSessionSignup.create({ data: { eventId, occurrenceId, registrationId, attendeeId, createdByUserId: actorUserId, feeCents } });
    await writeAuditLog({
      eventId, actorUserId: actorUserId ?? undefined, action: "EVENT_SESSION_SIGNUP_ADDED", entityType: "EventSessionSignup", entityId: row.id,
      summary: actorUserId ? "Staff signed someone up for a session time." : "A registrant signed someone up for a session time.",
      metadata: { occurrenceId, registrationId, attendeeId },
    }, tx);
    if (feeCents > 0) await reconcileSessionFees(tx, { eventId, registrationId, actorUserId });
  });
}

async function removeSignup(tx: Tx, eventId: string, where: Prisma.EventSessionSignupWhereInput, actorUserId: string | null) {
  const read = () => tx.eventSessionSignup.findFirst({ where: { ...where, eventId } });
  let row = await read();
  // A club transfer can move the sign-up before its registration is held, so it is read again under the hold.
  for (let held: string | null = null; row && row.registrationId !== held; row = await read()) {
    held = row.registrationId;
    await holdRegistration(tx, eventId, held);
  }
  // Already gone is what was asked for.
  if (!row) return;
  const { count } = await tx.eventSessionSignup.deleteMany({ where: { id: row.id } });
  if (count === 0) return;
  await writeAuditLog({
    eventId, actorUserId: actorUserId ?? undefined, action: "EVENT_SESSION_SIGNUP_REMOVED", entityType: "EventSessionSignup", entityId: row.id,
    summary: actorUserId ? "Staff removed a session sign-up." : "A registrant removed a session sign-up.",
    metadata: { occurrenceId: row.occurrenceId, registrationId: row.registrationId, attendeeId: row.attendeeId },
  }, tx);
  if (row.feeCents > 0) await reconcileSessionFees(tx, { eventId, registrationId: row.registrationId, actorUserId });
}

export async function registrantSignUp(access: RegistrantSessionAccess, input: { attendeeId: string; occurrenceId: string; expectedFeeCents?: number }, now = new Date()) {
  await requireRegistrantWrite(access);
  // A request that names no fee has shown none, so it can't charge one.
  await addSignup({ ...access, ...input, expectedFeeCents: input.expectedFeeCents ?? 0, actorUserId: null, now });
}

export async function registrantRemoveSignup(access: RegistrantSessionAccess, input: { attendeeId: string; occurrenceId: string }, now = new Date()) {
  const context = await requireRegistrantWrite(access);
  await retrying(async (tx) => {
    await lockRegistration(tx, access.eventId, access.registrationId);
    const occurrence = await tx.eventSessionOccurrence.findFirst({ where: { id: input.occurrenceId, eventId: access.eventId }, select: { startsAtLocal: true, session: { select: { isVisible: true } } } });
    if (!occurrence?.session.isVisible) throw new EventSessionError("NOT_FOUND", "That session time no longer exists.");
    if (started(occurrence.startsAtLocal, context.timeZone, now)) throw new EventSessionError("STARTED", "That time has already started.");
    await removeSignup(tx, access.eventId, { registrationId: access.registrationId, attendeeId: input.attendeeId, occurrenceId: input.occurrenceId }, null);
  });
}

export async function staffSignUp(eventId: string, occurrenceId: string, attendeeId: string, actorUserId: string, now = new Date()) {
  const attendee = await getPrisma().registrationAttendee.findFirst({ where: { id: attendeeId, eventId }, select: { registrationId: true } });
  if (!attendee) throw new EventSessionError("NOT_FOUND", "That person isn't registered for this event.");
  await addSignup({ eventId, registrationId: attendee.registrationId, attendeeId, occurrenceId, actorUserId, now });
}

export async function staffRemoveSignup(eventId: string, occurrenceId: string, signupId: string, actorUserId: string) {
  await retrying((tx) => removeSignup(tx, eventId, { id: signupId, occurrenceId }, actorUserId));
}

export async function setSignupOpen(eventId: string, open: boolean, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    const current = await tx.eventSessionSignupSetting.findUnique({ where: { eventId }, select: { isOpen: true } });
    if ((current?.isOpen ?? false) === open) return;
    await tx.eventSessionSignupSetting.upsert({ where: { eventId }, create: { eventId, isOpen: open, updatedByUserId: actorUserId }, update: { isOpen: open, updatedByUserId: actorUserId } });
    await writeAuditLog({ eventId, actorUserId, action: open ? "EVENT_SESSION_SIGNUP_OPENED" : "EVENT_SESSION_SIGNUP_CLOSED", entityType: "Event", entityId: eventId, summary: open ? "Opened session sign-up." : "Closed session sign-up.", metadata: {} }, tx);
  });
}

/** Who is signed up for one time, and who staff may add. */
export async function loadRoster(eventId: string, occurrenceId: string): Promise<Roster> {
  const prisma = getPrisma();
  const occurrence = await prisma.eventSessionOccurrence.findFirst({ where: { id: occurrenceId, eventId }, include: { ...occurrenceInclude, event: { select: { timezone: true } } } });
  if (!occurrence) throw new EventSessionError("NOT_FOUND", "That session time no longer exists.");
  const time = target(occurrence);
  const [attendees, types] = await Promise.all([
    prisma.registrationAttendee.findMany({
      where: { eventId, registration: { status: { in: [...activeRegistrationStatuses] } } },
      select: { ...attendeeSelect, registration: { select: { confirmationCode: true } } },
    }),
    prisma.eventAttendeeType.findMany({ where: { eventId }, select: { id: true, label: true } }),
  ]);
  const { signups, of } = await heldByPerson(eventId, attendees.map((row) => row.personId));
  const here = new Map(signups.filter((row) => row.occurrenceId === occurrenceId).map((row) => [row.attendeeId, row]));
  const taken = here.size;
  const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);
  const entries = attendees.flatMap((attendee) => {
    const signup = here.get(attendee.id);
    if (!signup) return [];
    const others = of(attendee.personId).filter((row) => row.occurrenceId !== occurrenceId && !row.cancelled);
    const notes = [
      ...(typeAllowed(time, attendee.attendeeTypeDefinitionId) ? [] : ["Attendee type no longer allowed"]),
      ...(!time.cancelled && others.some((row) => overlaps(row, time)) ? ["Overlaps another sign-up"] : []),
    ];
    return [{
      signupId: signup.id,
      name: nameOf(attendee),
      confirmationCode: attendee.registration.confirmationCode,
      attendeeType: types.find((type) => type.id === attendee.attendeeTypeDefinitionId)?.label ?? "",
      addedBy: signup.createdByUserId ? "Staff" as const : "Registrant" as const,
      addedAt: signup.createdAt.toISOString(),
      feeCents: signup.feeCents,
      notes,
    }];
  }).sort(byName);
  const eligible = attendees.flatMap((attendee) => (
    signupProblem(time, { attendeeTypeId: attendee.attendeeTypeDefinitionId, held: of(attendee.personId) }, taken)
      ? []
      : [{ attendeeId: attendee.id, name: nameOf(attendee), confirmationCode: attendee.registration.confirmationCode }]
  )).sort(byName);
  return {
    timeZone: occurrence.event.timezone,
    occurrenceId,
    title: occurrence.session.title,
    when: whenText({ startsAt: occurrence.startsAtLocal, endsAt: occurrence.endsAtLocal }, occurrence.event.timezone),
    location: occurrence.locationText,
    leader: occurrence.leaderName,
    capacity: occurrence.capacity,
    feeCents: occurrence.session.feeCents,
    cancelled: time.cancelled,
    entries,
    eligible,
  };
}

export async function recordRosterExport(eventId: string, occurrenceId: string, rows: number, actorUserId: string) {
  await writeAuditLog({ eventId, actorUserId, action: "EVENT_SESSION_ROSTER_EXPORTED", entityType: "EventSessionOccurrence", entityId: occurrenceId, summary: "Downloaded a session sign-up list.", metadata: { rows } });
}
