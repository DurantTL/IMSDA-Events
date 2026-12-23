import "server-only";

import { randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { listPublicCalendarItems } from "@/modules/calendar/repository";
import { addDays, calendarDateIn, eventTimeLabel, firstOfMonth, lastOfMonth, monthKey, parseMonthParam, shiftMonth, type CalendarMonth } from "@/modules/calendar/domain";
import {
  CLUB_CALENDAR_FEATURE_KEY,
  REMINDER_DAYS_DEFAULT,
  buildAgenda,
  canManageClubCalendar,
  conferenceToday,
  clubCalendarKindLabels,
  type AgendaEntry,
  type ClubCalendarKind,
  type ClubItemRow,
  type RegisteredEventRow,
  timeRangeProblem,
} from "@/modules/club-calendar/domain";
import { clubFormProblem } from "@/modules/club-registrations/domain";
import { clubEventSelect, clubLocationSelect, clubPhase, publishedClubForm } from "@/modules/club-registrations/repository";
import { seriesDates, type ClubSeriesScope } from "@/modules/club-calendar/series";
import type { ClubCalendarCreateInput, ClubCalendarItemInput, ClubCalendarReminderSettingInput } from "@/modules/club-calendar/schemas";
import { normalizeClubKind } from "@/modules/organizations/club-kind";
import { CLUB_EVENT_GATE } from "@/modules/club-registrations/event-gate";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * The optional club calendar (#1700). The callers (the page, the route handlers) have already checked the club role;
 * every function here also needs the feature switched on, and every write needs the director or deputy capability
 * again, so a write can never go through on the strength of a page that hid a button. Every add, edit, delete and
 * reminder change is audited with ids and the kind only, never the title, place or notes.
 */

/** Who changed it: the attendee account of a director or deputy, or a staff user acting as the club's director (#442). */
export type ClubCalendarActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export class ClubCalendarError extends Error {
  constructor(public readonly code: "FEATURE_OFF" | "ITEM_NOT_FOUND" | "NOT_ALLOWED" | "TIMES_CONFLICT", message: string) {
    super(message);
    this.name = "ClubCalendarError";
  }
}

export type ReminderSettingView = { enabled: boolean; daysBefore: number; includeRegistrarsAndReporters: boolean; includeFamilies: boolean };

export type ClubCalendarView = {
  month: CalendarMonth;
  monthKey: string;
  previousMonthKey: string;
  nextMonthKey: string;
  todayMonthKey: string;
  agenda: AgendaEntry[];
  canManage: boolean;
  /** Only for a viewer who can change it; other roles are not shown the setting. */
  reminder: ReminderSettingView | null;
};

/** Anyone with an active club role can see the calendar (the page's access check says who that is); it also needs the feature on. */
export async function clubCalendarAvailable(organizationId: string): Promise<boolean> {
  return isClubFeatureEnabled(organizationId, CLUB_CALENDAR_FEATURE_KEY);
}

export async function readReminderSetting(organizationId: string): Promise<ReminderSettingView> {
  const row = await getPrisma().clubCalendarReminderSetting.findUnique({ where: { organizationId }, select: { enabled: true, daysBefore: true, includeRegistrarsAndReporters: true, includeFamilies: true } });
  return row ?? { enabled: false, daysBefore: REMINDER_DAYS_DEFAULT, includeRegistrarsAndReporters: false, includeFamilies: false };
}

/** The month agenda for this club, or null when the club has not switched the calendar on. */
export async function loadClubCalendar(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  monthParam: string | undefined,
  now = new Date(),
): Promise<ClubCalendarView | null> {
  if (!(await clubCalendarAvailable(organizationId))) return null;
  const today = conferenceToday(now);
  const month = parseMonthParam(monthParam, today);
  const from = firstOfMonth(month);
  const to = lastOfMonth(month);
  const [rows, conferenceItems, registeredRows, reminder] = await Promise.all([
    getPrisma().clubCalendarItem.findMany({
      where: { organizationId, date: { gte: from, lte: to } },
      select: { id: true, kind: true, title: true, date: true, startTime: true, endTime: true, location: true, notes: true, seriesId: true },
    }),
    listPublicCalendarItems(from, to, now),
    loadClubEvents(organizationId, from, to),
    canManageClubCalendar(capabilities) ? readReminderSetting(organizationId) : Promise.resolve(null),
  ]);
  const clubItems: ClubItemRow[] = rows.map((row) => ({ ...row, kind: row.kind as ClubCalendarKind }));
  const [todayYear, todayMonth] = today.split("-").map(Number);
  return {
    month,
    monthKey: monthKey(month),
    previousMonthKey: monthKey(shiftMonth(month, -1)),
    nextMonthKey: monthKey(shiftMonth(month, 1)),
    todayMonthKey: monthKey({ year: todayYear!, month: todayMonth! }),
    agenda: buildAgenda({ clubItems, conferenceItems, registeredEvents: registeredRows, from, to }),
    canManage: canManageClubCalendar(capabilities),
    reminder,
  };
}

/** Registrations that count as "your club is going": not a draft, not cancelled. */
const REGISTERED_STATUSES = ["SUBMITTED", "CONFIRMED", "WAITLISTED"] as const;

/**
 * The club events that overlap the month (#1999), so a club's own events (an Area event, a club-only event kept off the
 * public calendar) sit beside its meetings. Two kinds: published, non-archived club events the club may use (the club
 * portal's own gate and guest-club rule, so a visiting guest club sees only its own event and nothing leaks), and any
 * published, non-archived event the club has a non-draft registration for. Each says whether the club is registered. Only the
 * event's public facts are read; nothing about who is registered, no team name, no registration id.
 */
async function loadClubEvents(organizationId: string, from: string, to: string): Promise<RegisteredEventRow[]> {
  const prisma = getPrisma();
  const guest = await prisma.organization.findUnique({ where: { id: organizationId }, select: { guestEventId: true, clubKind: true } });
  const guestEventId = guest?.guestEventId ?? null;
  const clubKind = normalizeClubKind(guest?.clubKind);
  const rows = await prisma.event.findMany({
    where: {
      isPublished: true,
      archivedAt: null,
      // Widened by a day each side so an event's own time zone cannot push it out of the month.
      startsAt: { lt: new Date(`${addDays(to, 2)}T00:00:00Z`) },
      endsAt: { gte: new Date(`${addDays(from, -1)}T00:00:00Z`) },
      OR: [
        // An event for the other kind of club is not offered (#1517); one the club registered for stays, below.
        { ...CLUB_EVENT_GATE, ...(guestEventId ? { id: guestEventId } : { clubKinds: { has: clubKind } }) },
        { clubRegistrations: { some: { organizationId, registration: { status: { in: [...REGISTERED_STATUSES] } } } } },
      ],
    },
    orderBy: { startsAt: "asc" },
    select: {
      ...clubEventSelect,
      locations: { where: { isActive: true }, select: clubLocationSelect },
      clubRegistrations: { where: { organizationId, registration: { status: { in: [...REGISTERED_STATUSES] } } }, select: { id: true }, take: 1 },
    },
  });
  const now = new Date();
  const out: RegisteredEventRow[] = [];
  for (const event of rows) {
    const registered = event.clubRegistrations.length > 0;
    const endsOn = calendarDateIn(event.endsAt, event.timezone);
    // An event the club could still register for is only worth showing while it is not over; one it registered for stays.
    if (!registered && endsOn < calendarDateIn(now, event.timezone)) continue;
    // "Can register" is said only while registration is open (the portal's own phase) and the event has a published form
    // the club portal can use, so the label never promises a registration the portal would refuse.
    let registrationOpen = false;
    if (!registered && clubPhase(event, event.locations, null, now) === "OPEN") {
      const form = await publishedClubForm(event.id);
      registrationOpen = form !== null && clubFormProblem(form.definition) === null;
    }
    out.push({
      registered,
      registrationOpen,
      id: event.id,
      slug: event.slug,
      title: event.name,
      startsOn: calendarDateIn(event.startsAt, event.timezone),
      endsOn,
      timeLabel: eventTimeLabel(event.startsAt, event.endsAt, event.timezone),
      location: event.location ?? "",
    });
  }
  return out;
}

function actorFields(actor: ClubCalendarActor) {
  return "accountId" in actor ? { accountId: actor.accountId, userId: null } : { accountId: null, userId: actor.userId };
}

function auditActor(actor: ClubCalendarActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

export type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];

/** Inside a write: the club is an active club, the feature is on and the actor's capability still includes writes. */
export async function guardWrite(tx: Tx, organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">) {
  if (!canManageClubCalendar(capabilities)) throw new ClubCalendarError("NOT_ALLOWED", "Your club role doesn't include this. Ask your club director.");
  const club = await tx.organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true } });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubCalendarError("FEATURE_OFF", "That page could not be found.");
  const feature = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_CALENDAR_FEATURE_KEY } },
    select: { id: true },
  });
  if (!feature) throw new ClubCalendarError("FEATURE_OFF", "That page could not be found.");
}

