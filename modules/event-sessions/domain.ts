import { z } from "zod";
import { formatSessionWhen, instantToLocal, localToInstant } from "@/modules/online-sessions/domain";
import { formatCents } from "@/modules/payments/format-cents";
import { toCsv } from "@/modules/reporting/csv";

/**
 * Session schedule (#207): the rules that need no database. Times are wall-clock `YYYY-MM-DDTHH:mm` in the event's time
 * zone. Sign-up rules are in `signup-domain.ts`. A leader name grants no access.
 */
export const EVENT_SESSIONS_MODULE_KEY = "event-sessions" as const;

export const MAX_SESSION_TITLE_LENGTH = 120;
export const MAX_SESSION_TEXT_LENGTH = 120;
export const MAX_INSTRUCTIONS_LENGTH = 2000;
export const MAX_SESSION_CAPACITY = 10_000;
export const MAX_SESSION_FEE_CENTS = 1_000_000;

const text = z.string().trim().max(MAX_SESSION_TEXT_LENGTH, `Use ${MAX_SESSION_TEXT_LENGTH} characters or fewer.`).default("");
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Enter a date and a time.");

export const sessionInputSchema = z.object({
  title: z.string().trim().min(1, "Enter a title.").max(MAX_SESSION_TITLE_LENGTH, `Use ${MAX_SESSION_TITLE_LENGTH} characters or fewer.`),
  instructions: z.string().trim().max(MAX_INSTRUCTIONS_LENGTH, `Use ${MAX_INSTRUCTIONS_LENGTH} characters or fewer.`).default(""),
  isVisible: z.boolean().default(false),
  attendeeTypeIds: z.array(z.string().min(1).max(64)).max(100).default([]),
  /** Left out, a new session is free and an edit keeps the fee it has. */
  feeCents: z.number({ message: "Enter an amount like 5 or 7.50." }).int("Enter an amount like 5 or 7.50.").min(0, "The fee can't be less than $0.").max(MAX_SESSION_FEE_CENTS, "Enter $10,000 or less.").optional(),
}).strict();

export const occurrenceInputSchema = z.object({
  startsAt: localTime,
  endsAt: localTime,
  locationText: text,
  leaderName: text,
  capacity: z.number({ message: "Enter a whole number." }).int("Enter a whole number.").min(1, "Enter 1 or more.").max(MAX_SESSION_CAPACITY, `Enter ${MAX_SESSION_CAPACITY} or less.`).nullable().default(null),
}).strict();

/** An edit says which version it was made from, so a stale form can't overwrite someone else's change. */
const updatedAt = z.iso.datetime();
export const sessionUpdateSchema = sessionInputSchema.extend({ updatedAt });
export const occurrenceUpdateSchema = occurrenceInputSchema.extend({ updatedAt });

export const statusInputSchema = z.object({ cancelled: z.boolean() }).strict();

export type SessionInput = z.infer<typeof sessionInputSchema>;
export type OccurrenceInput = z.infer<typeof occurrenceInputSchema>;
export type SessionUpdate = z.infer<typeof sessionUpdateSchema>;
export type OccurrenceUpdate = z.infer<typeof occurrenceUpdateSchema>;

export type AttendeeTypeOption = { id: string; label: string; isActive: boolean };
export type SessionView = { id: string; title: string; instructions: string; isVisible: boolean; cancelled: boolean; feeCents: number; attendeeTypeIds: string[]; updatedAt: string };
export type OccurrenceView = { id: string; sessionId: string; startsAt: string; endsAt: string; locationText: string; leaderName: string; capacity: number | null; cancelled: boolean; updatedAt: string };
export type ScheduleState = { timeZone: string; signupOpen: boolean; signupCounts: Record<string, number>; attendeeTypes: AttendeeTypeOption[]; sessions: SessionView[]; occurrences: OccurrenceView[] };

/** Whether that wall-clock time happens in the zone: not 30 February, and not the hour skipped when clocks go forward. */
export function localTimeExists(local: string, timeZone: string) {
  const instant = localToInstant(local, timeZone);
  return instant !== null && instantToLocal(instant, timeZone) === local;
}

/** The first problem with a pair of times in the event's zone, by field. A repeated autumn hour reads as its first time. */
export function occurrenceTimeProblem(startsAt: string, endsAt: string, timeZone: string): { field: "startsAt" | "endsAt"; message: string } | null {
  const missing = "That time doesn't exist on that day. Check the date, or pick another time if the clocks change.";
  if (!localTimeExists(startsAt, timeZone)) return { field: "startsAt", message: missing };
  if (!localTimeExists(endsAt, timeZone)) return { field: "endsAt", message: missing };
  if (endsAt <= startsAt) return { field: "endsAt", message: "The end must be after the start." };
  return null;
}

/** `Sat, Jun 5, 2027, 9:00 AM – 10:00 AM CDT`. */
export function whenText(occurrence: Pick<OccurrenceView, "startsAt" | "endsAt">, timeZone: string) {
  const startsAt = localToInstant(occurrence.startsAt, timeZone);
  const endsAt = localToInstant(occurrence.endsAt, timeZone);
  return startsAt && endsAt ? formatSessionWhen({ startsAt, endsAt }, timeZone) : `${occurrence.startsAt} – ${occurrence.endsAt}`;
}

export function audienceText(session: Pick<SessionView, "attendeeTypeIds">, types: AttendeeTypeOption[]) {
  if (session.attendeeTypeIds.length === 0) return "Everyone";
  return types.filter((type) => session.attendeeTypeIds.includes(type.id)).map((type) => type.label).join(", ");
}

export const feeText = (feeCents: number) => (feeCents === 0 ? "Free" : formatCents(feeCents));

/** What was typed in the fee box, in cents: empty is free, anything that isn't money is NaN. */
export function feeCentsFromText(typed: string) {
  const value = typed.trim().replace(/^\$/, "");
  if (value === "") return 0;
  return /^\d+(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : Number.NaN;
}

export const capacityText = (capacity: number | null) => (capacity === null ? "No limit" : String(capacity));
export const visibilityText = (isVisible: boolean) => (isVisible ? "Marked visible" : "Hidden");

/** Every time with its session, in time order. A time is cancelled when it or its session is. */
export function scheduleRows(state: Pick<ScheduleState, "sessions" | "occurrences">) {
  const byId = new Map(state.sessions.map((session) => [session.id, session]));
  return state.occurrences
    .flatMap((occurrence) => {
      const session = byId.get(occurrence.sessionId);
      return session ? [{ ...occurrence, session, off: occurrence.cancelled || session.cancelled }] : [];
    })
    .sort((left, right) => left.startsAt.localeCompare(right.startsAt) || left.session.title.localeCompare(right.session.title) || left.id.localeCompare(right.id));
}

export const signedUpText = (count: number, capacity: number | null) => (capacity === null ? `${count} (no limit)` : `${count} of ${capacity}`);

export function scheduleCsv(state: ScheduleState) {
  return toCsv([
    ["Session", "Starts", "Ends", "Time zone", "Location", "Leader", "Capacity", "Fee", "Open to", "Status", "Visibility", "Instructions"],
    ...scheduleRows(state).map((row) => [
      row.session.title, row.startsAt.replace("T", " "), row.endsAt.replace("T", " "), state.timeZone, row.locationText, row.leaderName,
      capacityText(row.capacity), feeText(row.session.feeCents), audienceText(row.session, state.attendeeTypes), row.off ? "Cancelled" : "Active",
      visibilityText(row.session.isVisible), row.session.instructions,
    ]),
  ]);
}
