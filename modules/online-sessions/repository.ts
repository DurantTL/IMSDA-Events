import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isModuleEnabled } from "@/modules/event-modules/service";
import {
  createSessionSchema,
  DEFAULT_ONLINE_FORMAT,
  formatLastDay,
  formatSessionWhen,
  instantToLocal,
  isYouthEvent,
  linkKinds,
  localToInstant,
  ONLINE_MODULE_KEY,
  sameLink,
  sessionPhase,
  settingsSchema,
  updateSessionSchema,
  type LinkKind,
  type OnlineEventFormat,
  type SessionPhase,
} from "@/modules/online-sessions/domain";
import { OnlineSessionError } from "@/modules/online-sessions/errors";
import { readLink, sealedLinkColumns } from "@/modules/online-sessions/links";

/**
 * Staff side of online sessions (#86). Every route checks CONFIGURE_EVENT first. These selects never include a sealed
 * column: staff see the host name of a saved link and ask for one link at a time with `revealLink`, which is audited.
 */
const staffSessionSelect = {
  id: true,
  title: true,
  description: true,
  startsAt: true,
  endsAt: true,
  opensMinutesBefore: true,
  closesMinutesAfter: true,
  joinUrlHint: true,
  hostUrlHint: true,
  recordingUrlHint: true,
  recordingAvailableUntil: true,
} as const;

export type StaffSessionView = {
  id: string;
  title: string;
  description: string | null;
  whenLabel: string;
  phase: SessionPhase;
  startsLocal: string;
  endsLocal: string;
  opensMinutesBefore: number;
  closesMinutesAfter: number;
  links: Record<LinkKind, string | null>;
  recordingAvailableUntil: string | null;
  recordingUntilLabel: string | null;
};

export type StaffOnlineSetup = {
  format: OnlineEventFormat;
  fallbackInstructions: string | null;
  timezone: string;
  youth: boolean;
  sessions: StaffSessionView[];
};

export async function requireOnlineSessionsOn(eventId: string) {
  if (!(await isModuleEnabled(eventId, ONLINE_MODULE_KEY))) {
    throw new OnlineSessionError("MODULE_OFF", "Online sessions are off for this event.");
  }
}

async function loadEvent(client: Pick<ReturnType<typeof getPrisma>, "event">, eventId: string) {
  const event = await client.event.findUnique({
    where: { id: eventId },
    select: { timezone: true, audience: true, checksAdultBackgrounds: true },
  });
  if (!event) throw new OnlineSessionError("NOT_FOUND", "That event no longer exists.");
  return { timezone: event.timezone, youth: isYouthEvent(event) };
}

export async function loadStaffOnlineSetup(eventId: string, now = new Date()): Promise<StaffOnlineSetup> {
  const prisma = getPrisma();
  const event = await loadEvent(prisma, eventId);
  const [settings, rows] = await Promise.all([
    prisma.onlineEventSettings.findUnique({ where: { eventId }, select: { format: true, fallbackInstructions: true } }),
    prisma.onlineSession.findMany({ where: { eventId }, orderBy: [{ startsAt: "asc" }, { id: "asc" }], select: staffSessionSelect }),
  ]);
  return {
    format: settings?.format ?? DEFAULT_ONLINE_FORMAT,
    fallbackInstructions: settings?.fallbackInstructions ?? null,
    timezone: event.timezone,
    youth: event.youth,
    sessions: rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      whenLabel: formatSessionWhen(row, event.timezone),
      phase: sessionPhase(row, now),
      startsLocal: instantToLocal(row.startsAt, event.timezone),
      endsLocal: instantToLocal(row.endsAt, event.timezone),
      opensMinutesBefore: row.opensMinutesBefore,
      closesMinutesAfter: row.closesMinutesAfter,
      links: { join: row.joinUrlHint, host: row.hostUrlHint, recording: event.youth ? null : row.recordingUrlHint },
      recordingAvailableUntil: event.youth ? null : row.recordingAvailableUntil,
      recordingUntilLabel: !event.youth && row.recordingAvailableUntil ? formatLastDay(row.recordingAvailableUntil, { year: true }) : null,
    })),
  };
}

