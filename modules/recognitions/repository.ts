import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { clampPage, sliceFromCount } from "@/lib/pagination";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { assertScopedToggleAllowed, loadScopedToolEvent } from "@/modules/event-modules/scoped-toggle";
import { AttendeePassTokenError, verifyAttendeePassToken } from "@/modules/checkin/attendee-pass-token";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import { formatPersonName } from "@/lib/person-name";
import { normalizedTagName } from "@/modules/tags/domain";
import { applyAttendeeTag, removeAttendeeTag, TagConfigurationError } from "@/modules/tags/repository";
import {
  RECOGNITION_MODULE_KEY,
  RECOGNITION_PAGE_SIZE,
  clubLabel,
  recognitionColors,
  recognitionInputSchema,
  recognitionUpdateSchema,
  summarizeRecognitions,
  type RecognitionDefinition,
  type RecognitionItemValue,
  type RecognitionMark,
  type RecognitionSearchPage,
  type RecognitionSearchResult,
} from "@/modules/recognitions/domain";

export class RecognitionError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "NOT_CLUB_EVENT" | "MODULE_OFF" | "NAME_CONFLICT" | "PASS_UNAVAILABLE" | "NOT_YOUR_MARK", message: string) {
    super(message);
    this.name = "RecognitionError";
  }
}

const registeredStatuses = ["SUBMITTED", "CONFIRMED"] as const;

/**
 * Who is using the tool (#1683). Staff are checked by the route (MANAGE_REGISTRATION to mark, CONFIGURE_EVENT to list). An Area
 * Coordinator has this one narrow write, on a published club event, and only for the clubs of the ministries on their grant: every
 * read and write below is limited to those clubs, and a person outside them is answered as not found. A bare string is a staff user id.
 */
export type RecognitionActor =
  | { kind: "staff"; userId: string }
  | { kind: "area-coordinator"; accountId: string; clubKinds: readonly ClubKindValue[] };

function asActor(actor: RecognitionActor | string): RecognitionActor {
  return typeof actor === "string" ? { kind: "staff", userId: actor } : actor;
}

const tagActorOf = (actor: RecognitionActor) => (actor.kind === "staff" ? actor.userId : { attendeeAccountId: actor.accountId });

function auditWho(actor: RecognitionActor): { actorUserId?: string; metadata: Prisma.InputJsonObject } {
  return actor.kind === "staff" ? { actorUserId: actor.userId, metadata: {} } : { metadata: { actorAttendeeAccountId: actor.accountId, viaAreaCoordinator: true } };
}

/** The module switch is a relevance switch, not authorization; this only keeps a switched-off tool from being used by accident. */
export async function requireRecognitionsOn(eventId: string, rawActor?: RecognitionActor | string) {
  const actor = rawActor === undefined ? undefined : asActor(rawActor);
  if (actor?.kind === "area-coordinator") {
    // A coordinator sees only published, unarchived club events, and the grant is read again here.
    await assertScopedToggleAllowed(RECOGNITION_MODULE_KEY, { kind: "area-coordinator", accountId: actor.accountId });
    await loadScopedToolEvent(eventId, "area-coordinator", "That club event could not be found.");
  }
  const event = await getPrisma().event.findUnique({ where: { id: eventId }, select: { audience: true } });
  if (!event) throw new RecognitionError("NOT_FOUND", "That event was not found.");
  if (event.audience !== "CLUB") throw new RecognitionError("NOT_CLUB_EVENT", "Recognitions are for club events.");
  if (!(await isModuleEnabled(eventId, RECOGNITION_MODULE_KEY))) throw new RecognitionError("MODULE_OFF", "Recognitions are off for this event.");
}

export async function listRecognitions(eventId: string): Promise<RecognitionDefinition[]> {
  const rows = await getPrisma().eventTag.findMany({
    where: { eventId, recognitionItem: { not: null } },
    orderBy: [{ recognitionItem: "asc" }, { name: "asc" }],
    select: { id: true, name: true, isActive: true, recognitionItem: true },
  });
  return rows.map((row) => ({ id: row.id, name: row.name, isActive: row.isActive, item: row.recognitionItem as RecognitionItemValue }));
}

