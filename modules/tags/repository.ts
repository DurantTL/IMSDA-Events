import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import {
  normalizedTagName,
  tagInputSchema,
  tagUpdateSchema,
} from "@/modules/tags/domain";

export class TagConfigurationError extends Error {
  constructor(
    public readonly code: "NOT_FOUND" | "NAME_CONFLICT" | "INACTIVE_TAG" | "CROSS_EVENT_REFERENCE" | "RECOGNITION_TAG",
    message: string,
  ) {
    super(message);
    this.name = "TagConfigurationError";
  }
}

const tagOrder = [{ name: "asc" as const }];

function conflict(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new TagConfigurationError("NAME_CONFLICT", "A tag with that name already exists for this event.");
  }
  throw error;
}

function serializeTag(tag: { id: string; name: string; color: string; description: string; isActive: boolean }) {
  return { id: tag.id, name: tag.name, color: tag.color, description: tag.description, isActive: tag.isActive };
}

/** The event's ordinary tags. Recognition tags (#1683) have their own list and are left out here. */
export async function listTags(eventId: string) {
  const tags = await getPrisma().eventTag.findMany({ where: { eventId, recognitionItem: null }, orderBy: tagOrder });
  return tags.map(serializeTag);
}

export async function listActiveTags(eventId: string) {
  const tags = await getPrisma().eventTag.findMany({ where: { eventId, isActive: true, recognitionItem: null }, orderBy: tagOrder });
  return tags.map(serializeTag);
}

export async function createTag(eventId: string, actorUserId: string, rawInput: unknown) {
  const input = tagInputSchema.parse(rawInput);
  try {
    return await getPrisma().$transaction(async (tx) => {
      const created = await tx.eventTag.create({
        data: { eventId, ...input, normalizedName: normalizedTagName(input.name) },
      });
      await tx.auditLog.create({
        data: {
          eventId, actorUserId, action: "TAG_CREATED", entityType: "EventTag", entityId: created.id,
          correlationId: randomUUID(), summary: `Created tag ${created.name}.`,
        },
      });
      return serializeTag(created);
    });
  } catch (error) { return conflict(error); }
}

export async function updateTag(eventId: string, tagId: string, actorUserId: string, rawInput: unknown) {
  const input = tagUpdateSchema.parse(rawInput);
  const existing = await getPrisma().eventTag.findFirst({ where: { id: tagId, eventId, recognitionItem: null } });
  if (!existing) throw new TagConfigurationError("NOT_FOUND", "That tag was not found for this event.");
  try {
    return await getPrisma().$transaction(async (tx) => {
      const updated = await tx.eventTag.update({
        where: { id: tagId },
        data: { ...input, normalizedName: normalizedTagName(input.name) },
      });
      await tx.auditLog.create({
        data: {
          eventId, actorUserId, action: "TAG_UPDATED", entityType: "EventTag", entityId: tagId,
          correlationId: randomUUID(), summary: `Updated tag ${existing.name}.`,
          metadata: {
            nameChanged: existing.name !== updated.name,
            activeChanged: existing.isActive !== updated.isActive,
          },
        },
      });
      return serializeTag(updated);
    });
  } catch (error) { return conflict(error); }
}

/** A recognition tag (#1683) is marked and undone only from the Recognitions page, which passes `allowRecognition`. */
function refuseRecognitionTag(tag: { recognitionItem: unknown }, allowRecognition: boolean) {
  if (tag.recognitionItem !== null && !allowRecognition) {
    throw new TagConfigurationError("RECOGNITION_TAG", "That is a recognition. Mark and undo it from the Recognitions page.");
  }
}

async function activeTag(eventId: string, tagId: string, allowRecognition = false) {
  const tag = await getPrisma().eventTag.findFirst({ where: { id: tagId, eventId } });
  if (!tag) throw new TagConfigurationError("NOT_FOUND", "That tag was not found for this event.");
  refuseRecognitionTag(tag, allowRecognition);
  if (!tag.isActive) throw new TagConfigurationError("INACTIVE_TAG", "That tag is no longer active and cannot be applied.");
  return tag;
}

/**
 * Who applied or removed a tag. A staff user by id; an Area Coordinator marking a recognition (#1683) is an attendee account, so
 * their row names the account instead and the audit entry carries it in its metadata.
 */
export type TagActor = string | { attendeeAccountId: string };

