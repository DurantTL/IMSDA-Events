/**
 * Online sessions (#86): the pure rules. No database, no keys. See docs/ONLINE-SESSIONS.md and ADR 0023.
 */
import { z } from "zod";
import { formatInTimeZone } from "@/modules/calendar/conference-format";
import { zonedLocalToDate } from "@/modules/events/content-countdown";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";

export const ONLINE_MODULE_KEY = "online-sessions" as const;

export const onlineEventFormats = ["ONLINE", "HYBRID"] as const;
export type OnlineEventFormat = (typeof onlineEventFormats)[number];
export const onlineEventFormatLabels: Record<OnlineEventFormat, string> = {
  ONLINE: "Online only",
  HYBRID: "In person and online",
};
export const DEFAULT_ONLINE_FORMAT: OnlineEventFormat = "HYBRID";

export const FALLBACK_MAX = 2000;
export const TITLE_MAX = 160;
export const DESCRIPTION_MAX = 1000;
export const LINK_MAX = 2000;
export const DEFAULT_WINDOW_MINUTES = 30;
export const MAX_WINDOW_MINUTES = 1440;

export const linkKinds = ["join", "host", "recording"] as const;
export type LinkKind = (typeof linkKinds)[number];
export const linkKindLabels: Record<LinkKind, string> = {
  join: "Join link",
  host: "Host link",
  recording: "Recording link",
};

/** The attendee may only ever ask for these two; the host link has no attendee route. */
export const attendeeLinkKinds = ["join", "recording"] as const;
export type AttendeeLinkKind = (typeof attendeeLinkKinds)[number];
export const attendeeLinkRequestSchema = z.object({ kind: z.enum(attendeeLinkKinds) }).strict();
export const staffLinkRequestSchema = z.object({ kind: z.enum(linkKinds) }).strict();

/** A meeting link: https, no user name or password in the address. The messages never repeat what was typed. */
export const meetingLinkSchema = z
  .string()
  .trim()
  .max(LINK_MAX, `A link can be at most ${LINK_MAX} characters.`)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && url.username === "" && url.password === "" && url.hostname !== "";
    } catch {
      return false;
    }
  }, "Use a full web address that starts with https://, without a user name or password in it.");

/** The host name, the only part of a link ever shown without asking for it. */
export function linkHint(url: string) {
  return new URL(url).hostname;
}

/** Two addresses that open the same thing compare equal: host case, a fragment, an empty query and a trailing slash don't count. */
export function sameLink(left: string, right: string) {
  const comparable = (value: string) => {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  };
  return comparable(left) === comparable(right);
}

/** Titles show on the public event page, so a meeting link may not be typed into one. */
export const NO_LINKS_IN_TITLE = "Don't put a web address in the title. Use the link fields below.";
export function containsWebAddress(text: string) {
  // A scheme, a "www." host, or a host followed by a path ("meet.example.test/j/1").
  return /https?:\/\/|\bwww\.[a-z0-9-]|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S/i.test(text);
}

const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter a date and a time.");
const calendarDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date.")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, "Enter a real date.");
const windowMinutes = z.number().int().min(0).max(MAX_WINDOW_MINUTES, `Use 0 to ${MAX_WINDOW_MINUTES} minutes.`);
/** A link: a string replaces it, null removes it, left out keeps it. */
const linkChange = z.union([meetingLinkSchema, z.null()]).optional();

const sessionShape = {
  title: z.string().trim().min(1, "Give the session a title.").max(TITLE_MAX)
    .refine((value) => !containsWebAddress(value), NO_LINKS_IN_TITLE),
  description: z.string().trim().max(DESCRIPTION_MAX).nullable().transform((value) => value || null),
  startsAt: localDateTime,
  endsAt: localDateTime,
  opensMinutesBefore: windowMinutes,
  closesMinutesAfter: windowMinutes,
  joinUrl: linkChange,
  hostUrl: linkChange,
  recordingUrl: linkChange,
  recordingAvailableUntil: calendarDay.nullable(),
};