export async function addClubCalendarItem(
  organizationId: string,
  input: ClubCalendarCreateInput,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubCalendarActor,
) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const who = actorFields(actor);
    const dates = input.repeat ? seriesDates(input.date, input.repeat.frequency, input.repeat.until) : [input.date];
    if (dates.length === 0) throw new ClubCalendarError("NOT_ALLOWED", "Check the repeat dates.");
    const seriesId = input.repeat ? randomUUID() : null;
    const data = (date: string) => ({
      organizationId,
      kind: input.kind,
      title: input.title,
      date,
      startTime: input.startTime ?? null,
      endTime: input.endTime ?? null,
      location: input.location ?? null,
      notes: input.notes ?? null,
      seriesId,
      createdByAccountId: who.accountId,
      createdByUserId: who.userId,
      updatedByAccountId: who.accountId,
      updatedByUserId: who.userId,
    });
    const audit = auditActor(actor);
    const who2 = { ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}) };
    if (!seriesId) {
      const created = await tx.clubCalendarItem.create({ data: data(input.date), select: { id: true, kind: true } });
      await writeAuditLog({
        ...who2,
        action: "CLUB_CALENDAR_ITEM_ADDED",
        entityType: "ClubCalendarItem",
        entityId: created.id,
        summary: `Added a ${clubCalendarKindLabels[created.kind as ClubCalendarKind].toLowerCase()} to the club calendar.`,
        metadata: { organizationId, itemId: created.id, kind: created.kind, ...audit.metadata },
      }, tx);
      return { id: created.id, count: 1 };
    }
    const created = await tx.clubCalendarItem.createManyAndReturn({ data: dates.map(data), select: { id: true, date: true } });
    const first = created.sort((a, b) => a.date.localeCompare(b.date))[0]!;
    await writeAuditLog({
      ...who2,
      action: "CLUB_CALENDAR_SERIES_ADDED",
      entityType: "ClubCalendarItem",
      entityId: first.id,
      summary: `Added a repeating meeting to the club calendar (${created.length} dates).`,
      metadata: { organizationId, seriesId, kind: input.kind, frequency: input.repeat!.frequency, count: created.length, ...audit.metadata },
    }, tx);
    return { id: first.id, count: created.length };
  });
}

