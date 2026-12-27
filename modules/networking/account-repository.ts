import "server-only";

import type { Prisma } from "@prisma/client";
import { effectiveEventEnd, eventEndSelect, mayStillBeOpen } from "@/modules/attendee-event-retention/event-end";
import { getPrisma } from "@/lib/prisma";
import { paginate } from "@/lib/pagination";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { formatInTimeZone } from "@/modules/calendar/conference-format";
import { wallTimeToInstant, zoneOffsetMs } from "@/modules/communications/scheduled-email-domain";
import { findAdultSelvesAtEvent } from "@/modules/event-adults/repository";
import { EVENT_ARCHIVED_SELF_SERVICE_MESSAGE, isArchivedReadOnly } from "@/modules/events/archived-read-only";
import {
  meetingRequestSchema, meetingResponseSchema, NETWORKING_MODULE_KEY, NOT_ELIGIBLE_MESSAGE, PENDING_REQUESTS_MAX, PEOPLE_PAGE_SIZE,
  PERSON_GONE_MESSAGE, profileInputSchema, REQUESTS_PER_PERSON_MAX, safetySchema, searchWords, TIME_TAKEN_MESSAGE,
  UNAVAILABLE_MESSAGE, withdrawProfileSchema, type MeetingStatus,
} from "@/modules/networking/domain";
import { NetworkingError } from "@/modules/networking/errors";
import { lockNetworkingAccounts as lockAccounts } from "@/modules/networking/locks";
import { loadPersonTrees } from "@/modules/people/person-tree";

/**
 * The attendee side of networking (#87). Every read and write re-checks that the module is on, that the signed-in
 * person is an adult registered for the event and that they opted in, and every other person shown passes the same
 * checks at that moment. The one exception is taking your own profile back, which always works.
 * Leaving keeps a blank row, so a report can still be filed (and acted on) after either person has left.
 * Nothing here returns an email, a phone number or anything from a registration.
 */

type Account = { id: string; verifiedEmail: string };
type Client = Prisma.TransactionClient;

const moduleOn = { modules: { some: { moduleKey: NETWORKING_MODULE_KEY } } } as const;
const profileSelect = { id: true, attendeeAccountId: true, displayName: true, headline: true, interests: true, church: true } as const;
type ProfileRow = { id: string; attendeeAccountId: string; displayName: string; headline: string; interests: string; church: string };

const liveRegistration = ["SUBMITTED", "CONFIRMED", "WAITLISTED"] as ("SUBMITTED" | "CONFIRMED" | "WAITLISTED")[];
const eventSelect = { id: true, name: true, startsAt: true, endsAt: true, timezone: true, archivedAt: true, isBillingContainer: true } as const;
/** A profile someone is taking part with: not left, not removed. */
const active = { removedAt: null, withdrawnAt: null } as const;

/** The event, if the module is on there, with `endsAt` as the moment networking closes. */
async function moduleEvent(client: Client, eventId: string) {
  const event = await client.event.findFirst({ where: { id: eventId, ...moduleOn }, select: { ...eventSelect, ...eventEndSelect } });
  return event && { ...event, endsAt: effectiveEventEnd(event) };
}
/**
 * For a change that needs a live event: networking closes when it ends, and an archived one is view-only (#159) and says so.
 */
async function openEventForChange(client: Client, eventId: string) {
  const event = await moduleEvent(client, eventId);
  if (isArchivedReadOnly(event)) throw new NetworkingError("UNAVAILABLE", EVENT_ARCHIVED_SELF_SERVICE_MESSAGE);
  if (!event || event.endsAt < new Date()) throw new NetworkingError("UNAVAILABLE", UNAVAILABLE_MESSAGE);
  return event;
}