export async function createRecognition(eventId: string, rawActor: RecognitionActor | string, rawInput: unknown): Promise<RecognitionDefinition> {
  const actor = asActor(rawActor);
  const who = auditWho(actor);
  const input = recognitionInputSchema.parse(rawInput);
  try {
    return await getPrisma().$transaction(async (tx) => {
      const created = await tx.eventTag.create({
        data: { eventId, name: input.name, normalizedName: normalizedTagName(input.name), color: recognitionColors[input.item], recognitionItem: input.item },
      });
      await tx.auditLog.create({
        data: { eventId, ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}), action: "TAG_CREATED", entityType: "EventTag", entityId: created.id, correlationId: randomUUID(), summary: `Created recognition ${created.name}.`, metadata: { recognitionItem: input.item, ...who.metadata } },
      });
      return { id: created.id, name: created.name, isActive: created.isActive, item: input.item };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw nameConflict(actor);
    }
    throw error;
  }
}

/**
 * Renames a recognition or switches it off (or back on). Marks are never touched: a recognition that is off stops counting toward the order counts and cannot be marked, and its marks and history stay.
 * Staff only (Caleb, 2026-12-07): an Area Coordinator may not rename or switch off a recognition, so a coordinator actor is refused here as well as having no route.
 */
export async function updateRecognition(eventId: string, recognitionId: string, rawActor: RecognitionActor | string, rawInput: unknown): Promise<RecognitionDefinition> {
  const actor = asActor(rawActor);
  if (actor.kind !== "staff") throw new RecognitionError("NOT_FOUND", "That recognition was not found for this event.");
  const who = auditWho(actor);
  const input = recognitionUpdateSchema.parse(rawInput);
  const existing = await getPrisma().eventTag.findFirst({ where: { id: recognitionId, eventId, recognitionItem: { not: null } }, select: { id: true, name: true, isActive: true, recognitionItem: true } });
  if (!existing) throw new RecognitionError("NOT_FOUND", "That recognition was not found for this event.");
  const name = input.name ?? existing.name;
  const isActive = input.isActive ?? existing.isActive;
  const nameChanged = name !== existing.name;
  const activeChanged = isActive !== existing.isActive;
  if (!nameChanged && !activeChanged) return { id: existing.id, name: existing.name, isActive: existing.isActive, item: existing.recognitionItem as RecognitionItemValue };
  try {
    return await getPrisma().$transaction(async (tx) => {
      const updated = await tx.eventTag.update({
        where: { id: recognitionId },
        data: { ...(nameChanged ? { name, normalizedName: normalizedTagName(name) } : {}), ...(activeChanged ? { isActive } : {}) },
        select: { id: true, name: true, isActive: true, recognitionItem: true },
      });
      await tx.auditLog.create({
        data: {
          eventId, ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}), action: "TAG_UPDATED", entityType: "EventTag", entityId: recognitionId, correlationId: randomUUID(),
          summary: activeChanged && !nameChanged ? `Switched recognition ${existing.name} ${isActive ? "on" : "off"}.` : `Updated recognition ${existing.name}.`,
          // Recognition names are event setup, not attendee data; the marks themselves are not touched.
          metadata: { recognitionItem: existing.recognitionItem, nameChanged, activeChanged, previousName: existing.name, newName: updated.name, isActive: updated.isActive, ...who.metadata },
        },
      });
      return { id: updated.id, name: updated.name, isActive: updated.isActive, item: updated.recognitionItem as RecognitionItemValue };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw nameConflict(actor);
    }
    throw error;
  }
}

/**
 * A name clash answers the same way whatever it clashed with, and a coordinator is not told whether the name belongs to a
 * recognition or to a tag they cannot see; staff keep the specific message.
 */
function nameConflict(actor: RecognitionActor) {
  return new RecognitionError("NAME_CONFLICT", actor.kind === "staff" ? "A recognition or tag with that name already exists for this event." : "Choose a different name.");
}

async function recognitionTag(eventId: string, recognitionId: string) {
  const tag = await getPrisma().eventTag.findFirst({ where: { id: recognitionId, eventId, recognitionItem: { not: null } }, select: { id: true } });
  if (!tag) throw new RecognitionError("NOT_FOUND", "That recognition was not found for this event.");
}