export async function saveOnlineSettings(eventId: string, actorUserId: string, body: unknown) {
  const input = settingsSchema.parse(body);
  await getPrisma().$transaction(async (tx) => {
    const before = await tx.onlineEventSettings.findUnique({ where: { eventId }, select: { format: true, fallbackInstructions: true } });
    const changedFields = (["format", "fallbackInstructions"] as const).filter((field) =>
      (before?.[field] ?? (field === "format" ? DEFAULT_ONLINE_FORMAT : null)) !== input[field]);
    await tx.onlineEventSettings.upsert({ where: { eventId }, create: { eventId, ...input }, update: input });
    if (changedFields.length === 0) return;
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "ONLINE_SETTINGS_UPDATED",
      entityType: "OnlineEventSettings",
      entityId: eventId,
      summary: "Updated the online session settings.",
      metadata: { eventId, changedFields },
    }, tx);
  });
}

type Window = { startsAt: Date; endsAt: Date };

/**
 * The instants to store. A time that is left out, or sent back unchanged, keeps the stored instant: in the repeated
 * autumn hour the same wall-clock time names two instants.
 */
function readTimes(local: { startsAt?: string; endsAt?: string }, timeZone: string, current?: Window): Window {
  const read = (value: string | undefined, stored: Date | undefined) =>
    stored && (value === undefined || value === instantToLocal(stored, timeZone)) ? stored : value ? localToInstant(value, timeZone) : null;
  const startsAt = read(local.startsAt, current?.startsAt);
  const endsAt = read(local.endsAt, current?.endsAt);
  if (!startsAt || !endsAt) throw new OnlineSessionError("INVALID", "Enter a real date and time.");
  if (endsAt <= startsAt) throw new OnlineSessionError("INVALID", "The session must end after it starts.");
  return { startsAt, endsAt };
}

/** A host link is privileged, so it may not be the link attendees are given. */
function assertHostLinkDistinct(links: Record<LinkKind, string | null>) {
  if (!links.host) return;
  if ((links.join && sameLink(links.host, links.join)) || (links.recording && sameLink(links.host, links.recording))) {
    throw new OnlineSessionError("INVALID", "The host link must be different from the join and recording links, because attendees are given those.");
  }
}

function assertRecordingAllowed(input: {
  youth: boolean;
  adding: boolean;
  hasRecording: boolean;
  until: string | null;
  endsAt: Date;
  timeZone: string;
}) {
  if (input.youth && input.adding) {
    throw new OnlineSessionError("INVALID", "Recording links aren't offered for club events or events that check adults' backgrounds.");
  }
  if (input.hasRecording && !input.until) {
    throw new OnlineSessionError("INVALID", "Choose the last day the recording is available.");
  }
  if (input.hasRecording && input.until && input.until < instantToLocal(input.endsAt, input.timeZone).slice(0, 10)) {
    throw new OnlineSessionError("INVALID", "The recording's last day can't be before the session ends.");
  }
}

export async function createOnlineSession(eventId: string, actorUserId: string, body: unknown) {
  const input = createSessionSchema.parse(body);
  return getPrisma().$transaction(async (tx) => {
    const event = await loadEvent(tx, eventId);
    const times = readTimes(input, event.timezone);
    const links = { join: input.joinUrl ?? null, host: input.hostUrl ?? null, recording: input.recordingUrl ?? null };
    assertHostLinkDistinct(links);
    const until = event.youth ? null : input.recordingAvailableUntil ?? null;
    assertRecordingAllowed({ youth: event.youth, adding: Boolean(links.recording), hasRecording: Boolean(links.recording), until, endsAt: times.endsAt, timeZone: event.timezone });
    const session = await tx.onlineSession.create({
      data: {
        eventId,
        title: input.title,
        description: input.description ?? null,
        ...times,
        opensMinutesBefore: input.opensMinutesBefore,
        closesMinutesAfter: input.closesMinutesAfter,
        recordingAvailableUntil: until,
        ...sealedLinkColumns("join", links.join),
        ...sealedLinkColumns("host", links.host),
        ...sealedLinkColumns("recording", links.recording),
      },
      select: { id: true },
    });
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "ONLINE_SESSION_CREATED",
      entityType: "OnlineSession",
      entityId: session.id,
      summary: "Added an online session.",
      metadata: { eventId, sessionId: session.id },
    }, tx);
    return session;
  });
}

