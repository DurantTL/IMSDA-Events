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
import { writeAuditLog } from "@/modules/audit/audit-service";
import { EVENT_PATCH_SECTIONS } from "@/modules/earned-awards/event-items";
import { logError } from "@/lib/logger";
import { recordRecognitionAward, withdrawRecognitionAward } from "@/modules/earned-awards/order-source";
import { AWARD_SECTIONS } from "@/modules/earned-awards/domain";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/domain";
import { MemberHonorError, recordMemberHonorEntries, removeMemberHonorEntry, type MemberHonorActor } from "@/modules/honors/member-honor-repository";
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
  type RecognitionLinkChoices,
  type RecognitionMark,
  type RecognitionSearchPage,
  type RecognitionSearchResult,
} from "@/modules/recognitions/domain";

export class RecognitionError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "NOT_CLUB_EVENT" | "MODULE_OFF" | "NAME_CONFLICT" | "PASS_UNAVAILABLE" | "NOT_YOUR_MARK" | "LINK_NOT_ALLOWED" | "HONOR_NOT_RECORDED" | "AWARD_NOT_RECORDED", message: string) {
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
    select: { id: true, name: true, isActive: true, recognitionItem: true, orderItemId: true, honorId: true, earnedAwardId: true },
  });
  return rows.map((row) => ({ id: row.id, name: row.name, isActive: row.isActive, item: row.recognitionItem as RecognitionItemValue, orderItemId: row.orderItemId, honorId: row.honorId, earnedAwardId: row.earnedAwardId }));
}

/**
 * What staff may pick when linking a recognition (#1683): the catalog items an event pin, patch or star can be ordered as (the same
 * sections event patches use, and only AdventSource items, since a conference item never reaches the AdventSource order list), the
 * active honors, and the active earned-award catalog items (#2170).
 */