/** Whether staff removed this account, or any account of the same person, from the event's networking. */
async function removedHere(client: Client, eventId: string, accountId: string, personIds: readonly string[]) {
  return Boolean(await client.networkingProfile.findFirst({
    where: { eventId, removedAt: { not: null }, OR: [{ attendeeAccountId: accountId }, { personId: { in: [...personIds] } }] },
    select: { id: true },
  }));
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
  const removed = new Set((await client.networkingProfile.findMany({ where: { eventId, removedAt: { not: null } }, select: { personId: true } })).map((row) => row.personId));
  return candidates.filter((profile) => {
    const self = adults.get(profile.attendeeAccountId);
    return self !== undefined && !self.personIds.some((personId) => removed.has(personId));
  });
}

async function visibleByAccount(client: Client, eventId: string, viewerId: string, accountIds: string[]) {
  if (accountIds.length === 0) return new Map<string, ProfileRow>();
  const profiles = await client.networkingProfile.findMany({ where: { eventId, ...active, attendeeAccountId: { in: accountIds } }, select: profileSelect });
  return new Map((await visibleProfiles(client, eventId, viewerId, profiles)).map((profile) => [profile.attendeeAccountId, profile]));
}

async function adultSelf(client: Client, account: Account, eventId: string) {
  return (await findAdultSelvesAtEvent(client, [account], eventId)).get(account.id) ?? null;
}

/** Module on, adult registered here, opted in and not removed: what every networking action needs. */
async function requireParticipant(client: Client, account: Account, eventId: string) {
  const event = await openEventForChange(client, eventId);
  const self = await adultSelf(client, account, eventId);
  if (!self) throw new NetworkingError("NOT_ELIGIBLE", NOT_ELIGIBLE_MESSAGE);
  const profile = await client.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id, ...active }, select: profileSelect });
  if (!profile || await removedHere(client, eventId, account.id, self.personIds)) throw new NetworkingError("NOT_ELIGIBLE", "Join networking for this event first.");
  return { event, profile };
}