export const createSessionSchema = z
  .object({
    ...sessionShape,
    description: sessionShape.description.optional(),
    opensMinutesBefore: windowMinutes.default(DEFAULT_WINDOW_MINUTES),
    closesMinutesAfter: windowMinutes.default(DEFAULT_WINDOW_MINUTES),
    recordingAvailableUntil: calendarDay.nullable().optional(),
  })
  .strict();
export type CreateSessionInput = z.infer<typeof createSessionSchema>;

/** Every field optional: an edit sends what changed, and the server checks the result as a whole. */
export const updateSessionSchema = z.object(sessionShape).partial().strict();
export type UpdateSessionInput = z.infer<typeof updateSessionSchema>;

export const settingsSchema = z
  .object({
    format: z.enum(onlineEventFormats),
    fallbackInstructions: z.string().trim().max(FALLBACK_MAX).nullable().transform((value) => value || null),
  })
  .strict();

/** A wall-clock time typed by staff, read in the event's time zone. */
export function localToInstant(local: string, timeZone: string) {
  return zonedLocalToDate(local, timeZone);
}

/** The reverse, for filling the edit form: `2026-10-09T18:00` in the event's time zone. */
export function instantToLocal(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
  }).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

export type SessionTimes = {
  startsAt: Date;
  endsAt: Date;
  opensMinutesBefore: number;
  closesMinutesAfter: number;
};

export function joinOpensAt(session: SessionTimes) {
  return new Date(session.startsAt.getTime() - session.opensMinutesBefore * 60_000);
}

export function joinClosesAt(session: SessionTimes) {
  return new Date(session.endsAt.getTime() + session.closesMinutesAfter * 60_000);
}

export type SessionPhase = "UPCOMING" | "OPEN" | "ENDED";

/** The join window: from `opens` minutes before the start, up to but not including `closes` minutes after the end. */
export function sessionPhase(session: SessionTimes, now: Date): SessionPhase {
  if (now < joinOpensAt(session)) return "UPCOMING";
  return now < joinClosesAt(session) ? "OPEN" : "ENDED";
}

/** From the end of the session through the end of the last day, in the event's time zone. */
export function recordingAvailable(
  session: { endsAt: Date; recordingAvailableUntil: string | null },
  now: Date,
  timeZone: string,
) {
  if (!session.recordingAvailableUntil || now < session.endsAt) return false;
  return calendarDateInEventTimeZone(now, timeZone) <= session.recordingAvailableUntil;
}

/** Events with children in them: club events, or events that check adults' backgrounds. No recording links for these. */
export function isYouthEvent(event: { audience: "GENERAL" | "CLUB"; checksAdultBackgrounds: boolean }) {
  return event.audience === "CLUB" || event.checksAdultBackgrounds;
}

export function formatSessionWhen(session: { startsAt: Date; endsAt: Date }, timeZone: string) {
  const day = { weekday: "short", month: "short", day: "numeric", year: "numeric" } as const;
  const time = { hour: "numeric", minute: "2-digit" } as const;
  const sameDay = calendarDateInEventTimeZone(session.startsAt, timeZone) === calendarDateInEventTimeZone(session.endsAt, timeZone);
  const start = formatInTimeZone(session.startsAt, timeZone, { ...day, ...time, zoneLabel: false });
  const end = formatInTimeZone(session.endsAt, timeZone, sameDay ? time : { ...day, ...time });
  return `${start} – ${end}`;
}

/** `Opens at 6:30 PM CDT` today, `Opens March 3 at 6:30 PM CDT` on another day. */
export function formatOpens(opensAt: Date, now: Date, timeZone: string) {
  const sameDay = calendarDateInEventTimeZone(opensAt, timeZone) === calendarDateInEventTimeZone(now, timeZone);
  return sameDay
    ? `Opens at ${formatInTimeZone(opensAt, timeZone, { hour: "numeric", minute: "2-digit" })}`
    : `Opens ${formatInTimeZone(opensAt, timeZone, { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

/** `March 3` (or `March 3, 2027`) for a stored `YYYY-MM-DD`; the day is already in the event's zone. */
export function formatLastDay(day: string, options: { year?: boolean } = {}) {
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: options.year ? "numeric" : undefined, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}