export async function listRecognitionLinkChoices(): Promise<RecognitionLinkChoices> {
  const prisma = getPrisma();
  const [items, honors, awards] = await Promise.all([
    prisma.clubSupplyItem.findMany({
      where: { isActive: true, supplier: "ADVENTSOURCE", section: { in: [...EVENT_PATCH_SECTIONS] } },
      orderBy: [{ section: "asc" }, { name: "asc" }],
      select: { id: true, name: true, catalogNumber: true },
    }),
    prisma.honor.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.clubSupplyItem.findMany({
      where: { isActive: true, section: { in: [...AWARD_SECTIONS] } },
      orderBy: [{ section: "asc" }, { name: "asc" }],
      select: { id: true, name: true, catalogNumber: true },
    }),
  ]);
  return { items, honors, awards };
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
  const existing = await getPrisma().eventTag.findFirst({ where: { id: recognitionId, eventId, recognitionItem: { not: null } }, select: { id: true, name: true, isActive: true, recognitionItem: true, orderItemId: true, honorId: true, earnedAwardId: true } });
  if (!existing) throw new RecognitionError("NOT_FOUND", "That recognition was not found for this event.");
  const name = input.name ?? existing.name;
  const isActive = input.isActive ?? existing.isActive;
  const orderItemId = input.orderItemId === undefined ? existing.orderItemId : input.orderItemId;
  const honorId = input.honorId === undefined ? existing.honorId : input.honorId;
  const earnedAwardId = input.earnedAwardId === undefined ? existing.earnedAwardId : input.earnedAwardId;
  const nameChanged = name !== existing.name;
  const activeChanged = isActive !== existing.isActive;
  const orderItemChanged = orderItemId !== existing.orderItemId;
  const honorChanged = honorId !== existing.honorId;
  const earnedAwardChanged = earnedAwardId !== existing.earnedAwardId;
  const definitionOf = (row: { id: string; name: string; isActive: boolean; recognitionItem: unknown; orderItemId: string | null; honorId: string | null; earnedAwardId: string | null }): RecognitionDefinition => ({ id: row.id, name: row.name, isActive: row.isActive, item: row.recognitionItem as RecognitionItemValue, orderItemId: row.orderItemId, honorId: row.honorId, earnedAwardId: row.earnedAwardId });
  if (!nameChanged && !activeChanged && !orderItemChanged && !honorChanged && !earnedAwardChanged) return definitionOf(existing);
  // The supply item and the earned award must differ: the same catalog item in both would order it twice for each member.
  if ((orderItemChanged || earnedAwardChanged) && orderItemId !== null && orderItemId === earnedAwardId) {
    throw new RecognitionError("LINK_NOT_ALLOWED", "Choose a different item for the earned award. The supply item to order and the earned award cannot be the same item, or each member would be ordered it twice.");
  }
  // Only an active AdventSource item from an event-patch section, and an active honor, may be linked (a link already saved may be kept).
  if (orderItemChanged && orderItemId !== null) {
    const item = await getPrisma().clubSupplyItem.findFirst({ where: { id: orderItemId, isActive: true, supplier: "ADVENTSOURCE", section: { in: [...EVENT_PATCH_SECTIONS] } }, select: { id: true } });
    if (!item) throw new RecognitionError("LINK_NOT_ALLOWED", "Choose an active camporee, PBE, TLT or miscellaneous item from the supply catalog.");
  }
  if (honorChanged && honorId !== null) {
    const honor = await getPrisma().honor.findFirst({ where: { id: honorId, isActive: true }, select: { id: true } });
    if (!honor) throw new RecognitionError("LINK_NOT_ALLOWED", "Choose an active honor.");
  }
  if (earnedAwardChanged && earnedAwardId !== null) {
    const award = await getPrisma().clubSupplyItem.findFirst({ where: { id: earnedAwardId, isActive: true, section: { in: [...AWARD_SECTIONS] } }, select: { id: true } });
    if (!award) throw new RecognitionError("LINK_NOT_ALLOWED", "Choose an active earned award from the supply catalog.");
  }
  try {
    return await getPrisma().$transaction(async (tx) => {
      const updated = await tx.eventTag.update({
        where: { id: recognitionId },
        data: { ...(nameChanged ? { name, normalizedName: normalizedTagName(name) } : {}), ...(activeChanged ? { isActive } : {}), ...(orderItemChanged ? { orderItemId } : {}), ...(honorChanged ? { honorId } : {}), ...(earnedAwardChanged ? { earnedAwardId } : {}) },
        select: { id: true, name: true, isActive: true, recognitionItem: true, orderItemId: true, honorId: true, earnedAwardId: true },
      });
      await tx.auditLog.create({
        data: {
          eventId, ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}), action: "TAG_UPDATED", entityType: "EventTag", entityId: recognitionId, correlationId: randomUUID(),
          summary: activeChanged && !nameChanged && !orderItemChanged && !honorChanged && !earnedAwardChanged ? `Switched recognition ${existing.name} ${isActive ? "on" : "off"}.` : `Updated recognition ${existing.name}.`,
          // Recognition names and the catalog item or honor linked are event setup, not attendee data; the marks themselves are not touched.
          metadata: { recognitionItem: existing.recognitionItem, nameChanged, activeChanged, previousName: existing.name, newName: updated.name, isActive: updated.isActive, orderItemChanged, previousOrderItemId: existing.orderItemId, orderItemId: updated.orderItemId, honorChanged, previousHonorId: existing.honorId, honorId: updated.honorId, earnedAwardChanged, previousEarnedAwardId: existing.earnedAwardId, earnedAwardId: updated.earnedAwardId, ...who.metadata },
        },
      });
      return definitionOf(updated);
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
  const tag = await getPrisma().eventTag.findFirst({ where: { id: recognitionId, eventId, recognitionItem: { not: null } }, select: { id: true, honorId: true, earnedAwardId: true } });
  if (!tag) throw new RecognitionError("NOT_FOUND", "That recognition was not found for this event.");
  return tag;
}

/**
 * Marks through the audited attendee tag path, so who marked it and when is kept. Marking twice changes nothing. A recognition
 * linked to an honor or an earned award (#2170) also records it for the member; a failed write answers 409 with the mark kept, and the
 * same tap again is the retry. Changing a link later never reaches back to marks already made.
 */
export async function markRecognition(eventId: string, attendeeId: string, recognitionId: string, rawActor: RecognitionActor | string): Promise<{ honorRecorded: boolean; awardRecorded?: boolean }> {
  const actor = asActor(rawActor);
  const tag = await recognitionTag(eventId, recognitionId);
  await assertClubAttendee(eventId, attendeeId, actor);
  const already = await getPrisma().attendeeTagAssignment.findFirst({ where: { eventId, attendeeId, tagId: recognitionId, removedAt: null }, select: { id: true, honorEntryId: true, awardNeedId: true } });
  const assignment = await applyAttendeeTag(eventId, attendeeId, recognitionId, tagActorOf(actor), { allowRecognition: true });
  // Marking twice changes nothing: a second tap never records the honor or award again. The exception is a mark whose write failed
  // last time (no entry or need named on it), so the same tap again is the retry.
  const wantHonor = Boolean(tag.honorId) && !(already && already.honorEntryId);
  const wantAward = Boolean(tag.earnedAwardId) && !(already && already.awardNeedId);
  let honorRecorded = false;
  if (wantHonor && tag.honorId) {
    try {
      honorRecorded = await recordLinkedHonor(eventId, attendeeId, assignment.id, tag.honorId, actor);
    } catch (error) {
      if (error instanceof MemberHonorError) throw new RecognitionError("HONOR_NOT_RECORDED", "Marked, but the honor was not recorded. Try again.");
      throw error;
    }
  }
  if (!tag.earnedAwardId) return { honorRecorded };
  let awardRecorded = false;
  if (wantAward) {
    try {
      awardRecorded = await recordLinkedAward(eventId, attendeeId, assignment.id, tag.earnedAwardId, actor);
    } catch (error) {
      // The mark is already saved, so any failure of the award write answers 409 and the same tap again retries it.
      logError("Recognition earned award was not recorded", error, { eventId, recognitionId });
      throw new RecognitionError("AWARD_NOT_RECORDED", "Marked, but the earned award was not recorded. Try again.");
    }
  }
  return { honorRecorded, awardRecorded };
}

const honorActorOf = (actor: RecognitionActor): MemberHonorActor => (actor.kind === "staff" ? { userId: actor.userId } : { accountId: actor.accountId });

const calendarDay = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: CONFERENCE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);

