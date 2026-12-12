import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { gateSterlingStatusForAttendees } from "@/modules/background-checks/repository";
import { AttendeePassResolutionError } from "@/modules/checkin/attendee-pass-repository";
import { clubPassTokenPrefix } from "@/modules/checkin/club-pass-token";
import { resolvePassLookupForEvent } from "@/modules/checkin/pass-lookup";
import { formatInTimeZone } from "@/modules/calendar/conference-format";
import { teamLabel } from "@/modules/club-teams/domain";
import { toCsv } from "@/modules/reporting/csv";
import {
  GATE_NAME_OR_PASS_MESSAGE,
  GATE_RESULT_LIMIT,
  STATION_CANCELLED_MESSAGE,
  STATION_INACTIVE_REGISTRATION_MESSAGE,
  gateStateFor,
  stationSummarySuffix,
  type GateArrivalResponse,
  type GateLookupResponse,
  type GateResult,
} from "@/modules/checkin-stations/domain";
import { CheckInStationError, type ResolvedStation } from "@/modules/checkin-stations/repository";
import { StationServiceError } from "@/modules/checkin-stations/service";
import { activeRegistrationStatuses, calendarDateInEventTimeZone } from "@/modules/events/lifecycle";

/**
 * Who is using gate mode: a check-in station (a staff-run device) or an Area Coordinator signed in with their own
 * account in the coordinator portal (#1684). Both get the same lookups, the same minimal answers and the same audit
 * entries; only the "who" in the audit entry and the arrival row differs.
 */
export type GateActor = {
  eventId: string;
  stationId: string | null;
  recordedByUserId: string | null;
  /** What the audit summaries say after the action, e.g. " (check-in station \"Front gate\")". */
  suffix: string;
  /** The audit row's actor (a staff user) and the metadata that names who acted, never a person looked up. */
  actorUserId?: string;
  who: Record<string, unknown>;
};

export function stationGateActor(station: ResolvedStation): GateActor {
  return {
    eventId: station.station.eventId,
    stationId: station.station.id,
    recordedByUserId: station.starter.id,
    suffix: stationSummarySuffix(station.station.label),
    actorUserId: station.starter.id,
    who: { channel: "CHECK_IN_STATION", station: { id: station.station.id, label: station.station.label } },
  };
}

/** An active Area Coordinator using gate mode from the coordinator portal. The route has already proven the grant and the second step. */
export function areaCoordinatorGateActor(eventId: string, attendeeAccountId: string): GateActor {
  return {
    eventId,
    stationId: null,
    recordedByUserId: null,
    suffix: " (Area Coordinator)",
    who: { channel: "AREA_COORDINATOR", actorAttendeeAccountId: attendeeAccountId, viaAreaCoordinator: true },
  };
}

function toGateActor(input: ResolvedStation | GateActor): GateActor {
  return "who" in input ? input : stationGateActor(input);
}

const CLUB_PASS_MESSAGE = "This club pass does not name one person. Search the person's name instead.";

function isToday(at: Date, timeZone: string, now: Date) {
  try {
    return calendarDateInEventTimeZone(at, timeZone) === calendarDateInEventTimeZone(now, timeZone);
  } catch {
    return false;
  }
}

/** "3:42 PM CDT" in the event's own zone, zone named; with the date ("Oct 1, 3:42 PM CDT") when it was not today. */
function gateTimeLabel(at: Date, timeZone: string, now = new Date()) {
  const dated = !isToday(at, timeZone, now);
  const options = dated
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const
    : { hour: "numeric", minute: "2-digit" } as const;
  try {
    return formatInTimeZone(at, timeZone, options);
  } catch {
    return formatInTimeZone(at, "UTC", options);
  }
}

/** Whether staff have gate mode on for this event. Read on every request; nothing is cached. */
export async function isGateModeEnabled(eventId: string) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { checkInGateModeEnabled: true },
  });
  return event?.checkInGateModeEnabled === true;
}