export async function saveProfile(account: Account, raw: unknown) {
  const { eventId, displayName, headline, interests, church } = profileInputSchema.parse(raw);
  const values = { displayName, headline, interests, church };
  await getPrisma().$transaction(async (tx) => {
    await lockAccounts(tx, [account.id]);
    await openEventForChange(tx, eventId);
    const self = await adultSelf(tx, account, eventId);
    if (!self) throw new NetworkingError("NOT_ELIGIBLE", NOT_ELIGIBLE_MESSAGE);
    if (await removedHere(tx, eventId, account.id, self.personIds)) throw new NetworkingError("NOT_ELIGIBLE", "The event team removed this profile from networking. Ask them if you think that is a mistake.");
    const where = { eventId_attendeeAccountId: { eventId, attendeeAccountId: account.id } };
    const existing = await tx.networkingProfile.findUnique({ where, select: { id: true, withdrawnAt: true } });
    const profile = await tx.networkingProfile.upsert({
      where,
      create: { eventId, attendeeAccountId: account.id, personId: self.personId, ...values },
      update: { personId: self.personId, withdrawnAt: null, ...values },
      select: { id: true },
    });
    if (!existing || existing.withdrawnAt) {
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
    const profile = await tx.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id, withdrawnAt: null }, select: { id: true, removedAt: true } });
    if (!profile) throw new NetworkingError("NOT_FOUND", "You aren't in networking for this event.");
    await tx.networkingMeeting.updateMany({
      where: { eventId, status: { in: ["PENDING", "ACCEPTED"] }, OR: [{ requesterAccountId: account.id }, { inviteeAccountId: account.id }] },
      data: { status: "CANCELLED" },
    });
    // The text goes; the blank row stays so a report can still be made. A staff removal is already blank.
    if (!profile.removedAt) {
      await tx.networkingProfile.update({ where: { id: profile.id }, data: { displayName: "", headline: "", interests: "", church: "", withdrawnAt: new Date() } });
    }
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
    const target = await tx.networkingProfile.findFirst({ where: { id: input.profileId, eventId, ...active }, select: { attendeeAccountId: true } });
    await lockAccounts(tx, [account.id, ...(target ? [target.attendeeAccountId] : [])]);
    const { event, profile } = await requireParticipant(tx, account, eventId);
    const other = target?.attendeeAccountId;
    // Their profile as it is now, inside the locks.
    const shown = other ? (await visibleByAccount(tx, eventId, account.id, [other])).get(other) : undefined;
    if (!other || !shown) throw new NetworkingError("NOT_FOUND", PERSON_GONE_MESSAGE);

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
    const sent = await tx.networkingMeeting.findMany({ where: { eventId, requesterAccountId: account.id }, select: { inviteeAccountId: true, status: true } });
    const toThem = sent.filter((meeting) => meeting.inviteeAccountId === other);
    if (toThem.some((meeting) => meeting.status === "PENDING")) throw new NetworkingError("CONFLICT", "You already have a request waiting with this person.");
    if (toThem.length >= REQUESTS_PER_PERSON_MAX) throw new NetworkingError("LIMIT", "You can't send this person another request for this event.");
    if (sent.filter((meeting) => meeting.status === "PENDING").length >= PENDING_REQUESTS_MAX) {
      throw new NetworkingError("LIMIT", `You have ${PENDING_REQUESTS_MAX} requests waiting. Cancel one or wait for an answer.`);
    }
    // After the caps, so someone at their limit can't keep testing when the other person is busy.
    if (await timeTaken(tx, [account.id, other], { startsAt, endsAt })) throw new NetworkingError("CONFLICT", TIME_TAKEN_MESSAGE, "startsAt");
    await tx.networkingMeeting.create({
      data: { eventId, requesterAccountId: account.id, inviteeAccountId: other, requesterName: profile.displayName, inviteeName: shown.displayName, spotId: input.spotId, startsAt, endsAt },
    });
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

const cannotReach = () => new NetworkingError("NOT_FOUND", PERSON_GONE_MESSAGE);

/**
 * Blocking needs the person to be taking part. Reporting does not: it works after either person left, was blocked or
 * stopped being eligible, or the event ended, for anyone who joined this event, about someone listed there or in one of
 * their own meetings. Both answer the same way whatever became of the other person.
 */
export async function blockOrReport(account: Account, raw: unknown) {
  const input = safetySchema.parse(raw);
  const { eventId } = input;
  await getPrisma().$transaction(async (tx) => {
    const own = [{ requesterAccountId: account.id }, { inviteeAccountId: account.id }];
    const findMeeting = () => tx.networkingMeeting.findFirst({ where: { id: input.meetingId, eventId, OR: own }, select: { requesterAccountId: true, inviteeAccountId: true, requesterName: true, inviteeName: true } });
    let meeting = input.meetingId ? await findMeeting() : null;
    const listed = input.profileId ? await tx.networkingProfile.findFirst({ where: { id: input.profileId, eventId }, select: { attendeeAccountId: true } }) : null;
    const sent = meeting?.requesterAccountId === account.id;
    const other = meeting ? (sent ? meeting.inviteeAccountId : meeting.requesterAccountId) : listed?.attendeeAccountId;
    if (!other || other === account.id) throw cannotReach();
    await lockAccounts(tx, [account.id, other]);
    // Read again for the names: anonymizing clears them under the same locks.
    if (meeting) meeting = await findMeeting();

    if (input.action === "report") {
      if (!await moduleEvent(tx, eventId)) throw new NetworkingError("UNAVAILABLE", UNAVAILABLE_MESSAGE);
      const mine = await tx.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id }, select: { displayName: true } });
      if (!mine) throw cannotReach();
      const theirs = await tx.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: other }, select: { displayName: true, personId: true } });
      const personId = theirs?.personId ?? (await tx.attendeeAccountPersonLink.findUnique({ where: { accountId: other }, select: { personId: true } }))?.personId ?? "";
      await tx.networkingReport.create({
        data: {
          eventId, reporterAccountId: account.id, reportedAccountId: other, reportedPersonId: personId,
          reporterName: mine.displayName || (meeting ? (sent ? meeting.requesterName : meeting.inviteeName) : "") || "Someone who left networking",
          reportedName: theirs?.displayName || (meeting ? (sent ? meeting.inviteeName : meeting.requesterName) : "") || "Someone who left networking",
          reason: input.reason,
        },
      });
    } else {
      await requireParticipant(tx, account, eventId);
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

/**
 * The accounts behind these profiles, only for those the viewer sees in the people list now (the list's own rules: module
 * open, viewer joined and not removed, the other person visible). Never sent to the browser.
 */
export async function visibleProfileAccounts(account: Account, eventId: string, profileIds: string[]) {
  const result = new Map<string, string>();
  if (profileIds.length === 0) return result;
  const client = getPrisma();
  const event = await moduleEvent(client, eventId);
  if (!event || event.endsAt < new Date() || isArchivedReadOnly(event)) return result;
  const self = await adultSelf(client, account, eventId);
  if (!self || await removedHere(client, eventId, account.id, self.personIds)) return result;
  if (!await client.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id, ...active }, select: { id: true } })) return result;
  const profiles = await client.networkingProfile.findMany({ where: { eventId, ...active, id: { in: profileIds } }, select: profileSelect });
  for (const profile of await visibleProfiles(client, eventId, account.id, profiles)) result.set(profile.id, profile.attendeeAccountId);
  return result;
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
  return rows.map((row) => {
    const other = visible.get(otherId(row));
    return {
      id: row.id,
      when: whenText(row.startsAt, event.timezone),
      spot: row.spot.name,
      status: (other ? row.status : "CANCELLED") as MeetingStatus,
      withName: other?.displayName ?? null,
      direction: row.requesterAccountId === accountId ? "sent" as const : "received" as const,
    };
  });
}