export async function updateClubCalendarItem(
  organizationId: string,
  itemId: string,
  input: ClubCalendarItemInput,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubCalendarActor,
  scope: ClubSeriesScope = "this",
) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const who = actorFields(actor);
    // Scoped to the club in every read and write, so an id from another club changes nothing.
    const current = await tx.clubCalendarItem.findFirst({ where: { id: itemId, organizationId }, select: { id: true, date: true, seriesId: true, kind: true, title: true, startTime: true, endTime: true, location: true, notes: true } });
    if (!current) throw new ClubCalendarError("ITEM_NOT_FOUND", "That item could not be found.");
    const stamp = { updatedByAccountId: who.accountId, updatedByUserId: who.userId };
    const next = {
      kind: input.kind,
      title: input.title,
      startTime: input.startTime ?? null,
      endTime: input.endTime ?? null,
      location: input.location ?? null,
      notes: input.notes ?? null,
    };
    const fields = { ...next, ...stamp };
    // "The rest of the series" reaches every later item of the same series, but only with the fields this edit actually
    // changed from this item's old values, so a later meeting someone edited on its own keeps its own changes. The date is
    // this item's own: the later ones keep theirs.
    const changed = Object.fromEntries((Object.keys(next) as Array<keyof typeof next>).filter((key) => (current[key] ?? null) !== next[key]).map((key) => [key, next[key]]));
    if (scope === "following" && current.seriesId && ("startTime" in changed || "endTime" in changed)) {
      // A later meeting someone edited on its own may have the other end of the range; check each merged range, so no
      // meeting ends up ending before it starts.
      const later = await tx.clubCalendarItem.findMany({ where: { organizationId, seriesId: current.seriesId, date: { gt: current.date }, id: { not: itemId } }, select: { startTime: true, endTime: true } });
      const clash = later.some((item) => timeRangeProblem("startTime" in changed ? next.startTime : item.startTime, "endTime" in changed ? next.endTime : item.endTime) !== null);
      if (clash) throw new ClubCalendarError("TIMES_CONFLICT", "Some later meetings in this series have their own times, and these times would put an end before a start there. Change those meetings first, or change only this meeting.");
    }
    const rest = scope === "following" && current.seriesId && Object.keys(changed).length > 0
      ? await tx.clubCalendarItem.updateMany({ where: { organizationId, seriesId: current.seriesId, date: { gt: current.date }, id: { not: itemId } }, data: { ...changed, ...stamp } })
      : { count: 0 };
    const updated = await tx.clubCalendarItem.updateMany({ where: { id: itemId, organizationId }, data: { ...fields, date: input.date } });
    if (updated.count === 0) throw new ClubCalendarError("ITEM_NOT_FOUND", "That item could not be found.");
    const audit = auditActor(actor);
    const wholeSeries = rest.count > 0;
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: wholeSeries ? "CLUB_CALENDAR_SERIES_UPDATED" : "CLUB_CALENDAR_ITEM_UPDATED",
      entityType: "ClubCalendarItem",
      entityId: itemId,
      summary: wholeSeries
        ? `Changed a ${clubCalendarKindLabels[input.kind].toLowerCase()} and the rest of its series on the club calendar.`
        : `Changed a ${clubCalendarKindLabels[input.kind].toLowerCase()} on the club calendar.`,
      metadata: { organizationId, itemId, kind: input.kind, ...(wholeSeries ? { seriesId: current.seriesId, count: rest.count + 1 } : {}), ...audit.metadata },
    }, tx);
    return { id: itemId, count: rest.count + 1 };
  });
}