async function requireGateMode(eventId: string) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { checkInGateModeEnabled: true, timezone: true },
  });
  if (!event?.checkInGateModeEnabled) throw new StationServiceError("GATE_MODE_OFF");
  return { timeZone: event.timezone || "UTC" };
}

/**
 * Staff switch gate mode on or off for one event (the caller has already proven MANAGE_CHECK_IN). Setting what it
 * already is changes nothing and writes no audit entry. Turning it off hides gate mode; arrivals already logged stay.
 */
export async function setGateMode(eventId: string, actor: string | { attendeeAccountId: string }, enabled: boolean) {
  const prisma = getPrisma();
  const changed = await prisma.event.updateMany({
    where: { id: eventId, checkInGateModeEnabled: !enabled },
    data: { checkInGateModeEnabled: enabled },
  });
  if (changed.count === 0) {
    const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } });
    if (!event) throw new CheckInStationError("EVENT_NOT_FOUND");
    return { enabled, changed: false };
  }
  await writeAuditLog({
    eventId,
    ...(typeof actor === "string" ? { actorUserId: actor } : {}),
    action: enabled ? "CHECK_IN_GATE_MODE_ENABLED" : "CHECK_IN_GATE_MODE_DISABLED",
    entityType: "Event",
    entityId: eventId,
    summary: enabled ? "Turned on gate mode for check-in stations." : "Turned off gate mode for check-in stations.",
    metadata: typeof actor === "string"
      ? { enabled }
      : { enabled, actorAttendeeAccountId: actor.attendeeAccountId, viaAreaCoordinator: true },
  });
  return { enabled, changed: true };
}

