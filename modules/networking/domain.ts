import { z } from "zod";

/** Attendee networking (#87): pure rules shared by the pages, the routes and the tests. */

export const NETWORKING_MODULE_KEY = "networking" as const;
export const DISPLAY_NAME_MAX = 60;
export const HEADLINE_MAX = 100;
export const INTERESTS_MAX = 200;
export const CHURCH_MAX = 120;
export const SPOT_NAME_MAX = 80;
export const REPORT_REASON_MAX = 500;
export const meetingLengths = [15, 30, 45, 60] as const;
/** Requests one person may have waiting for an answer at one event. */
export const PENDING_REQUESTS_MAX = 10;
/** Requests one person may ever send the same other person at one event. */
export const REQUESTS_PER_PERSON_MAX = 3;
export const PEOPLE_PAGE_SIZE = 25;

export type MeetingStatus = "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELLED";
/** The shared status words (B12); the chip colors go with them. */
export const meetingStatusLabels: Record<MeetingStatus, string> = { PENDING: "Pending approval", ACCEPTED: "Confirmed", DECLINED: "Declined", CANCELLED: "Cancelled" };
export const meetingStatusTones: Record<MeetingStatus, "gold" | "green" | "neutral" | "coral"> = { PENDING: "gold", ACCEPTED: "green", DECLINED: "neutral", CANCELLED: "coral" };

/** One wording for "not registered", "not matched", "a minor" and "age unknown": it says nothing about anyone's age. */
export const NOT_ELIGIBLE_MESSAGE = "Networking is only for adults registered for this event under their own name and email.";
export const UNAVAILABLE_MESSAGE = "Networking isn't available for this event.";
/** Covers blocked, withdrawn, removed and ineligible alike, so none can be told apart. */
export const PERSON_GONE_MESSAGE = "That person isn't available.";
export const TIME_TAKEN_MESSAGE = "That time isn't free. Pick another time.";

const id = z.string().min(1).max(60);
const text = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters.`).default("");

export const profileInputSchema = z.object({
  eventId: id,
  displayName: z.string().trim().min(2, "Enter the name others will see.").max(DISPLAY_NAME_MAX),
  headline: text(HEADLINE_MAX),
  interests: text(INTERESTS_MAX),
  church: text(CHURCH_MAX),
  /** The person ticked the box saying others may see this. */
  confirm: z.literal(true),
}).strict();

export const withdrawProfileSchema = z.object({ eventId: id }).strict();

export const meetingRequestSchema = z.object({
  eventId: id,
  profileId: id,
  spotId: z.string({ error: "Pick a place." }).min(1, "Pick a place.").max(60),
  /** Wall time in the event's zone, as a date-and-time box sends it. */
  startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Pick a date and time."),
  minutes: z.number().int().refine((value) => (meetingLengths as readonly number[]).includes(value), "Pick a length."),
}).strict();

export const meetingResponseSchema = z.object({ eventId: id, meetingId: id, action: z.enum(["accept", "decline", "cancel"]) }).strict();

const target = { eventId: id, profileId: id.optional(), meetingId: id.optional() };
export const safetySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("block"), ...target }).strict(),
  z.object({ action: z.literal("report"), ...target, reason: z.string().trim().min(5, "Say what happened.").max(REPORT_REASON_MAX, `Keep this to ${REPORT_REASON_MAX} characters.`), alsoBlock: z.boolean().default(false) }).strict(),
]).refine((value) => Boolean(value.profileId) !== Boolean(value.meetingId), "Pick one person.");

export const spotInputSchema = z.object({ name: z.string().trim().min(2, "Enter the meeting spot's name.").max(SPOT_NAME_MAX) }).strict();
export const spotUpdateSchema = spotInputSchema.partial().extend({ isActive: z.boolean().optional() }).strict();
export const reportActionSchema = z.object({ action: z.enum(["resolve", "remove"]) }).strict();

/** Two times overlap when each starts before the other ends; back-to-back meetings don't. */
export function timesOverlap(a: { startsAt: Date; endsAt: Date }, b: { startsAt: Date; endsAt: Date }) {
  return a.startsAt < b.endsAt && b.startsAt < a.endsAt;
}

export function searchWords(query: string) {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
}