export async function updateOnlineSession(eventId: string, sessionId: string, actorUserId: string, body: unknown) {
  const input = updateSessionSchema.parse(body);
  await getPrisma().$transaction(async (tx) => {
    // Two edits take turns, so the host-is-not-the-join-link check always sees the final pair.
    await tx.$queryRaw`SELECT "id" FROM "OnlineSession" WHERE "id" = ${sessionId} AND "eventId" = ${eventId} FOR UPDATE`;
    const current = await tx.onlineSession.findFirst({ where: { id: sessionId, eventId }, select: staffSessionSelect });
    if (!current) throw new OnlineSessionError("NOT_FOUND", "That session no longer exists.");
    const event = await loadEvent(tx, eventId);
    const times = readTimes(input, event.timezone, { startsAt: current.startsAt, endsAt: current.endsAt });

    const saved: Record<LinkKind, string | null> = { join: current.joinUrlHint, host: current.hostUrlHint, recording: current.recordingUrlHint };
    const changes: Record<LinkKind, string | null | undefined> = { join: input.joinUrl, host: input.hostUrl, recording: input.recordingUrl };
    const changedKinds = linkKinds.filter((kind) => typeof changes[kind] === "string" || (changes[kind] === null && saved[kind] !== null));
    // Compare the links as they will be after this save, reading the unchanged ones back.
    if (changedKinds.some((kind) => typeof changes[kind] === "string")) {
      const after = {} as Record<LinkKind, string | null>;
      for (const kind of linkKinds) {
        const change = changes[kind];
        after[kind] = change !== undefined ? change : saved[kind] ? (await readLink(tx, eventId, sessionId, kind))?.url ?? null : null;
      }
      assertHostLinkDistinct(after);
    }

    const until = input.recordingAvailableUntil !== undefined ? input.recordingAvailableUntil : current.recordingAvailableUntil;
    const hasRecording = input.recordingUrl !== undefined ? input.recordingUrl !== null : current.recordingUrlHint !== null;
    assertRecordingAllowed({
      youth: event.youth,
      adding: typeof input.recordingUrl === "string",
      // A youth event's older recording is never served, so it does not hold up an unrelated edit.
      hasRecording: hasRecording && !event.youth,
      until,
      endsAt: times.endsAt,
      timeZone: event.timezone,
    });

    const next = {
      title: input.title ?? current.title,
      description: input.description !== undefined ? input.description : current.description,
      ...times,
      opensMinutesBefore: input.opensMinutesBefore ?? current.opensMinutesBefore,
      closesMinutesAfter: input.closesMinutesAfter ?? current.closesMinutesAfter,
      recordingAvailableUntil: hasRecording ? until ?? current.recordingAvailableUntil : until,
    };
    const changedFields: string[] = (Object.keys(next) as (keyof typeof next)[]).filter((field) => {
      const before = current[field];
      const after = next[field];
      return before instanceof Date && after instanceof Date ? before.getTime() !== after.getTime() : before !== after;
    });
    changedFields.push(...changedKinds.map((kind) => `${kind}Url`));
    if (changedFields.length === 0) return;
    await tx.onlineSession.update({
      where: { id: sessionId },
      data: {
        ...next,
        ...Object.assign({}, ...changedKinds.map((kind) => sealedLinkColumns(kind, changes[kind] ?? null))),
      },
      select: { id: true },
    });
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "ONLINE_SESSION_UPDATED",
      entityType: "OnlineSession",
      entityId: sessionId,
      summary: "Updated an online session.",
      metadata: { eventId, sessionId, changedFields },
    }, tx);
  });
}

export async function deleteOnlineSession(eventId: string, sessionId: string, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    const removed = await tx.onlineSession.deleteMany({ where: { id: sessionId, eventId } });
    if (removed.count === 0) throw new OnlineSessionError("NOT_FOUND", "That session no longer exists.");
    await writeAuditLog({
      eventId,
      actorUserId,
      action: "ONLINE_SESSION_DELETED",
      entityType: "OnlineSession",
      entityId: sessionId,
      summary: "Deleted an online session.",
      metadata: { eventId, sessionId },
    }, tx);
  });
}

/** Opens one saved link for a staff member who asked for it. The request is audited; the link is not. */
export async function revealLink(eventId: string, sessionId: string, actorUserId: string, kind: LinkKind) {
  const prisma = getPrisma();
  const event = await loadEvent(prisma, eventId);
  const found = kind === "recording" && event.youth ? null : await readLink(prisma, eventId, sessionId, kind);
  if (!found?.url) throw new OnlineSessionError("NOT_FOUND", "No link is saved there.");
  await writeAuditLog({
    eventId,
    actorUserId,
    action: "ONLINE_SESSION_LINK_VIEWED",
    entityType: "OnlineSession",
    entityId: sessionId,
    summary: "Showed a saved online session link.",
    metadata: { eventId, sessionId, kind },
  });
  return found.url;
}
