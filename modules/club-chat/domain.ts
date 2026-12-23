import { z } from "zod";

/** Pure rules and request shapes for club group chat (docs/CLUB-GROUP-CHAT.md). */

export const MESSAGE_MAX = 2_000;
export const MESSAGE_PAGE = 60;
/** The most loaded messages one refresh brings up to date. */
export const MESSAGE_WINDOW_MAX = 2_000;
export const PINNED_MAX = 5;

export const chatReactions = { like: "👍", love: "❤️", pray: "🙏", laugh: "😂", celebrate: "🎉" } as const;
export type ChatReaction = keyof typeof chatReactions;
export const chatReactionKeys = Object.keys(chatReactions) as [ChatReaction, ...ChatReaction[]];
export const chatReactionLabels: Record<ChatReaction, string> = { like: "Like", love: "Love", pray: "Praying", laugh: "Laugh", celebrate: "Celebrate" };

export const chatReportReasons = ["CONDUCT", "HARASSMENT", "PRIVACY", "SPAM", "OTHER"] as const;
export const chatReportReasonLabels: Record<(typeof chatReportReasons)[number], string> = {
  CONDUCT: "Conduct", HARASSMENT: "Harassment", PRIVACY: "Privacy", SPAM: "Spam", OTHER: "Something else",
};

const id = z.string().trim().min(1).max(100);
const text = z.string().trim().min(1, "Write a message first.").max(MESSAGE_MAX, `Keep a message under ${MESSAGE_MAX} characters.`);

export const memberChatActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SEND"), body: text, replyToId: id.nullable().optional() }).strict(),
  z.object({ action: z.literal("REACT"), messageId: id, reaction: z.enum(chatReactionKeys), on: z.boolean() }).strict(),
  z.object({ action: z.literal("DELETE"), messageId: id }).strict(),
  z.object({ action: z.literal("PIN"), messageId: id, pinned: z.boolean() }).strict(),
  z.object({ action: z.literal("REPORT"), messageId: id, reason: z.enum(chatReportReasons), detail: z.string().trim().max(500).optional().default("") }).strict(),
  z.object({ action: z.literal("ANNOUNCEMENTS_ONLY"), on: z.boolean() }).strict(),
  z.object({ action: z.literal("MUTE"), muted: z.boolean() }).strict(),
  z.object({ action: z.literal("READ") }).strict(),
  z.object({ action: z.literal("LEAVE") }).strict(),
]);
export type MemberChatAction = z.infer<typeof memberChatActionSchema>;

const groupName = z.string().trim().min(2, "Give the group a name.").max(80);
const description = z.string().trim().max(300);
export const createGroupSchema = z.object({ name: groupName, description: description.optional().default(""), announcementsOnly: z.boolean().optional().default(false) }).strict();

const accountEmail = z.string().trim().toLowerCase().email("Enter the account's email address.").max(200);

export const staffChatActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("UPDATE"), name: groupName, description, announcementsOnly: z.boolean() }).strict(),
  z.object({ action: z.literal("SET_CLOSED"), closed: z.boolean() }).strict(),
  z.object({ action: z.literal("FIND_RECORDS"), email: accountEmail }).strict(),
  z.object({ action: z.literal("ADD_MEMBER"), email: accountEmail, personId: id, role: z.enum(["MEMBER", "ADMIN"]) }).strict(),
  z.object({ action: z.literal("SET_ROLE"), membershipId: id, role: z.enum(["MEMBER", "ADMIN"]) }).strict(),
  z.object({ action: z.literal("REMOVE_MEMBER"), membershipId: id }).strict(),
  z.object({ action: z.literal("SET_HIDDEN"), messageId: id, hidden: z.boolean() }).strict(),
  z.object({ action: z.literal("RESOLVE_REPORT"), reportId: id, status: z.enum(["RESOLVED", "DISMISSED"]) }).strict(),
]);
export type StaffChatAction = z.infer<typeof staffChatActionSchema>;

/** Why an account may not use club groups. Screening is a pass or a fail and nothing more. */
export type ChatIneligibility = "UNVERIFIED" | "YOUTH_ACCOUNT" | "UNDER_18" | "NO_CLUB_ROLE" | "SCREENING" | "RECORD" | "NAME" | "EMAIL";

export const ineligibilityText: Record<ChatIneligibility, string> = {
  UNVERIFIED: "The account is not active with a verified email address.",
  YOUTH_ACCOUNT: "Adults only: this is a youth account.",
  UNDER_18: "Adults only: a birth date or age on file shows under 18, or could not be read.",
  NO_CLUB_ROLE: "Not an active club leader or staff member.",
  SCREENING: "Screening (including child-protection training) has not passed.",
  RECORD: "The chosen person record is not tied to this account. Find the records again.",
  NAME: "The name on the account does not match the person record. Correct one so they match.",
  EMAIL: "The account's email has changed since approval. Find their record and add them again.",
};

/** Two initials for an avatar. */
export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1]![0] : "")).toUpperCase() || "?";
}

/** Joins two runs of messages by id, oldest first. Where both hold a message, the newer answer wins. */
export function mergeMessages<T extends { id: string; createdAt: string }>(earlier: T[], newer: T[]) {
  const byId = new Map([...earlier, ...newer].map((message) => [message.id, message]));
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