/** Attendee ids of this event's active registrations that a name matches, ordered by name, one more than the limit. */
async function attendeeIdsMatchingName(eventId: string, name: string) {
  const tokens = name.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
  const haystack = Prisma.sql`lower(concat_ws(' ', p."firstName", p."lastName", a."profileSnapshot"->>'firstName', a."profileSnapshot"->>'lastName'))`;
  const conditions = tokens.map((token) => Prisma.sql`position(${token} in ${haystack}) > 0`);
  const rows = await getPrisma().$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT a."id"
    FROM "RegistrationAttendee" a
    JOIN "Person" p ON p."id" = a."personId"
    JOIN "Registration" r ON r."id" = a."registrationId"
    WHERE a."eventId" = ${eventId}
      AND r."status"::text IN (${Prisma.join([...activeRegistrationStatuses])})
      AND ${Prisma.join(conditions, " AND ")}
    ORDER BY lower(coalesce(nullif(a."profileSnapshot"->>'lastName', ''), p."lastName")),
             lower(coalesce(nullif(a."profileSnapshot"->>'firstName', ''), p."firstName")),
             a."id"
    LIMIT ${GATE_RESULT_LIMIT + 1}
  `);
  return rows.map((row) => row.id);
}

function snapshotName(value: unknown, fallback: string, key: "firstName" | "lastName") {
  const snapshot = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const text = snapshot[key];
  return typeof text === "string" && text.trim() ? text.trim() : fallback;
}

/** Builds the minimal result rows for these attendee ids, all inside this event's active registrations. */
async function gateResultsFor(eventId: string, timeZone: string, ids: string[]): Promise<GateResult[]> {
  if (ids.length === 0) return [];
  const now = new Date();
  const attendees = await getPrisma().registrationAttendee.findMany({
    where: { id: { in: ids }, eventId, registration: { status: { in: [...activeRegistrationStatuses] } } },
    select: {
      id: true,
      profileSnapshot: true,
      person: { select: { firstName: true, lastName: true } },
      registration: { select: { clubRegistration: { select: { teamName: true, organization: { select: { name: true } } } } } },
      gateArrivals: { where: { eventId }, orderBy: { arrivedAt: "desc" }, take: 1, select: { arrivedAt: true } },
    },
  });
  const sterling = await gateSterlingStatusForAttendees(eventId, attendees.map((attendee) => attendee.id));
  const rows = attendees.map((attendee) => {
    const firstName = snapshotName(attendee.profileSnapshot, attendee.person.firstName, "firstName");
    const lastName = snapshotName(attendee.profileSnapshot, attendee.person.lastName, "lastName");
    const sterlingCurrent = sterling.has(attendee.id) ? sterling.get(attendee.id) ?? null : null;
    const arrival = attendee.gateArrivals[0];
    return {
      sortKey: `${lastName}\u0000${firstName}`.toLowerCase(),
      result: {
        attendeeId: attendee.id,
        displayName: formatPersonName({ firstName, lastName }),
        clubName: attendee.registration.clubRegistration ? teamLabel(attendee.registration.clubRegistration.organization.name, attendee.registration.clubRegistration.teamName) : null,
        sterlingCurrent,
        state: gateStateFor(sterlingCurrent),
        // Only today's arrival counts at the gate; an earlier day's shows the button again.
        arrivedAtLabel: arrival && isToday(arrival.arrivedAt, timeZone, now) ? gateTimeLabel(arrival.arrivedAt, timeZone, now) : null,
      } satisfies GateResult,
    };
  });
  return rows.sort((a, b) => a.sortKey.localeCompare(b.sortKey)).map((row) => row.result);
}

async function auditGateLookup(
  actor: GateActor,
  method: "PASS" | "NAME",
  attendeeIds: string[],
  outcome: string,
) {
  await writeAuditLog({
    eventId: actor.eventId,
    ...(actor.actorUserId ? { actorUserId: actor.actorUserId } : {}),
    action: "CHECK_IN_GATE_LOOKUP",
    entityType: "Event",
    entityId: actor.eventId,
    summary: `Looked up a person at the gate by ${method === "PASS" ? "pass" : "name"}${actor.suffix}: ${attendeeIds.length} found.`,
    // Never the typed text and never a name: only who the station matched, by id.
    metadata: {
      ...actor.who,
      method,
      outcome,
      resultCount: attendeeIds.length,
      attendeeIds,
    },
  });
}

/**
 * One gate lookup for this station's event: a scanned pass or a typed name. Gate mode is re-checked here on every
 * call. The response carries only name, club, Sterling status for adults at an event that checks, and the latest
 * gate arrival time, never anything else about the person.
 */
export async function gateLookup(
  who: ResolvedStation | GateActor,
  lookup: { kind: "pass" | "name"; value: string },
): Promise<GateLookupResponse> {
  const station = toGateActor(who);
  const eventId = station.eventId;
  const { timeZone } = await requireGateMode(eventId);
  const method = lookup.kind === "pass" ? "PASS" : "NAME";

  let ids: string[];
  let moreAvailable = false;
  if (lookup.kind === "pass") {
    let scanned: string | null;
    try {
      const resolved = await resolvePassLookupForEvent(eventId, { kind: "pass", value: lookup.value });
      // Only a club member's own pass names one person. A club's whole-roster pass never does, even when the roster
      // happens to hold one person.
      const isClubPass = lookup.value.trim().startsWith(`${clubPassTokenPrefix}.`);
      scanned = isClubPass
        ? null
        : ("scannedAttendeeId" in resolved ? resolved.scannedAttendeeId : undefined)
          ?? (resolved.attendees.length === 1 ? resolved.attendees[0].id : null);
    } catch (error) {
      if (error instanceof AttendeePassResolutionError) {
        if (error.code === "REGISTRATION_NOT_ELIGIBLE") {
          await auditGateLookup(station, method, [], "NOT_ELIGIBLE");
          // A registration that exists but is not active is a desk question, not "Not registered" (#1577).
          const status = error.registrationStatus;
          if (status === "CANCELLED" || status === "DRAFT" || status === "WAITLISTED") {
            return {
              outcome: "NEEDS_DESK_REVIEW",
              results: [],
              moreAvailable: false,
              message: status === "CANCELLED" ? STATION_CANCELLED_MESSAGE : STATION_INACTIVE_REGISTRATION_MESSAGE,
            };
          }
          return { outcome: "NOT_REGISTERED", results: [], moreAvailable: false, message: null };
        }
        const expired = error.code === "PASS_EXPIRED";
        await auditGateLookup(station, method, [], expired ? "EXPIRED" : "INVALID");
        throw new StationServiceError(expired ? "PASS_EXPIRED" : "NOT_FOUND");
      }
      throw error;
    }
    if (!scanned) {
      await auditGateLookup(station, method, [], "SEARCH_BY_NAME");
      return { outcome: "SEARCH_BY_NAME", results: [], moreAvailable: false, message: CLUB_PASS_MESSAGE };
    }
    ids = [scanned];
  } else {
    // A confirmation code is not a gate lookup: say so instead of a red "Not registered".
    if (/\d/.test(lookup.value)) {
      await auditGateLookup(station, method, [], "NOT_A_NAME");
      return { outcome: "NAME_OR_PASS_ONLY", results: [], moreAvailable: false, message: GATE_NAME_OR_PASS_MESSAGE };
    }
    const found = await attendeeIdsMatchingName(eventId, lookup.value);
    moreAvailable = found.length > GATE_RESULT_LIMIT;
    ids = found.slice(0, GATE_RESULT_LIMIT);
  }

  const results = await gateResultsFor(eventId, timeZone, ids);
  await auditGateLookup(station, method, results.map((result) => result.attendeeId), results.length > 0 ? "MATCHED" : "NO_MATCH");
  return {
    outcome: results.length > 0 ? "MATCHES" : "NOT_REGISTERED",
    results,
    moreAvailable,
    message: null,
  };
}

/**
 * Notes "arrived at gate" for one person of this event, separate from check-in: it never creates a check-in. A retry
 * with the same key gets the saved time back and writes no second row or audit entry.
 */
export async function recordGateArrival(
  who: ResolvedStation | GateActor,
  input: { attendeeId: string; idempotencyKey: string },
): Promise<GateArrivalResponse> {
  const station = toGateActor(who);
  const eventId = station.eventId;
  const { timeZone } = await requireGateMode(eventId);
  const prisma = getPrisma();

  const existing = await prisma.checkInGateArrival.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    select: { eventId: true, attendeeId: true, arrivedAt: true },
  });
  if (existing) {
    if (existing.eventId !== eventId || existing.attendeeId !== input.attendeeId) throw new StationServiceError("NOT_FOUND");
    return { attendeeId: input.attendeeId, arrivedAtLabel: gateTimeLabel(existing.arrivedAt, timeZone) };
  }

  const attendee = await prisma.registrationAttendee.findFirst({
    where: { id: input.attendeeId, eventId, registration: { status: { in: [...activeRegistrationStatuses] } } },
    select: { id: true },
  });
  if (!attendee) throw new StationServiceError("NOT_FOUND");

  let arrival: { id: string; arrivedAt: Date };
  try {
    arrival = await prisma.checkInGateArrival.create({
      data: {
        eventId,
        attendeeId: attendee.id,
        stationId: station.stationId,
        recordedByUserId: station.recordedByUserId,
        idempotencyKey: input.idempotencyKey,
      },
      select: { id: true, arrivedAt: true },
    });
  } catch (error) {
    // Two taps at once: the other one won the unique key, so hand back its row.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const winner = await prisma.checkInGateArrival.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
        select: { eventId: true, attendeeId: true, arrivedAt: true },
      });
      if (winner && winner.eventId === eventId && winner.attendeeId === attendee.id) {
        return { attendeeId: attendee.id, arrivedAtLabel: gateTimeLabel(winner.arrivedAt, timeZone) };
      }
    }
    throw error;
  }
  await writeAuditLog({
    eventId,
    ...(station.actorUserId ? { actorUserId: station.actorUserId } : {}),
    action: "CHECK_IN_GATE_ARRIVAL_RECORDED",
    entityType: "RegistrationAttendee",
    entityId: attendee.id,
    summary: `Logged an arrival at the gate${station.suffix}.`,
    metadata: {
      ...station.who,
      arrivalId: arrival.id,
    },
  });
  return { attendeeId: attendee.id, arrivedAtLabel: gateTimeLabel(arrival.arrivedAt, timeZone) };
}

/** One logged arrival, for the list: name, club and when. Nothing else about the person. */
export type GateArrivalRow = {
  id: string;
  displayName: string;
  clubName: string | null;
  arrivedAt: string;
  /** In the event's own zone, with the date: "Oct 1, 2026, 3:42 PM CDT". */
  arrivedAtLabel: string;
};

export const GATE_ARRIVAL_LIST_LIMIT = 2000;

function fullTimeLabel(at: Date, timeZone: string) {
  const options = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const;
  try {
    return formatInTimeZone(at, timeZone, options);
  } catch {
    return formatInTimeZone(at, "UTC", options);
  }
}

/**
 * The gate arrival log of one event, newest first (the caller has proven access: MANAGE_CHECK_IN, or an Area Coordinator
 * on a club event). It still lists arrivals after gate mode is switched off: the data is kept. Name, club and time only.
 */
export async function listGateArrivals(eventId: string): Promise<{ arrivals: GateArrivalRow[]; total: number; timeZone: string }> {
  const prisma = getPrisma();
  const [event, total, rows] = await Promise.all([
    prisma.event.findUnique({ where: { id: eventId }, select: { timezone: true } }),
    prisma.checkInGateArrival.count({ where: { eventId } }),
    prisma.checkInGateArrival.findMany({
      where: { eventId },
      orderBy: [{ arrivedAt: "desc" }, { id: "desc" }],
      take: GATE_ARRIVAL_LIST_LIMIT,
      select: {
        id: true,
        arrivedAt: true,
        attendee: {
          select: {
            profileSnapshot: true,
            person: { select: { firstName: true, lastName: true } },
            registration: { select: { clubRegistration: { select: { teamName: true, organization: { select: { name: true } } } } } },
          },
        },
      },
    }),
  ]);
  const timeZone = event?.timezone || "UTC";
  return {
    total,
    timeZone,
    arrivals: rows.map((row) => {
      const club = row.attendee.registration.clubRegistration;
      return {
        id: row.id,
        displayName: formatPersonName({
          firstName: snapshotName(row.attendee.profileSnapshot, row.attendee.person.firstName, "firstName"),
          lastName: snapshotName(row.attendee.profileSnapshot, row.attendee.person.lastName, "lastName"),
        }),
        clubName: club ? teamLabel(club.organization.name, club.teamName) : null,
        arrivedAt: row.arrivedAt.toISOString(),
        arrivedAtLabel: fullTimeLabel(row.arrivedAt, timeZone),
      };
    }),
  };
}

/**
 * The arrival list as a CSV (name, club, arrived), written by the shared CSV writer. Every download is audited with the count
 * and who asked, never a name.
 */
export async function gateArrivalsCsv(actor: GateActor | { actorUserId: string; eventId: string }): Promise<string> {
  const eventId = actor.eventId;
  const { arrivals, total } = await listGateArrivals(eventId);
  const who = "who" in actor ? actor : { actorUserId: actor.actorUserId, who: {} as Record<string, unknown> };
  await writeAuditLog({
    eventId,
    ...(who.actorUserId ? { actorUserId: who.actorUserId } : {}),
    action: "CHECK_IN_GATE_ARRIVALS_EXPORTED",
    entityType: "Event",
    entityId: eventId,
    summary: `Downloaded the gate arrival list: ${arrivals.length} rows.`,
    metadata: { ...who.who, rowCount: arrivals.length, total },
  });
  return toCsv([
    ["Name", "Club", "Arrived at gate"],
    ...arrivals.map((row) => [row.displayName, row.clubName ?? "", row.arrivedAtLabel]),
  ]);
}