function appliedColumns(actor: TagActor) {
  return typeof actor === "string" ? { appliedByUserId: actor } : { appliedByAttendeeAccountId: actor.attendeeAccountId };
}
function removedColumns(actor: TagActor) {
  return typeof actor === "string" ? { removedByUserId: actor } : { removedByAttendeeAccountId: actor.attendeeAccountId };
}
function auditActor(actor: TagActor) {
  return typeof actor === "string"
    ? { actorUserId: actor, extra: {} }
    : { actorUserId: undefined, extra: { actorAttendeeAccountId: actor.attendeeAccountId, viaAreaCoordinator: true } };
}

type NamedActor = { id: string; displayName: string };

function serializeAssignment(row: {
  id: string;
  tag: { id: string; name: string; color: string; description: string; isActive: boolean };
  appliedBy: NamedActor | null;
  appliedByAccount?: NamedActor | null;
  appliedAt: Date;
  removedBy: NamedActor | null;
  removedByAccount?: NamedActor | null;
  removedAt: Date | null;
}) {
  const coordinator = (account: NamedActor | null | undefined): NamedActor => ({ id: account?.id ?? "area-coordinator", displayName: `${account?.displayName ?? "An Area Coordinator"} (Area Coordinator)` });
  return {
    id: row.id,
    tag: serializeTag(row.tag),
    appliedBy: row.appliedBy ?? coordinator(row.appliedByAccount),
    appliedAt: row.appliedAt.toISOString(),
    removedBy: row.removedBy ?? (row.removedByAccount ? coordinator(row.removedByAccount) : null),
    removedAt: row.removedAt?.toISOString() ?? null,
  };
}

const assignmentInclude = {
  tag: true,
  appliedBy: { select: { id: true, displayName: true } },
  removedBy: { select: { id: true, displayName: true } },
} as const;

const attendeeAssignmentInclude = {
  ...assignmentInclude,
  appliedByAccount: { select: { id: true, displayName: true } },
  removedByAccount: { select: { id: true, displayName: true } },
} as const;

export async function listRegistrationTagAssignments(eventId: string, registrationId: string, activeOnly = true) {
  const rows = await getPrisma().registrationTagAssignment.findMany({
    where: { eventId, registrationId, ...(activeOnly ? { removedAt: null } : {}) },
    orderBy: { appliedAt: "desc" },
    include: assignmentInclude,
  });
  return rows.map(serializeAssignment);
}

export async function listAttendeeTagAssignments(eventId: string, attendeeId: string, activeOnly = true) {
  const rows = await getPrisma().attendeeTagAssignment.findMany({
    where: { eventId, attendeeId, ...(activeOnly ? { removedAt: null } : {}) },
    orderBy: { appliedAt: "desc" },
    include: attendeeAssignmentInclude,
  });
  return rows.map(serializeAssignment);
}

/** `correlationId` ties this write's audit row to a larger operation, such as a reviewed bulk action run (#182). */
export async function applyRegistrationTag(eventId: string, registrationId: string, tagId: string, actorUserId: string, options: { correlationId?: string } = {}) {
  const prisma = getPrisma();
  const tag = await activeTag(eventId, tagId);
  const registration = await prisma.registration.findFirst({ where: { id: registrationId, eventId }, select: { id: true, confirmationCode: true } });
  if (!registration) throw new TagConfigurationError("NOT_FOUND", "That registration was not found for this event.");

  const existingActive = await prisma.registrationTagAssignment.findFirst({
    where: { eventId, registrationId, tagId, removedAt: null },
  });
  if (existingActive) return serializeAssignment(await prisma.registrationTagAssignment.findUniqueOrThrow({ where: { id: existingActive.id }, include: assignmentInclude }));

  return prisma.$transaction(async (tx) => {
    const created = await tx.registrationTagAssignment.create({
      data: { eventId, registrationId, tagId, appliedByUserId: actorUserId },
      include: assignmentInclude,
    });
    await tx.auditLog.create({
      data: {
        eventId, actorUserId, action: "REGISTRATION_TAG_APPLIED", entityType: "RegistrationTagAssignment", entityId: created.id,
        correlationId: options.correlationId ?? randomUUID(), summary: `Applied tag ${tag.name} to registration ${registration.confirmationCode}.`,
        metadata: { registrationId, tagId },
      },
    });
    return serializeAssignment(created);
  });
}