export async function deleteClubCalendarItem(
  organizationId: string,
  itemId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubCalendarActor,
  scope: ClubSeriesScope = "this",
) {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const item = await tx.clubCalendarItem.findFirst({ where: { id: itemId, organizationId }, select: { id: true, kind: true, date: true, seriesId: true } });
    if (!item) throw new ClubCalendarError("ITEM_NOT_FOUND", "That item could not be found.");
    const rest = scope === "following" && item.seriesId
      ? await tx.clubCalendarItem.deleteMany({ where: { organizationId, seriesId: item.seriesId, date: { gt: item.date }, id: { not: item.id } } })
      : { count: 0 };
    const removed = await tx.clubCalendarItem.deleteMany({ where: { id: item.id, organizationId } });
    if (removed.count === 0) throw new ClubCalendarError("ITEM_NOT_FOUND", "That item could not be found.");
    const audit = auditActor(actor);
    const wholeSeries = rest.count > 0;
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: wholeSeries ? "CLUB_CALENDAR_SERIES_DELETED" : "CLUB_CALENDAR_ITEM_DELETED",
      entityType: "ClubCalendarItem",
      entityId: item.id,
      summary: wholeSeries
        ? `Deleted a ${clubCalendarKindLabels[item.kind as ClubCalendarKind].toLowerCase()} and the rest of its series from the club calendar.`
        : `Deleted a ${clubCalendarKindLabels[item.kind as ClubCalendarKind].toLowerCase()} from the club calendar.`,
      metadata: { organizationId, itemId: item.id, kind: item.kind, ...(wholeSeries ? { seriesId: item.seriesId, count: rest.count + 1 } : {}), ...audit.metadata },
    }, tx);
    return { count: rest.count + 1 };
  });
}