/** Marks through the audited attendee tag path, so who marked it and when is kept. Marking twice changes nothing. */
export async function markRecognition(eventId: string, attendeeId: string, recognitionId: string, rawActor: RecognitionActor | string) {
  const actor = asActor(rawActor);
  await recognitionTag(eventId, recognitionId);
  await assertClubAttendee(eventId, attendeeId, actor);
  await applyAttendeeTag(eventId, attendeeId, recognitionId, tagActorOf(actor), { allowRecognition: true });
}

/**
 * Undo removes the mark through the same path: the row stays with its remover and time, so history is kept. An Area Coordinator may
 * undo only a mark they applied themselves (`appliedByAttendeeAccountId`); a mark a director or staff member made is refused.
 */
export async function undoRecognition(eventId: string, attendeeId: string, recognitionId: string, rawActor: RecognitionActor | string) {
  const actor = asActor(rawActor);
  await recognitionTag(eventId, recognitionId);
  // A coordinator can only undo for a person in their own clubs, the same limit as marking.
  if (actor.kind === "area-coordinator") {
    await assertClubAttendee(eventId, attendeeId, actor);
    const active = await getPrisma().attendeeTagAssignment.findFirst({ where: { eventId, attendeeId, tagId: recognitionId, removedAt: null }, select: { appliedByAttendeeAccountId: true } });
    if (active && active.appliedByAttendeeAccountId !== actor.accountId) throw new RecognitionError("NOT_YOUR_MARK", "This was marked by someone else, so it cannot be undone here. Ask the event director.");
  }
  await removeAttendeeTag(eventId, attendeeId, recognitionId, tagActorOf(actor), { allowRecognition: true });
}

async function assertClubAttendee(eventId: string, attendeeId: string, actor: RecognitionActor) {
  const found = await getPrisma().registrationAttendee.findFirst({
    where: { id: attendeeId, ...clubAttendeeWhere(eventId, actor) },
    select: { id: true },
  });
  if (!found) throw new TagConfigurationError("NOT_FOUND", "That attendee was not found for this event.");
}

type NameParts = { profileSnapshot: unknown; person: { firstName: string; lastName: string } };
function attendeeName(attendee: NameParts) {
  const snapshot = (attendee.profileSnapshot ?? {}) as { firstName?: unknown; lastName?: unknown };
  const first = typeof snapshot.firstName === "string" && snapshot.firstName.trim() ? snapshot.firstName : attendee.person.firstName;
  const last = typeof snapshot.lastName === "string" && snapshot.lastName.trim() ? snapshot.lastName : attendee.person.lastName;
  return formatPersonName({ firstName: first, lastName: last });
}

const attendeeSelect = {
  id: true,
  profileSnapshot: true,
  person: { select: { firstName: true, lastName: true } },
  registration: { select: { clubRegistration: { select: { organizationId: true, teamKey: true, teamName: true, organization: { select: { name: true } } } } } },
} as const;

type AttendeeRow = Prisma.RegistrationAttendeeGetPayload<{ select: typeof attendeeSelect }>;

function clubOf(row: AttendeeRow) {
  const club = row.registration.clubRegistration;
  return {
    clubKey: club ? `${club.organizationId}|${club.teamKey}` : "none",
    clubName: club ? clubLabel(club.organization.name, club.teamName) : "No club",
  };
}

/**
 * The attendees of this event's registered clubs: the people recognitions are marked for. For an Area Coordinator, only the clubs
 * of the ministries on their grant (the same clubs the coordinator pages show); a grant with none matches no one.
 */
function clubAttendeeWhere(eventId: string, actor?: RecognitionActor): Prisma.RegistrationAttendeeWhereInput {
  const clubRegistration = actor?.kind === "area-coordinator" ? { is: { organization: areaClubWhere(actor.clubKinds) } } : { isNot: null };
  return { eventId, registration: { status: { in: [...registeredStatuses] }, clubRegistration } };
}

/**
 * Attendees of this event's registered clubs, sorted by name, 20 to a page. Typed words narrow the list: each word has to be in
 * the first or last name as shown (the name the registration holds, or the person's own when it holds none). Names and club only.
 */
