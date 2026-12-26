import { z } from "zod";

export const communityNotificationPreferences = ["NONE", "REPLIES", "ALL"] as const;
/** Topics on top-level posts. Replies belong to their post's topic. */
export const communityTopics = ["GENERAL", "QUESTIONS", "RIDES", "PRAYER"] as const;
export type CommunityTopic = (typeof communityTopics)[number];
export const communityTopicLabels: Record<CommunityTopic, string> = {
  GENERAL: "General",
  QUESTIONS: "Questions",
  RIDES: "Rides",
  PRAYER: "Prayer",
};

/** A topic from the address bar ("rides" or "RIDES"); anything else means every topic. */
export function parseCommunityTopic(value: string | null | undefined): CommunityTopic | null {
  const upper = (value ?? "").toUpperCase();
  return (communityTopics as readonly string[]).includes(upper) ? upper as CommunityTopic : null;
}

export const defaultCommunityCloseAfterDays = 30;
/** How long after the event its community posts, replies, reports and notifications are kept. */
export const defaultCommunityRetentionDays = 365;
/** The default before one year; a copied event does not carry it over. */
export const formerCommunityRetentionDays = 30;

/** When the event's posts are deleted, and attendees stop being able to read them. */
export function communityDeletesAt(eventEndsAt: Date, retentionDays: number) {
  return new Date(eventEndsAt.getTime() + retentionDays * 24 * 60 * 60 * 1_000);
}

export function isCommunityExpired(eventEndsAt: Date, retentionDays: number, now = new Date()) {
  return communityDeletesAt(eventEndsAt, retentionDays) <= now;
}

export function closeAfterRetentionMessage(retentionDays: number) {
  return `Posts are kept ${retentionDays} days after the event, so the community cannot stay open longer than that. Choose an earlier closing time, or keep discussion longer.`;
}

type CommunityPeriod = { closeAfterDays: number; retentionDays: number };

/**
 * The community closes `closeAfterDays` after the event ends, and is then read-only until its posts are deleted. It is
 * never open past that deletion date, whatever the two numbers say.
 */
export function communityClosesAt(eventEndsAt: Date, { closeAfterDays, retentionDays }: CommunityPeriod) {
  return communityDeletesAt(eventEndsAt, Math.min(closeAfterDays, retentionDays));
}

export function isCommunityClosed(eventEndsAt: Date, period: CommunityPeriod, now = new Date()) {
  return communityClosesAt(eventEndsAt, period) <= now;
}

export const communityReportReasons = ["CONDUCT", "HARASSMENT", "PRIVACY", "SPAM", "OTHER"] as const;

export const attendeeCommunityActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ACCEPT_CONDUCT") }).strict(),
  z.object({
    action: z.literal("UPDATE_NOTIFICATIONS"),
    preference: z.enum(communityNotificationPreferences),
  }).strict(),
  z.object({
    action: z.literal("CREATE_POST"),
    body: z.string().trim().min(2, "Write at least two characters.").max(1_500),
    parentId: z.string().trim().min(1).max(100).nullable().optional(),
    topic: z.enum(communityTopics).optional(),
  }).strict(),
  z.object({
    action: z.literal("SET_AMEN"),
    postId: z.string().trim().min(1).max(100),
    amen: z.boolean(),
  }).strict(),
  z.object({
    action: z.literal("EDIT_POST"),
    postId: z.string().trim().min(1).max(100),
    body: z.string().trim().min(2, "Write at least two characters.").max(1_500),
  }).strict(),
  z.object({
    action: z.literal("DELETE_POST"),
    postId: z.string().trim().min(1).max(100),
  }).strict(),
  z.object({
    action: z.literal("REPORT_POST"),
    postId: z.string().trim().min(1).max(100),
    reason: z.enum(communityReportReasons),
    detail: z.string().trim().max(500).optional().default(""),
  }).strict(),
  z.object({ action: z.literal("MARK_NOTIFICATIONS_READ") }).strict(),
]);

/** An empty search is allowed and means "show the board as usual"; typing only narrows. */
export const attendeeCommunitySearchSchema = z.string()
  .trim()
  .max(80, "Keep the search to 80 characters or fewer.");

export const staffCommunityActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("UPDATE_SETTINGS"),
    isEnabled: z.boolean(),
    allowNewPosts: z.boolean(),
    allowReplies: z.boolean(),
    conductText: z.string().trim().min(40).max(4_000),
    retentionDays: z.number().int().min(1).max(365),
    closeAfterDays: z.number().int().min(1).max(365).optional(),
  }).strict(),
  z.object({
    action: z.literal("PIN_POST"),
    postId: z.string().trim().min(1).max(100),
    pinned: z.boolean(),
  }).strict(),
  z.object({
    action: z.literal("MODERATE_POST"),
    postId: z.string().trim().min(1).max(100),
    status: z.enum(["PUBLISHED", "HIDDEN", "REMOVED"]),
    note: z.string().trim().max(500).optional().default(""),
  }).strict(),
  z.object({
    action: z.literal("RESOLVE_REPORT"),
    reportId: z.string().trim().min(1).max(100),
    status: z.enum(["RESOLVED", "DISMISSED"]),
    note: z.string().trim().max(500).optional().default(""),
  }).strict(),
]);

export type AttendeeCommunityAction = z.infer<typeof attendeeCommunityActionSchema>;
export type StaffCommunityAction = z.infer<typeof staffCommunityActionSchema>;

export const defaultCommunityConduct = "Be kind, protect privacy, and keep posts focused on the event. Do not share another person's personal information without permission. Event staff may hide content that is unsafe, disruptive, or unrelated to the event.";
