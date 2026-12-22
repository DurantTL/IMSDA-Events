import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { paginate } from "@/lib/pagination";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { formatInTimeZone } from "@/modules/calendar/conference-format";
import { wallTimeToInstant, zoneOffsetMs } from "@/modules/communications/scheduled-email-domain";
import { findAdultSelvesAtEvent } from "@/modules/event-adults/repository";
import {
  meetingRequestSchema, meetingResponseSchema, NETWORKING_MODULE_KEY, NOT_ELIGIBLE_MESSAGE, PENDING_REQUESTS_MAX, PEOPLE_PAGE_SIZE,
  PERSON_GONE_MESSAGE, profileInputSchema, REQUESTS_PER_PERSON_MAX, safetySchema, searchWords, TIME_TAKEN_MESSAGE,
  UNAVAILABLE_MESSAGE, withdrawProfileSchema, type MeetingStatus,
} from "@/modules/networking/domain";
import { NetworkingError } from "@/modules/networking/errors";

/**
 * The attendee side of networking (#87). Every read and write re-checks that the module is on, that the signed-in
 * person is an adult registered for the event and that they opted in, and every other person shown passes the same
 * checks at that moment. The one exception is taking your own profile back, which always works.
 * Nothing here returns an email, a phone number or anything from a registration.
 */

type Account = { id: string; verifiedEmail: string };
type Client = Prisma.TransactionClient;

const moduleOn = { modules: { some: { moduleKey: NETWORKING_MODULE_KEY } } } as const;
const profileSelect = { id: true, attendeeAccountId: true, displayName: true, headline: true, interests: true, church: true } as const;
type ProfileRow = { id: string; attendeeAccountId: string; displayName: string; headline: string; interests: string; church: string };

async function liveEvent(client: Client, eventId: string) {
  return client.event.findFirst({ where: { id: eventId, ...moduleOn }, select: { id: true, name: true, startsAt: true, endsAt: true, timezone: true } });
}

