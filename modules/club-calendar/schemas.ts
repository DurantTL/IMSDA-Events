import { z } from "zod";
import {
  CLUB_CALENDAR_KINDS,
  CLUB_CALENDAR_LOCATION_MAX,
  CLUB_CALENDAR_NOTES_MAX,
  CLUB_CALENDAR_TITLE_MAX,
  REMINDER_DAYS_MAX,
  REMINDER_DAYS_MIN,
  isClubCalendarDate,
  isClubCalendarTime,
  timeRangeProblem,
} from "@/modules/club-calendar/domain";
import { CLUB_SERIES_FREQUENCIES, CLUB_SERIES_SCOPES, seriesProblem } from "@/modules/club-calendar/series";

const noControl = (label: string) => (value: string) => !/[\u0000-\u001f\u007f]/.test(value) || `${label} can't hold line breaks.`;

const emptyToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const optionalLine = (label: string, max: number) => z.preprocess(
  emptyToUndefined,
  z.string().trim().max(max, `${label} can be at most ${max} characters.`).refine((value) => noControl(label)(value) === true, `${label} can't hold line breaks.`).optional(),
);

const optionalTime = (label: string) => z.preprocess(
  emptyToUndefined,
  z.string().trim().refine(isClubCalendarTime, `Enter ${label} as a time, like 18:30.`).optional(),
);

/** Notes may have line breaks, but no other control characters. */
const optionalNotes = z.preprocess(
  emptyToUndefined,
  z.string().trim().max(CLUB_CALENDAR_NOTES_MAX, `Notes can be at most ${CLUB_CALENDAR_NOTES_MAX} characters.`).refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value), "Notes can't hold control characters.").optional(),
);

const itemShape = {
  kind: z.enum(CLUB_CALENDAR_KINDS, { error: "Choose Meeting, Outing or Deadline." }),
  title: z.string().trim()
    .min(1, "Enter a title.")
    .max(CLUB_CALENDAR_TITLE_MAX, `The title can be at most ${CLUB_CALENDAR_TITLE_MAX} characters.`)
    .refine((value) => noControl("The title")(value) === true, "The title can't hold line breaks."),
  date: z.string().trim().refine(isClubCalendarDate, "Enter a date."),
  startTime: optionalTime("the start time"),
  endTime: optionalTime("the end time"),
  location: optionalLine("The location", CLUB_CALENDAR_LOCATION_MAX),
  notes: optionalNotes,
};

type TimeFields = { startTime?: string; endTime?: string };

function checkTimes(value: TimeFields, ctx: z.RefinementCtx) {
  const problem = timeRangeProblem(value.startTime ?? null, value.endTime ?? null);
  if (problem) ctx.addIssue({ code: "custom", path: [value.endTime && !value.startTime ? "startTime" : "endTime"], message: problem });
}

export const clubCalendarItemSchema = z.object(itemShape).strict().superRefine(checkTimes);

/**
 * A change to one item. `scope` matters only for an item that belongs to a repeating series: "this" (the default) changes
 * that one item, "following" also changes every later item of its series. The date is always that one item's own.
 */
export const clubCalendarItemUpdateSchema = z.object({
  ...itemShape,
  scope: z.enum(CLUB_SERIES_SCOPES, { error: "Choose this meeting or the rest of the series." }).optional(),
}).strict().superRefine(checkTimes);

export type ClubCalendarItemUpdateInput = z.infer<typeof clubCalendarItemUpdateSchema>;

/** The scope on a delete, from `?scope=`. Anything else is "this". */
export const clubCalendarScopeSchema = z.enum(CLUB_SERIES_SCOPES).catch("this");

/** A new item, which a meeting may make repeat: every week, every other week or every month until an end date. */
export const clubCalendarCreateSchema = z.object({
  ...itemShape,
  repeat: z.object({
    frequency: z.enum(CLUB_SERIES_FREQUENCIES, { error: "Choose how often the meeting repeats." }),
    until: z.string().trim().refine(isClubCalendarDate, "Enter the date the meetings end."),
  }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  checkTimes(value, ctx);
  if (!value.repeat) return;
  if (value.kind !== "MEETING") {
    ctx.addIssue({ code: "custom", path: ["repeat"], message: "Only a meeting can repeat." });
    return;
  }
  if (!isClubCalendarDate(value.date)) return;
  const problem = seriesProblem(value.date, value.repeat.frequency, value.repeat.until);
  if (problem) ctx.addIssue({ code: "custom", path: ["repeat", "until"], message: problem });
});

export type ClubCalendarCreateInput = z.infer<typeof clubCalendarCreateSchema>;

export type ClubCalendarItemInput = z.infer<typeof clubCalendarItemSchema>;

export const clubCalendarReminderSettingSchema = z.object({
  enabled: z.boolean({ error: "Choose on or off." }),
  daysBefore: z.number({ error: "Enter a number of days." })
    .int("Enter a whole number of days.")
    .min(REMINDER_DAYS_MIN, `Reminders go out ${REMINDER_DAYS_MIN} to ${REMINDER_DAYS_MAX} days before.`)
    .max(REMINDER_DAYS_MAX, `Reminders go out ${REMINDER_DAYS_MIN} to ${REMINDER_DAYS_MAX} days before.`),
  /** Also remind the club's registrars and reporters. Left out, the saved choice stays as it is. */
  includeRegistrarsAndReporters: z.boolean({ error: "Choose on or off." }).optional(),
  /** Also remind the club's parents and guardians (#1999). Off unless chosen. Left out, the saved choice stays as it is. */
  includeFamilies: z.boolean({ error: "Choose on or off." }).optional(),
}).strict();

export type ClubCalendarReminderSettingInput = z.infer<typeof clubCalendarReminderSettingSchema>;

/** Showing the club's meetings on the public club finder (#1999). */
export const clubCalendarPublicListingSchema = z.object({
  enabled: z.boolean({ error: "Choose on or off." }),
}).strict();

/** The month in `?month=YYYY-MM`, or undefined: the page falls back to the current conference month. */
export function parseMonthQuery(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return typeof single === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(single) ? single : undefined;
}