export async function searchRecognitionAttendees(eventId: string, query: string, requestedPage = 1, actor?: RecognitionActor): Promise<RecognitionSearchPage> {
  const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 4);
  const prisma = getPrisma();
  const where: Prisma.RegistrationAttendeeWhereInput = {
    ...clubAttendeeWhere(eventId, actor),
    AND: words.map((word) => ({
      OR: [
        { person: { firstName: { contains: word, mode: "insensitive" as const } } },
        { person: { lastName: { contains: word, mode: "insensitive" as const } } },
        { profileSnapshot: { path: ["firstName"], string_contains: word, mode: "insensitive" as const } },
        { profileSnapshot: { path: ["lastName"], string_contains: word, mode: "insensitive" as const } },
      ],
    })),
  };
  const total = await prisma.registrationAttendee.count({ where });
  const page = clampPage(requestedPage, total, RECOGNITION_PAGE_SIZE);
  const rows = await prisma.registrationAttendee.findMany({
    where,
    orderBy: [{ person: { lastName: "asc" } }, { person: { firstName: "asc" } }, { id: "asc" }],
    skip: (page - 1) * RECOGNITION_PAGE_SIZE,
    take: RECOGNITION_PAGE_SIZE,
    select: attendeeSelect,
  });
  const earned = await earnedRecognitionIds(eventId, rows.map((row) => row.id));
  const slice = sliceFromCount(rows, page, total, RECOGNITION_PAGE_SIZE);
  return {
    results: rows.map((row) => personResult(row, earned)),
    page: slice.page, pageCount: slice.pageCount, total: slice.total, from: slice.from, to: slice.to,
  };
}

async function earnedRecognitionIds(eventId: string, attendeeIds: string[]) {
  const marks = await getPrisma().attendeeTagAssignment.findMany({
    where: { eventId, attendeeId: { in: attendeeIds }, removedAt: null, tag: { recognitionItem: { not: null } } },
    select: { attendeeId: true, tagId: true },
  });
  return marks;
}

function personResult(row: AttendeeRow, marks: ReadonlyArray<{ attendeeId: string; tagId: string }>): RecognitionSearchResult {
  return { attendeeId: row.id, name: attendeeName(row), clubName: clubOf(row).clubName, earnedRecognitionIds: marks.filter((mark) => mark.attendeeId === row.id).map((mark) => mark.tagId) };
}

/**
 * A scanned attendee pass (#1683): the same signed pass the check-in desk scans, checked the same way (signature, this event, not
 * expired). It is turned into a name and the recognitions already earned, never a mark: the person marking still chooses what to mark.
 * A club pass, an expired or foreign pass, or a person outside this actor's clubs all answer the same "not available".
 */
export async function resolveRecognitionPass(eventId: string, rawPass: string, actor?: RecognitionActor): Promise<RecognitionSearchResult> {
  const unavailable = () => new RecognitionError("PASS_UNAVAILABLE", "That pass is not valid for this event. Search by name instead.");
  let attendeeId: string;
  try {
    attendeeId = verifyAttendeePassToken(rawPass.trim(), { expectedEventId: eventId }).attendeeId;
  } catch (error) {
    if (error instanceof AttendeePassTokenError) throw unavailable();
    throw error;
  }
  const row = await getPrisma().registrationAttendee.findFirst({ where: { id: attendeeId, ...clubAttendeeWhere(eventId, actor) }, select: attendeeSelect });
  if (!row) throw unavailable();
  return personResult(row, await earnedRecognitionIds(eventId, [row.id]));
}

export async function loadRecognitionSummary(eventId: string, actor?: RecognitionActor) {
  const definitions = await listRecognitions(eventId);
  const assignments = await getPrisma().attendeeTagAssignment.findMany({
    where: { eventId, removedAt: null, tag: { recognitionItem: { not: null }, isActive: true }, attendee: clubAttendeeWhere(eventId, actor) },
    select: { tagId: true, attendee: { select: attendeeSelect } },
  });
  const marks: RecognitionMark[] = assignments.map((row) => ({
    recognitionId: row.tagId,
    attendeeId: row.attendee.id,
    attendeeName: attendeeName(row.attendee),
    ...clubOf(row.attendee),
  }));
  // A recognition staff switched off no longer counts toward what to order, but its marks and history stay.
  return { definitions, summary: summarizeRecognitions(definitions.filter((definition) => definition.isActive), marks) };
}