export async function removeRegistrationTag(eventId: string, registrationId: string, tagId: string, actorUserId: string, options: { correlationId?: string } = {}) {
  const prisma = getPrisma();
  const existingActive = await prisma.registrationTagAssignment.findFirst({
    where: { eventId, registrationId, tagId, removedAt: null },
    include: { tag: true, registration: { select: { confirmationCode: true } } },
  });
  if (!existingActive) throw new TagConfigurationError("NOT_FOUND", "That tag is not currently applied to this registration.");

  return prisma.$transaction(async (tx) => {
    const removed = await tx.registrationTagAssignment.update({
      where: { id: existingActive.id },
      data: { removedAt: new Date(), removedByUserId: actorUserId },
      include: assignmentInclude,
    });
    await tx.auditLog.create({
      data: {
        eventId, actorUserId, action: "REGISTRATION_TAG_REMOVED", entityType: "RegistrationTagAssignment", entityId: removed.id,
        correlationId: options.correlationId ?? randomUUID(), summary: `Removed tag ${existingActive.tag.name} from registration ${existingActive.registration.confirmationCode}.`,
        metadata: { registrationId, tagId },
      },
    });
    return serializeAssignment(removed);
  });
}

export async function applyAttendeeTag(eventId: string, attendeeId: string, tagId: string, actor: TagActor, options: { allowRecognition?: boolean } = {}) {
  const prisma = getPrisma();
  const tag = await activeTag(eventId, tagId, options.allowRecognition === true);
  const attendee = await prisma.registrationAttendee.findFirst({ where: { id: attendeeId, eventId }, select: { id: true } });
  if (!attendee) throw new TagConfigurationError("NOT_FOUND", "That attendee was not found for this event.");

  const existingActive = await prisma.attendeeTagAssignment.findFirst({
    where: { eventId, attendeeId, tagId, removedAt: null },
  });
  if (existingActive) return serializeAssignment(await prisma.attendeeTagAssignment.findUniqueOrThrow({ where: { id: existingActive.id }, include: attendeeAssignmentInclude }));

  const who = auditActor(actor);
  return prisma.$transaction(async (tx) => {
    const created = await tx.attendeeTagAssignment.create({
      data: { eventId, attendeeId, tagId, ...appliedColumns(actor) },
      include: attendeeAssignmentInclude,
    });
    await tx.auditLog.create({
      data: {
        eventId, ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}), action: "ATTENDEE_TAG_APPLIED", entityType: "AttendeeTagAssignment", entityId: created.id,
        correlationId: randomUUID(), summary: `Applied tag ${tag.name} to an attendee.`,
        metadata: { attendeeId, tagId, ...who.extra },
      },
    });
    return serializeAssignment(created);
  });
}

export async function removeAttendeeTag(eventId: string, attendeeId: string, tagId: string, actor: TagActor, options: { allowRecognition?: boolean } = {}) {
  const prisma = getPrisma();
  const existingActive = await prisma.attendeeTagAssignment.findFirst({
    where: { eventId, attendeeId, tagId, removedAt: null },
    include: { tag: true },
  });
  if (!existingActive) throw new TagConfigurationError("NOT_FOUND", "That tag is not currently applied to this attendee.");
  refuseRecognitionTag(existingActive.tag, options.allowRecognition === true);

  const who = auditActor(actor);
  return prisma.$transaction(async (tx) => {
    const removed = await tx.attendeeTagAssignment.update({
      where: { id: existingActive.id },
      data: { removedAt: new Date(), ...removedColumns(actor) },
      include: attendeeAssignmentInclude,
    });
    await tx.auditLog.create({
      data: {
        eventId, ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}), action: "ATTENDEE_TAG_REMOVED", entityType: "AttendeeTagAssignment", entityId: removed.id,
        correlationId: randomUUID(), summary: `Removed tag ${existingActive.tag.name} from an attendee.`,
        metadata: { attendeeId, tagId, ...who.extra },
      },
    });
    return serializeAssignment(removed);
  });
}

/** Registration ids currently carrying an active (not removed) tag, for the
 * filter integration in `listRegistrations`. */
export async function listRegistrationIdsByActiveTag(eventId: string, tagIds: string[]) {
  const rows = await getPrisma().registrationTagAssignment.findMany({
    where: { eventId, tagId: { in: tagIds }, removedAt: null },
    select: { registrationId: true },
    distinct: ["registrationId"],
  });
  return rows.map((row) => row.registrationId);
}
