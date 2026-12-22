import "server-only";

import { randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { listPublicCalendarItems } from "@/modules/calendar/repository";
import { addDays, calendarDateIn, eventTimeLabel, firstOfMonth, lastOfMonth, monthKey, parseMonthParam, shiftMonth, type CalendarItem, type CalendarMonth } from "@/modules/calendar/domain";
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
} from "@/modules/club-calendar/domain";
import { seriesDates, type ClubSeriesScope } from "@/modules/club-calendar/series";
import type { ClubCalendarCreateInput, ClubCalendarItemInput, ClubCalendarReminderSettingInput } from "@/modules/club-calendar/schemas";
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
  constructor(public readonly code: "FEATURE_OFF" | "ITEM_NOT_FOUND" | "NOT_ALLOWED", message: string) {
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
    loadRegisteredEvents(organizationId, from, to),
    canManageClubCalendar(capabilities) ? readReminderSetting(organizationId) : Promise.resolve(null),
  ]);
  const clubItems: ClubItemRow[] = rows.map((row) => ({ ...row, kind: row.kind as ClubCalendarKind }));
  const registeredEvents = registeredEventsNotShown(registeredRows, conferenceItems);
  const [todayYear, todayMonth] = today.split("-").map(Number);
  return {
    month,
    monthKey: monthKey(month),
    previousMonthKey: monthKey(shiftMonth(month, -1)),
    nextMonthKey: monthKey(shiftMonth(month, 1)),
    todayMonthKey: monthKey({ year: todayYear!, month: todayMonth! }),
    agenda: buildAgenda({ clubItems, conferenceItems, registeredEvents, from, to }),
    canManage: canManageClubCalendar(capabilities),
    reminder,
  };
}

/** Registrations that count as "your club is going": not a draft, not cancelled. */
const REGISTERED_STATUSES = ["SUBMITTED", "CONFIRMED", "WAITLISTED"] as const;

/**
 * The published events this club has a registration for that overlap the month (#1999), so a club's own events (an Area
 * event it signed up for, a club-only event kept off the public calendar) sit beside its meetings. Only the event's public
 * facts are read (name, dates, place); nothing about who is registered, no team name, no registration id. An archived or
 * unpublished event is never shown, and an event staff hid from the public calendar still is, because the club is in it.
 */
async function loadRegisteredEvents(organizationId: string, from: string, to: string): Promise<RegisteredEventRow[]> {
  const rows = await getPrisma().clubEventRegistration.findMany({
    where: {
      organizationId,
      registration: { status: { in: [...REGISTERED_STATUSES] } },
      // Widened by a day each side so an event's own time zone cannot push it out of the month.
      event: { isPublished: true, archivedAt: null, startsAt: { lt: new Date(`${addDays(to, 2)}T00:00:00Z`) }, endsAt: { gte: new Date(`${addDays(from, -1)}T00:00:00Z`) } },
    },
    select: { event: { select: { id: true, slug: true, name: true, startsAt: true, endsAt: true, timezone: true, location: true } } },
  });
  const byEvent = new Map<string, RegisteredEventRow>();
  for (const { event } of rows) {
    if (byEvent.has(event.id)) continue;
    byEvent.set(event.id, {
      id: event.id,
      slug: event.slug,
      title: event.name,
      startsOn: calendarDateIn(event.startsAt, event.timezone),
      endsOn: calendarDateIn(event.endsAt, event.timezone),
      timeLabel: eventTimeLabel(event.startsAt, event.endsAt, event.timezone),
      location: event.location ?? "",
    });
  }
  return [...byEvent.values()];
}

/** Registered events the public calendar items above do not already show, so nothing appears twice. */
export function registeredEventsNotShown(registered: readonly RegisteredEventRow[], conferenceItems: readonly CalendarItem[]): RegisteredEventRow[] {
  return registered.filter((event) => !conferenceItems.some((item) => item.key === `event-${event.id}` || item.href === `/events/${encodeURIComponent(event.slug)}`));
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
    const current = await tx.clubCalendarItem.findFirst({ where: { id: itemId, organizationId }, select: { id: true, date: true, seriesId: true } });
    if (!current) throw new ClubCalendarError("ITEM_NOT_FOUND", "That item could not be found.");
    const fields = {
      kind: input.kind,
      title: input.title,
      startTime: input.startTime ?? null,
      endTime: input.endTime ?? null,
      location: input.location ?? null,
      notes: input.notes ?? null,
      updatedByAccountId: who.accountId,
      updatedByUserId: who.userId,
    };
    // "The rest of the series" reaches this item and every later one of the same series. The date is this item's own: the
    // later ones keep theirs.
    const rest = scope === "following" && current.seriesId
      ? await tx.clubCalendarItem.updateMany({ where: { organizationId, seriesId: current.seriesId, date: { gt: current.date }, id: { not: itemId } }, data: fields })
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
    const current = await tx.clubCalendarReminderSetting.findUnique({ where: { organizationId }, select: { enabled: true, daysBefore: true, includeRegistrarsAndReporters: true, includeFamilies: true, familiesActiveSince: true } });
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
    await tx.clubCalendarReminderSetting.upsert({
      where: { organizationId },
      update: { enabled: input.enabled, daysBefore: input.daysBefore, includeRegistrarsAndReporters: staff, includeFamilies: families, familiesActiveSince, updatedByAccountId: who.accountId, updatedByUserId: who.userId },
      create: { organizationId, enabled: input.enabled, daysBefore: input.daysBefore, includeRegistrarsAndReporters: staff, includeFamilies: families, familiesActiveSince, updatedByAccountId: who.accountId, updatedByUserId: who.userId },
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