/** "YYYY-MM-DDTHH:MM" in the event's zone, for a date-and-time box's limits. */
function wallValue(value: Date, timeZone: string) {
  return new Date(value.getTime() + zoneOffsetMs(value.getTime(), timeZone)).toISOString().slice(0, 16);
}

/** The viewer's past meetings with no names, so they can still report one after they can no longer take part. */
async function pastMeetings(client: Client, accountId: string, event: { id: string; timezone: string }) {
  const rows = await client.networkingMeeting.findMany({
    where: { eventId: event.id, OR: [{ requesterAccountId: accountId }, { inviteeAccountId: accountId }] },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    select: { id: true, startsAt: true, status: true, spot: { select: { name: true } } },
  });
  return rows.map((row) => ({ id: row.id, when: whenText(row.startsAt, event.timezone), spot: row.spot.name, status: row.status as MeetingStatus }));
}

/**
 * Everything one event's networking page shows. `open` is false when the module is off, the event has ended or the
 * person isn't an adult registered there; then only their past meetings (to report) and whether they still have a
 * profile to take back are returned.
 */
export async function loadNetworking(account: Account, eventId: string, query: { q?: string; page?: number } = {}) {
  const client = getPrisma();
  const [on, anyEvent, own] = await Promise.all([
    moduleEvent(client, eventId),
    client.event.findUnique({ where: { id: eventId }, select: { name: true } }),
    client.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: account.id }, select: { ...profileSelect, removedAt: true, withdrawnAt: true } }),
  ]);
  const event = on && on.endsAt >= new Date() && !isArchivedReadOnly(on) ? on : null;
  const self = event ? await adultSelf(client, account, eventId) : null;
  const joined = Boolean(own && !own.removedAt && !own.withdrawnAt);
  // Past meetings are for reporting, which needs the module on and someone who once joined.
  const past = async () => (on && own ? pastMeetings(client, account.id, on) : []);
  if (!event || !self) {
    // Nothing about an event this person has no part in.
    if (!own) return null;
    return { open: false as const, eventName: anyEvent?.name ?? "", hasProfile: joined, removed: Boolean(own.removedAt), past: await past() };
  }
  const removed = Boolean(own?.removedAt) || await removedHere(client, eventId, account.id, self.personIds);
  const base = { open: true as const, eventName: event.name, hasProfile: joined && !removed, removed };
  if (!own || !joined || removed) return { ...base, profile: null, past: await past() };

  const words = searchWords(query.q ?? "");
  const matches = await client.networkingProfile.findMany({
    where: {
      eventId,
      ...active,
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

export type NetworkingListing = {
  eventId: string;
  eventName: string;
  joined: boolean;
  /** They may take part now. */
  open: boolean;
  removed: boolean;
  /** The event's page exists for them: the module is on. */
  canOpen: boolean;
};

/** The events this person can open networking for: ones they joined at some point, and module-on events they may join. */
export async function listNetworkingEvents(account: Account, now = new Date()): Promise<NetworkingListing[]> {
  const client = getPrisma();
  const [own, joinable] = await Promise.all([
    client.networkingProfile.findMany({
      where: { attendeeAccountId: account.id },
      select: { eventId: true, removedAt: true, withdrawnAt: true, event: { select: { name: true, modules: { where: { moduleKey: NETWORKING_MODULE_KEY }, select: { id: true } } } } },
    }),
    client.event.findMany({ where: { ...moduleOn, ...mayStillBeOpen(now), archivedAt: null }, orderBy: [{ startsAt: "asc" }, { id: "asc" }], select: { id: true, name: true, ...eventEndSelect } }),
  ]);
  const events = new Map<string, NetworkingListing>();
  for (const event of joinable.filter((candidate) => effectiveEventEnd(candidate) >= now)) {
    const self = await adultSelf(client, account, event.id);
    if (!self) continue;
    const removed = await removedHere(client, event.id, account.id, self.personIds);
    events.set(event.id, { eventId: event.id, eventName: event.name, joined: false, open: !removed, removed, canOpen: true });
  }
  for (const profile of own) {
    const listed = events.get(profile.eventId);
    const removed = Boolean(profile.removedAt) || Boolean(listed?.removed);
    events.set(profile.eventId, {
      eventId: profile.eventId,
      eventName: profile.event.name,
      joined: !removed && !profile.withdrawnAt,
      open: !removed && Boolean(listed?.open),
      removed,
      canOpen: profile.event.modules.length > 0,
    });
  }
  return [...events.values()];
}

/**
 * Whether to show the Networking tab. It runs on every account page, so it asks only whether there is something to
 * open: a profile row of theirs, or their own registration at an upcoming event with the module on. The page itself
 * applies the age rule.
 */
export async function hasNetworkingTab(account: Account, now = new Date()) {
  const client = getPrisma();
  if (await client.networkingProfile.findFirst({ where: { attendeeAccountId: account.id }, select: { id: true } })) return true;
  const link = await client.attendeeAccountPersonLink.findUnique({ where: { accountId: account.id }, select: { personId: true } });
  const person = link
    ? { id: { in: [...(await loadPersonTrees(client, [link.personId])).get(link.personId)!] } }
    : { normalizedEmail: account.verifiedEmail.trim().toLowerCase() };
  const attendees = await client.registrationAttendee.findMany({
    where: { person, registration: { status: { in: liveRegistration } }, event: { ...moduleOn, ...mayStillBeOpen(now), archivedAt: null } },
    select: { event: { select: eventEndSelect } },
  });
  return attendees.some(({ event }) => effectiveEventEnd(event) >= now);
}

/**
 * For the event hub: whether to offer networking there, and the accepted meetings. Null when the module is off, the
 * event has ended, or the person may not take part (including one staff removed).
 */
export async function hubNetworking(account: Account, eventSlug: string, now = new Date()) {
  const client = getPrisma();
  const event = await client.event.findFirst({ where: { slug: eventSlug, ...moduleOn, archivedAt: null }, select: { id: true, ...eventEndSelect } });
  if (!event || effectiveEventEnd(event) < now) return null;
  const self = await adultSelf(client, account, event.id);
  if (!self || await removedHere(client, event.id, account.id, self.personIds)) return null;
  const joined = await client.networkingProfile.findFirst({ where: { eventId: event.id, attendeeAccountId: account.id, ...active }, select: { id: true } });
  const meetings = joined ? (await meetingViews(client, account.id, event)).filter((meeting) => meeting.status === "ACCEPTED") : [];
  return { eventId: event.id, joined: Boolean(joined), meetings };
}