/**
 * A recognition linked to an honor also records that honor as completed on the member's club record (#1683), through the same
 * `recordMemberHonorEntries` path the Honors page uses, so it is the same audited entry, voidable like any other. Nothing is
 * recorded when the person is not an active member of the club they registered with this year, or when they already hold the honor
 * as completed (their existing record is left alone and is not ours to take back). The entry is named on the mark so undo can find it.
 */
async function recordLinkedHonor(eventId: string, attendeeId: string, assignmentId: string, honorId: string, actor: RecognitionActor, now = new Date()) {
  const prisma = getPrisma();
  const attendee = await prisma.registrationAttendee.findFirst({
    where: { id: attendeeId, eventId },
    select: { personId: true, event: { select: { startsAt: true } }, registration: { select: { clubRegistration: { select: { organizationId: true } } } } },
  });
  const organizationId = attendee?.registration.clubRegistration?.organizationId;
  if (!attendee || !organizationId) return false;
  const member = await prisma.clubRosterMember.findFirst({
    where: { organizationId, personId: attendee.personId, clubYear: clubYearFor(now), status: "ACTIVE" },
    select: { id: true },
  });
  if (!member) return false;
  const today = calendarDay(now);
  const earnedOn = calendarDay(attendee.event.startsAt);
  const created = await recordMemberHonorEntries(organizationId, [member.id], { honorId, status: "COMPLETED", completionDate: earnedOn > today ? today : earnedOn, note: "" }, honorActorOf(actor), now, { skipIfHeld: true });
  // Empty when the person already holds the honor as completed, decided under the per-person-and-honor lock.
  const entryId = created[0]?.entryId;
  if (!entryId) return false;
  await prisma.attendeeTagAssignment.update({ where: { id: assignmentId }, data: { honorEntryId: entryId } });
  await writeAuditLog({
    ...(actor.kind === "staff" ? { actorUserId: actor.userId } : {}),
    eventId,
    action: "RECOGNITION_HONOR_RECORDED",
    entityType: "AttendeeTagAssignment",
    entityId: assignmentId,
    summary: "Recorded the honor linked to a recognition on a club member's record.",
    metadata: { honorId, entryId, organizationId, ...auditWho(actor).metadata },
  });
  return true;
}

/**
 * A recognition linked to an earned award also records that award for the member (#2170): one NEEDED earned-award need on their
 * club, through the earned awards module (the same need a director adds by hand), so it is ordered and handed out like any other.
 * Nothing is recorded when the person is not an active member of the club they registered with, or already has that award open.
 * The need is named on the mark in the same transaction, so undo can find it.
 */