/** Serializes everything that changes what is true between people: one transaction-scoped lock per account, in id order. */
async function lockAccounts(tx: Client, accountIds: readonly string[]) {
  for (const accountId of [...new Set(accountIds)].sort()) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`networking:${accountId}`}, 0))`;
  }
}

/** Accounts hidden from this one by a block, whichever of the two made it. */
async function blockedWith(client: Client, accountId: string) {
  const rows = await client.networkingBlock.findMany({
    where: { OR: [{ blockerAccountId: accountId }, { blockedAccountId: accountId }] },
    select: { blockerAccountId: true, blockedAccountId: true },
  });
  return new Set(rows.map((row) => (row.blockerAccountId === accountId ? row.blockedAccountId : row.blockerAccountId)));
}

/** Of these profiles, the ones this viewer may see right now: not blocked, the account usable, and still an adult registered here. */
async function visibleProfiles(client: Client, eventId: string, viewerId: string, profiles: ProfileRow[]) {
  const blocked = await blockedWith(client, viewerId);
  const candidates = profiles.filter((profile) => profile.attendeeAccountId !== viewerId && !blocked.has(profile.attendeeAccountId));
  if (candidates.length === 0) return [];
  const accounts = await client.attendeeAccount.findMany({
    where: { id: { in: candidates.map((profile) => profile.attendeeAccountId) }, disabledAt: null, emailVerifiedAt: { not: null } },
    select: { id: true, email: true },
  });
  const adults = await findAdultSelvesAtEvent(client, accounts.map((account) => ({ id: account.id, verifiedEmail: account.email })), eventId);
  return candidates.filter((profile) => adults.has(profile.attendeeAccountId));
}

async function visibleByAccount(client: Client, eventId: string, viewerId: string, accountIds: string[]) {
  if (accountIds.length === 0) return new Map<string, ProfileRow>();
  const profiles = await client.networkingProfile.findMany({ where: { eventId, removedAt: null, attendeeAccountId: { in: accountIds } }, select: profileSelect });
  return new Map((await visibleProfiles(client, eventId, viewerId, profiles)).map((profile) => [profile.attendeeAccountId, profile]));
}

async function adultSelf(client: Client, account: Account, eventId: string) {
  return (await findAdultSelvesAtEvent(client, [account], eventId)).get(account.id) ?? null;
}

/** Module on, adult registered here, opted in and not removed: what every networking action needs. */
async function requireParticipant(client: Client, account: Account, eventId: string) {
  const event = await liveEvent(client, eventId);
  if (!event) throw new NetworkingError("UNAVAILABLE", UNAVAILABLE_MESSAGE);
  if (!await adultSelf(client, account, eventId)) throw new NetworkingError("NOT_ELIGIBLE", NOT_ELIGIBLE_MESSAGE);
  const profile = await client.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id, removedAt: null }, select: profileSelect });
  if (!profile) throw new NetworkingError("NOT_ELIGIBLE", "Join networking for this event first.");
  return { event, profile };
}

export async function saveProfile(account: Account, raw: unknown) {
  const { eventId, displayName, headline, interests, church } = profileInputSchema.parse(raw);
  const values = { displayName, headline, interests, church };
  await getPrisma().$transaction(async (tx) => {
    await lockAccounts(tx, [account.id]);
    if (!await liveEvent(tx, eventId)) throw new NetworkingError("UNAVAILABLE", UNAVAILABLE_MESSAGE);
    const self = await adultSelf(tx, account, eventId);
    if (!self) throw new NetworkingError("NOT_ELIGIBLE", NOT_ELIGIBLE_MESSAGE);
    const removed = await tx.networkingProfile.findFirst({
      where: { eventId, removedAt: { not: null }, OR: [{ attendeeAccountId: account.id }, { personId: { in: self.personIds } }] },
      select: { id: true },
    });
    if (removed) throw new NetworkingError("NOT_ELIGIBLE", "The event team removed this profile from networking. Ask them if you think that is a mistake.");
    const where = { eventId_attendeeAccountId: { eventId, attendeeAccountId: account.id } };
    const existing = await tx.networkingProfile.findUnique({ where, select: { id: true } });
    const profile = await tx.networkingProfile.upsert({
      where,
      create: { eventId, attendeeAccountId: account.id, personId: self.personId, ...values },
      update: { personId: self.personId, ...values },
      select: { id: true },
    });
    if (!existing) {
      await writeAuditLog({
        eventId, action: "NETWORKING_OPTED_IN", entityType: "NetworkingProfile", entityId: profile.id,
        summary: "An attendee chose to join networking.", metadata: { attendeeAccountId: account.id },
      }, tx);
    }
  });
}

/** Takes the person's own profile back. No module or age check: removing your own data always works. */
export async function withdrawProfile(account: Account, raw: unknown) {
  const { eventId } = withdrawProfileSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    await lockAccounts(tx, [account.id]);
    const profile = await tx.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id }, select: { id: true, removedAt: true } });
    if (!profile) throw new NetworkingError("NOT_FOUND", "You aren't in networking for this event.");
    await tx.networkingMeeting.updateMany({
      where: { eventId, status: { in: ["PENDING", "ACCEPTED"] }, OR: [{ requesterAccountId: account.id }, { inviteeAccountId: account.id }] },
      data: { status: "CANCELLED" },
    });
    // A staff removal keeps its (already blank) row, so leaving doesn't open the way back in.
    if (!profile.removedAt) await tx.networkingProfile.delete({ where: { id: profile.id } });
    await writeAuditLog({
      eventId, action: "NETWORKING_WITHDRAWN", entityType: "NetworkingProfile", entityId: profile.id,
      summary: "An attendee left networking.", metadata: { attendeeAccountId: account.id },
    }, tx);
  });
}

/**
 * Whether either of these people already has an accepted meeting, at any event, overlapping this time. A meeting with
 * someone who has since dropped out of view no longer counts.
 */
async function timeTaken(tx: Client, accountIds: string[], time: { startsAt: Date; endsAt: Date }, ignoreId?: string) {
  const overlapping = await tx.networkingMeeting.findMany({
    where: {
      status: "ACCEPTED",
      startsAt: { lt: time.endsAt },
      endsAt: { gt: time.startsAt },
      ...(ignoreId ? { id: { not: ignoreId } } : {}),
      OR: [{ requesterAccountId: { in: accountIds } }, { inviteeAccountId: { in: accountIds } }],
    },
    select: { eventId: true, requesterAccountId: true, inviteeAccountId: true },
  });
  for (const meeting of overlapping) {
    const mine = accountIds.includes(meeting.requesterAccountId) ? meeting.requesterAccountId : meeting.inviteeAccountId;
    const other = mine === meeting.requesterAccountId ? meeting.inviteeAccountId : meeting.requesterAccountId;
    if ((await visibleByAccount(tx, meeting.eventId, mine, [other])).has(other)) return true;
  }
  return false;
}

export async function requestMeeting(account: Account, raw: unknown, now = new Date()) {
  const input = meetingRequestSchema.parse(raw);
  const { eventId } = input;
  await getPrisma().$transaction(async (tx) => {
    const target = await tx.networkingProfile.findFirst({ where: { id: input.profileId, eventId, removedAt: null }, select: { attendeeAccountId: true } });
    await lockAccounts(tx, [account.id, ...(target ? [target.attendeeAccountId] : [])]);
    const { event } = await requireParticipant(tx, account, eventId);
    const other = target?.attendeeAccountId;
    if (!other || !(await visibleByAccount(tx, eventId, account.id, [other])).has(other)) throw new NetworkingError("NOT_FOUND", PERSON_GONE_MESSAGE);

    if (!await tx.networkingSpot.findFirst({ where: { id: input.spotId, eventId, isActive: true }, select: { id: true } })) {
      throw new NetworkingError("INVALID", "Pick a place from the list.", "spotId");
    }
    const [date, time] = input.startsAt.split("T") as [string, string];
    const startsAt = wallTimeToInstant({ date, time }, event.timezone).instant;
    const endsAt = new Date(startsAt.getTime() + input.minutes * 60_000);
    if (Number.isNaN(startsAt.getTime()) || startsAt < event.startsAt || endsAt > event.endsAt) {
      throw new NetworkingError("INVALID", "Pick a time during the event.", "startsAt");
    }
    if (startsAt <= now) throw new NetworkingError("INVALID", "Pick a time that hasn't passed.", "startsAt");
    if (await timeTaken(tx, [account.id, other], { startsAt, endsAt })) throw new NetworkingError("CONFLICT", TIME_TAKEN_MESSAGE, "startsAt");

    const sent = await tx.networkingMeeting.findMany({ where: { eventId, requesterAccountId: account.id }, select: { inviteeAccountId: true, status: true } });
    const toThem = sent.filter((meeting) => meeting.inviteeAccountId === other);
    if (toThem.some((meeting) => meeting.status === "PENDING")) throw new NetworkingError("CONFLICT", "You already have a request waiting with this person.");
    if (toThem.length >= REQUESTS_PER_PERSON_MAX) throw new NetworkingError("LIMIT", "You can't send this person another request for this event.");
    if (sent.filter((meeting) => meeting.status === "PENDING").length >= PENDING_REQUESTS_MAX) {
      throw new NetworkingError("LIMIT", `You have ${PENDING_REQUESTS_MAX} requests waiting. Cancel one or wait for an answer.`);
    }
    await tx.networkingMeeting.create({ data: { eventId, requesterAccountId: account.id, inviteeAccountId: other, spotId: input.spotId, startsAt, endsAt } });
  });
}

export async function respondToMeeting(account: Account, raw: unknown, now = new Date()) {
  const input = meetingResponseSchema.parse(raw);
  const gone = () => new NetworkingError("NOT_FOUND", "That meeting request isn't available any more.");
  await getPrisma().$transaction(async (tx) => {
    const where = { id: input.meetingId, eventId: input.eventId, OR: [{ requesterAccountId: account.id }, { inviteeAccountId: account.id }] };
    const select = { id: true, requesterAccountId: true, inviteeAccountId: true, status: true, startsAt: true, endsAt: true } as const;
    const found = await tx.networkingMeeting.findFirst({ where, select });
    if (!found) throw gone();
    await lockAccounts(tx, [found.requesterAccountId, found.inviteeAccountId]);
    await requireParticipant(tx, account, input.eventId);
    // Read again inside the lock: the other person may have just cancelled, blocked or left.
    const meeting = await tx.networkingMeeting.findFirst({ where, select });
    if (!meeting) throw gone();
    const invitee = meeting.inviteeAccountId === account.id;
    const allowed = input.action === "cancel"
      ? meeting.status === "ACCEPTED" || (meeting.status === "PENDING" && !invitee)
      : meeting.status === "PENDING" && invitee;
    if (!allowed) throw gone();
    if (input.action === "accept") {
      const other = meeting.requesterAccountId;
      if (!(await visibleByAccount(tx, input.eventId, account.id, [other])).has(other)) throw gone();
      if (meeting.startsAt <= now) throw new NetworkingError("CONFLICT", "That time has passed.");
      if (await timeTaken(tx, [account.id, other], meeting, meeting.id)) throw new NetworkingError("CONFLICT", TIME_TAKEN_MESSAGE);
    }
    await tx.networkingMeeting.update({
      where: { id: meeting.id },
      data: { status: input.action === "accept" ? "ACCEPTED" : input.action === "decline" ? "DECLINED" : "CANCELLED" },
    });
  });
}

/** Block or report someone the person can see, or anyone they have a meeting record with (so leaving doesn't avoid a report). */
export async function blockOrReport(account: Account, raw: unknown) {
  const input = safetySchema.parse(raw);
  const { eventId } = input;
  await getPrisma().$transaction(async (tx) => {
    const own = [{ requesterAccountId: account.id }, { inviteeAccountId: account.id }];
    const meeting = input.meetingId ? await tx.networkingMeeting.findFirst({ where: { id: input.meetingId, eventId, OR: own }, select: { requesterAccountId: true, inviteeAccountId: true } }) : null;
    const listed = input.profileId ? await tx.networkingProfile.findFirst({ where: { id: input.profileId, eventId, removedAt: null }, select: { attendeeAccountId: true } }) : null;
    const other = meeting ? (meeting.requesterAccountId === account.id ? meeting.inviteeAccountId : meeting.requesterAccountId) : listed?.attendeeAccountId;
    if (!other || other === account.id) throw new NetworkingError("NOT_FOUND", PERSON_GONE_MESSAGE);
    await lockAccounts(tx, [account.id, other]);
    const { profile } = await requireParticipant(tx, account, eventId);
    if (!meeting && !(await visibleByAccount(tx, eventId, account.id, [other])).has(other)) throw new NetworkingError("NOT_FOUND", PERSON_GONE_MESSAGE);

    if (input.action === "report") {
      const theirs = await tx.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: other }, select: { displayName: true, personId: true } });
      // Someone who has left has no profile: their last report, or their person link, still identifies them.
      const personId = theirs?.personId ?? (await tx.attendeeAccountPersonLink.findUnique({ where: { accountId: other }, select: { personId: true } }))?.personId ?? "";
      await tx.networkingReport.create({
        data: {
          eventId, reporterAccountId: account.id, reportedAccountId: other, reportedPersonId: personId,
          reporterName: profile.displayName, reportedName: theirs?.displayName || "Someone who left networking", reason: input.reason,
        },
      });
    }
    if (input.action === "block" || input.alsoBlock) {
      await tx.networkingBlock.upsert({
        where: { blockerAccountId_blockedAccountId: { blockerAccountId: account.id, blockedAccountId: other } },
        create: { eventId, blockerAccountId: account.id, blockedAccountId: other },
        update: {},
      });
      await tx.networkingMeeting.updateMany({
        where: {
          status: { in: ["PENDING", "ACCEPTED"] },
          OR: [{ requesterAccountId: account.id, inviteeAccountId: other }, { requesterAccountId: other, inviteeAccountId: account.id }],
        },
        data: { status: "CANCELLED" },
      });
    }
  });
}

export type MeetingView = {
  id: string;
  when: string;
  spot: string;
  status: MeetingStatus;
  /** Null once the other person is no longer visible; the meeting then only reads as cancelled. */
  withName: string | null;
  direction: "sent" | "received";
};

const whenText = (value: Date, timeZone: string) => formatInTimeZone(value, timeZone, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The viewer's own meetings at one event. A person who dropped out of view (for any reason) reads the same: cancelled, no name. */
async function meetingViews(client: Client, accountId: string, event: { id: string; timezone: string }): Promise<MeetingView[]> {
  const rows = await client.networkingMeeting.findMany({
    where: { eventId: event.id, OR: [{ requesterAccountId: accountId }, { inviteeAccountId: accountId }] },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: { id: true, requesterAccountId: true, inviteeAccountId: true, status: true, startsAt: true, spot: { select: { name: true } } },
  });
  const otherId = (row: (typeof rows)[number]) => (row.requesterAccountId === accountId ? row.inviteeAccountId : row.requesterAccountId);
  const visible = await visibleByAccount(client, event.id, accountId, [...new Set(rows.map(otherId))]);
  return rows.flatMap((row) => {
    const other = visible.get(otherId(row));
    if (!other && row.status === "DECLINED") return [];
    return [{
      id: row.id,
      when: whenText(row.startsAt, event.timezone),
      spot: row.spot.name,
      status: (other ? row.status : "CANCELLED") as MeetingStatus,
      withName: other?.displayName ?? null,
      direction: row.requesterAccountId === accountId ? "sent" as const : "received" as const,
    }];
  });
}

/** "YYYY-MM-DDTHH:MM" in the event's zone, for a date-and-time box's limits. */
function wallValue(value: Date, timeZone: string) {
  return new Date(value.getTime() + zoneOffsetMs(value.getTime(), timeZone)).toISOString().slice(0, 16);
}

/**
 * Everything one event's networking page shows. `open` is false when the module is off or the person isn't an adult
 * registered there; then only whether they still have a profile to take back is returned.
 */
export async function loadNetworking(account: Account, eventId: string, query: { q?: string; page?: number } = {}) {
  const client = getPrisma();
  const [event, anyEvent, own] = await Promise.all([
    liveEvent(client, eventId),
    client.event.findUnique({ where: { id: eventId }, select: { name: true } }),
    client.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id }, select: { ...profileSelect, removedAt: true } }),
  ]);
  const self = event ? await adultSelf(client, account, eventId) : null;
  if (!event || !self) {
    // Nothing about an event this person has no part in.
    if (!own) return null;
    return { open: false as const, eventName: anyEvent?.name ?? "", hasProfile: true };
  }
  const removed = Boolean(own?.removedAt) || Boolean(await client.networkingProfile.findFirst({ where: { eventId, removedAt: { not: null }, personId: { in: self.personIds } }, select: { id: true } }));
  const base = { open: true as const, eventName: event.name, hasProfile: Boolean(own), removed };
  if (!own || removed) return { ...base, profile: null };

  const words = searchWords(query.q ?? "");
  const matches = await client.networkingProfile.findMany({
    where: {
      eventId,
      removedAt: null,
      attendeeAccountId: { not: account.id },
      AND: words.map((word) => ({
        OR: (["displayName", "headline", "interests", "church"] as const).map((field) => ({ [field]: { contains: word, mode: "insensitive" as const } })),
      })),
    },
    orderBy: [{ displayName: "asc" }, { id: "asc" }],
    select: profileSelect,
  });
  const [people, meetings, spots] = await Promise.all([
    visibleProfiles(client, eventId, account.id, matches),
    meetingViews(client, account.id, event),
    client.networkingSpot.findMany({ where: { eventId, isActive: true }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true } }),
  ]);
  const slice = paginate(people, query.page ?? 1, PEOPLE_PAGE_SIZE);
  return {
    ...base,
    profile: { displayName: own.displayName, headline: own.headline, interests: own.interests, church: own.church },
    meetings,
    spots,
    earliest: wallValue(event.startsAt, event.timezone),
    latest: wallValue(event.endsAt, event.timezone),
    timeZone: event.timezone,
    people: { ...slice, items: slice.items.map(({ id, displayName, headline, interests, church }) => ({ id, displayName, headline, interests, church })) },
  };
}

/** The events this person can open networking for: ones they have a profile at, and module-on events they may join. */
export async function listNetworkingEvents(account: Account, now = new Date()) {
  const client = getPrisma();
  const [own, joinable] = await Promise.all([
    client.networkingProfile.findMany({ where: { attendeeAccountId: account.id }, select: { eventId: true, event: { select: { name: true } } } }),
    client.event.findMany({ where: { ...moduleOn, endsAt: { gte: now } }, orderBy: [{ startsAt: "asc" }, { id: "asc" }], select: { id: true, name: true } }),
  ]);
  const events = new Map<string, { eventId: string; eventName: string; joined: boolean; open: boolean }>();
  for (const event of joinable) {
    if (await adultSelf(client, account, event.id)) events.set(event.id, { eventId: event.id, eventName: event.name, joined: false, open: true });
  }
  for (const profile of own) {
    const listed = events.get(profile.eventId);
    events.set(profile.eventId, { eventId: profile.eventId, eventName: profile.event.name, joined: true, open: listed?.open ?? false });
  }
  return [...events.values()];
}

/** For the event hub: whether to offer networking there, and the accepted meetings. Null when the module is off or the person may not take part. */
export async function hubNetworking(account: Account, eventSlug: string) {
  const client = getPrisma();
  const event = await client.event.findFirst({ where: { slug: eventSlug, ...moduleOn }, select: { id: true, timezone: true } });
  if (!event || !await adultSelf(client, account, event.id)) return null;
  const joined = await client.networkingProfile.findFirst({ where: { eventId: event.id, attendeeAccountId: account.id, removedAt: null }, select: { id: true } });
  const meetings = joined ? (await meetingViews(client, account.id, event)).filter((meeting) => meeting.status === "ACCEPTED") : [];
  return { eventId: event.id, joined: Boolean(joined), meetings };
}