/**
 * Turns reminders on or off, sets how many days before, and whether registrars and reporters (and, since #1999, parents and
 * guardians) are reminded too. Audited only when something changed. Switching family reminders on records when, so no
 * family is emailed for an item whose reminder time had already passed (see `familyReminderEligible`).
 */
export async function setClubCalendarReminders(
  organizationId: string,
  input: ClubCalendarReminderSettingInput,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubCalendarActor,
  now = new Date(),
): Promise<ReminderSettingView> {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const current = await tx.clubCalendarReminderSetting.findUnique({ where: { organizationId }, select: { enabled: true, daysBefore: true, includeRegistrarsAndReporters: true, includeFamilies: true, familiesActiveSince: true, familiesPreviousDays: true, familiesDaysChangedAt: true } });
    const before: ReminderSettingView = current
      ? { enabled: current.enabled, daysBefore: current.daysBefore, includeRegistrarsAndReporters: current.includeRegistrarsAndReporters === true, includeFamilies: current.includeFamilies === true }
      : { enabled: false, daysBefore: REMINDER_DAYS_DEFAULT, includeRegistrarsAndReporters: false, includeFamilies: false };
    const staff = input.includeRegistrarsAndReporters ?? before.includeRegistrarsAndReporters;
    const families = input.includeFamilies ?? before.includeFamilies;
    if (current && before.enabled === input.enabled && before.daysBefore === input.daysBefore && before.includeRegistrarsAndReporters === staff && before.includeFamilies === families) return before;
    if (!current && !input.enabled && input.daysBefore === REMINDER_DAYS_DEFAULT && !staff && !families) return before;
    const who = actorFields(actor);
    // Families are reminded only while reminders AND the family switch are both on. When they become both on, note the
    // moment; while either is off it is cleared, so switching back on starts fresh and never reaches back.
    const familiesLive = input.enabled && families;
    const wasLive = before.enabled && before.includeFamilies;
    const familiesActiveSince = familiesLive ? (wasLive && current?.familiesActiveSince ? current.familiesActiveSince : now) : null;
    // Raising "days before" while families are live: an item whose new reminder time has already passed keeps its earlier one
    // (see `familyLeadDays`). A second raise keeps the earliest of the earlier values, so no item's reminder is pushed later twice.
    const raised = familiesLive && wasLive && input.daysBefore > before.daysBefore;
    const keepPrevious = familiesLive && wasLive && !raised && current?.familiesPreviousDays != null && current.familiesDaysChangedAt;
    const familiesPreviousDays = raised ? Math.min(before.daysBefore, current?.familiesPreviousDays ?? before.daysBefore) : (keepPrevious ? current!.familiesPreviousDays! : null);
    const familiesDaysChangedAt = raised ? now : (keepPrevious ? current!.familiesDaysChangedAt! : null);
    await tx.clubCalendarReminderSetting.upsert({
      where: { organizationId },
      update: { enabled: input.enabled, daysBefore: input.daysBefore, includeRegistrarsAndReporters: staff, includeFamilies: families, familiesActiveSince, familiesPreviousDays, familiesDaysChangedAt, updatedByAccountId: who.accountId, updatedByUserId: who.userId },
      create: { organizationId, enabled: input.enabled, daysBefore: input.daysBefore, includeRegistrarsAndReporters: staff, includeFamilies: families, familiesActiveSince, familiesPreviousDays, familiesDaysChangedAt, updatedByAccountId: who.accountId, updatedByUserId: who.userId },
    });
    const audit = auditActor(actor);
    const action = before.enabled !== input.enabled
      ? (input.enabled ? "CLUB_CALENDAR_REMINDERS_TURNED_ON" : "CLUB_CALENDAR_REMINDERS_TURNED_OFF")
      : before.daysBefore !== input.daysBefore
        ? "CLUB_CALENDAR_REMINDER_DAYS_CHANGED"
        : before.includeRegistrarsAndReporters !== staff
          ? (staff ? "CLUB_CALENDAR_REMINDER_STAFF_TURNED_ON" : "CLUB_CALENDAR_REMINDER_STAFF_TURNED_OFF")
          : (families ? "CLUB_CALENDAR_REMINDER_FAMILIES_TURNED_ON" : "CLUB_CALENDAR_REMINDER_FAMILIES_TURNED_OFF");
    const summaries: Record<string, string> = {
      CLUB_CALENDAR_REMINDERS_TURNED_ON: "Turned on club calendar reminder emails.",
      CLUB_CALENDAR_REMINDERS_TURNED_OFF: "Turned off club calendar reminder emails.",
      CLUB_CALENDAR_REMINDER_DAYS_CHANGED: "Changed how many days before club calendar reminder emails go out.",
      CLUB_CALENDAR_REMINDER_STAFF_TURNED_ON: "Turned on club calendar reminder emails for registrars and reporters.",
      CLUB_CALENDAR_REMINDER_STAFF_TURNED_OFF: "Turned off club calendar reminder emails for registrars and reporters.",
      CLUB_CALENDAR_REMINDER_FAMILIES_TURNED_ON: "Turned on club calendar reminder emails for parents and guardians.",
      CLUB_CALENDAR_REMINDER_FAMILIES_TURNED_OFF: "Turned off club calendar reminder emails for parents and guardians.",
    };
    // Other switches changed in the same save are named too, so the record shows everything that changed.
    const alsoChanged: string[] = [];
    if (action !== "CLUB_CALENDAR_REMINDER_STAFF_TURNED_ON" && action !== "CLUB_CALENDAR_REMINDER_STAFF_TURNED_OFF" && before.includeRegistrarsAndReporters !== staff) alsoChanged.push(`${staff ? "on" : "off"} reminders for registrars and reporters`);
    if (!action.startsWith("CLUB_CALENDAR_REMINDER_FAMILIES") && before.includeFamilies !== families) alsoChanged.push(`${families ? "on" : "off"} reminders for parents and guardians`);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action,
      entityType: "ClubCalendarReminderSetting",
      entityId: organizationId,
      summary: summaries[action]! + (alsoChanged.length > 0 ? ` Also turned ${alsoChanged.join(" and ")}.` : ""),
      metadata: {
        organizationId, enabled: input.enabled, daysBefore: input.daysBefore, includeRegistrarsAndReporters: staff, includeFamilies: families,
        previousEnabled: before.enabled, previousDaysBefore: before.daysBefore, previousIncludeRegistrarsAndReporters: before.includeRegistrarsAndReporters, previousIncludeFamilies: before.includeFamilies,
        ...audit.metadata,
      },
    }, tx);
    return { enabled: input.enabled, daysBefore: input.daysBefore, includeRegistrarsAndReporters: staff, includeFamilies: families };
  });
}