async function recordLinkedAward(eventId: string, attendeeId: string, assignmentId: string, itemId: string, actor: RecognitionActor, now = new Date()) {
  const attendee = await getPrisma().registrationAttendee.findFirst({
    where: { id: attendeeId, eventId },
    select: { personId: true, event: { select: { startsAt: true } }, registration: { select: { clubRegistration: { select: { organizationId: true } } } } },
  });
  const organizationId = attendee?.registration.clubRegistration?.organizationId;
  if (!attendee || !organizationId) return false;
  const today = calendarDay(now);
  const earnedOn = calendarDay(attendee.event.startsAt);
  const needId = await recordRecognitionAward(
    organizationId,
    { personId: attendee.personId, itemId, assignmentId, sourceDate: earnedOn > today ? today : earnedOn },
    honorActorOf(actor),
    async (tx, id) => { await tx.attendeeTagAssignment.update({ where: { id: assignmentId }, data: { awardNeedId: id } }); },
    now,
  );
  return needId !== null;
}

/** Takes back the honor entry a mark recorded, unless it is no longer plain: a certificate, weekend completion or ordered patch keeps it. */
async function withdrawLinkedHonor(eventId: string, assignment: { id: string; honorEntryId: string | null }, actor: RecognitionActor): Promise<"none" | "removed" | "kept"> {
  if (!assignment.honorEntryId) return "none";
  const prisma = getPrisma();
  const entry = await prisma.memberHonorEntry.findUnique({ where: { id: assignment.honorEntryId }, select: { personId: true, organizationId: true } });
  if (!entry) return "none";
  const member = await prisma.clubRosterMember.findFirst({ where: { organizationId: entry.organizationId, personId: entry.personId, status: { not: "REMOVED" } }, select: { id: true } });
  if (!member) return "kept";
  try {
    // Undo also brings back the club's own in-progress entry the completion replaced (#790), so the record returns to how it was.
    await removeMemberHonorEntry(entry.organizationId, member.id, assignment.honorEntryId, honorActorOf(actor), { restoreSuperseded: true });
  } catch (error) {
    if (error instanceof MemberHonorError && (error.code === "ENTRY_NOT_REMOVABLE" || error.code === "VOID_NOT_ALLOWED")) {
      await writeAuditLog({
        ...(actor.kind === "staff" ? { actorUserId: actor.userId } : {}),
        eventId,
        action: "RECOGNITION_HONOR_KEPT",
        entityType: "AttendeeTagAssignment",
        entityId: assignment.id,
        summary: "Undid a recognition but kept its honor entry, which is already in use.",
        metadata: { entryId: assignment.honorEntryId, ...auditWho(actor).metadata },
      });
      return "kept";
    }
    if (error instanceof MemberHonorError && error.code === "ENTRY_NOT_FOUND") return "none";
    throw error;
  }
  return "removed";
}

/**
 * Undo removes the mark through the same path: the row stays with its remover and time, so history is kept. An Area Coordinator may
 * undo only a mark they applied themselves (`appliedByAttendeeAccountId`); a mark a director or staff member made is refused.
 */
export async function undoRecognition(eventId: string, attendeeId: string, recognitionId: string, rawActor: RecognitionActor | string): Promise<{ honor: "none" | "removed" | "kept"; award?: "none" | "removed" | "kept" }> {
  const actor = asActor(rawActor);
  await recognitionTag(eventId, recognitionId);
  // A coordinator can only undo for a person in their own clubs, the same limit as marking.
  if (actor.kind === "area-coordinator") {
    await assertClubAttendee(eventId, attendeeId, actor);
    const active = await getPrisma().attendeeTagAssignment.findFirst({ where: { eventId, attendeeId, tagId: recognitionId, removedAt: null }, select: { appliedByAttendeeAccountId: true } });
    if (active && active.appliedByAttendeeAccountId !== actor.accountId) throw new RecognitionError("NOT_YOUR_MARK", "This was marked by someone else, so it cannot be undone here. Ask the event director.");
  }
  const marked = await getPrisma().attendeeTagAssignment.findFirst({ where: { eventId, attendeeId, tagId: recognitionId, removedAt: null }, select: { id: true, honorEntryId: true, awardNeedId: true } });
  await removeAttendeeTag(eventId, attendeeId, recognitionId, tagActorOf(actor), { allowRecognition: true });
  const honor = marked ? await withdrawLinkedHonor(eventId, marked, actor) : "none";
  // An earned award the mark recorded is taken back while it is still only needed; once ordered or handed out it stays.
  // Found by the key too, so a need whose link on the mark was cleared is still taken back (only while it is still needed).
  if (!marked) return { honor };
  const award = await withdrawRecognitionAward({ needId: marked.awardNeedId, assignmentId: marked.id }, honorActorOf(actor));
  return award === "none" && !marked.awardNeedId ? { honor } : { honor, award };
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
