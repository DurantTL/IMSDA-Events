import { z } from "zod";

/** Pure rules and request shapes for club group chat (docs/CLUB-GROUP-CHAT.md). */

export const MESSAGE_MAX = 2_000;
export const MESSAGE_PAGE = 60;
/** The most loaded messages one refresh brings up to date. */
export const MESSAGE_WINDOW_MAX = 2_000;
export const PINNED_MAX = 5;
export const CHAT_SEARCH_MAX = 80;
export const CHAT_SEARCH_PAGE = 20;
/** Open results are checked again on each refresh, this many in one request. */
export const CHAT_SEARCH_CHECK_MAX = 200;

export const chatReactions = { like: "👍", love: "❤️", pray: "🙏", laugh: "😂", celebrate: "🎉" } as const;
export type ChatReaction = keyof typeof chatReactions;
export const chatReactionKeys = Object.keys(chatReactions) as [ChatReaction, ...ChatReaction[]];
export const chatReactionLabels: Record<ChatReaction, string> = { like: "Like", love: "Love", pray: "Praying", laugh: "Laugh", celebrate: "Celebrate" };

export const chatMinistries = ["PATHFINDER", "ADVENTURER"] as const;
export const chatMinistryLabels: Record<(typeof chatMinistries)[number], string> = { PATHFINDER: "Pathfinder", ADVENTURER: "Adventurer" };

/** Version 1 of the usage agreement, used until staff save their own. */
export const DEFAULT_AGREEMENT = [
  "These groups are for adults who are active members or leaders in the conference's club ministries.",
  "I will keep my Sterling Volunteers child-protection training and screening up to date.",
  "I will communicate in a way that follows God's laws and the laws of civil government.",
  "I will not contact a minor through these groups without including their director, or without at least three people in the conversation.",
  "Membership is requested and the conference approves it. The conference may decline a request or end my access at any time.",
  "I may appeal a decision in writing.",
].join("\n");

/** The youth wording of the agreement. Raise the version when the words change. */
export const YOUTH_AGREEMENT_VERSION = 1;
export const YOUTH_AGREEMENT = [
  "These groups are for members and leaders in the conference's club ministries.",
  "Other members of my groups, including other teens, and the parents of members under 18 can see my name and messages.",
  "I will be kind and respectful, and follow God's laws and the laws of civil government.",
  "I will not ask anyone to talk with me privately, and I will tell a parent or my club director if someone asks me.",
  "I will not share my own or anyone else's address, phone number, school or other private details.",
  "I will report a message that worries me and tell a trusted adult.",
  "My parent or guardian can read the groups I am in and can end my access at any time. The conference can too.",
].join("\n");

/** What a parent agrees to. Needs a legal check before teens are switched on. Raise the version when the words change. */
export const PARENT_PERMISSION_VERSION = 1;
export const PARENT_PERMISSION_TEXT = [
  "I am this child's parent or guardian, and I give permission for my child to use club group chat.",
  "Club groups are written conversations for club members and leaders in the conference's club ministries. Other members, including adults and teens, and the parents of members under 18 can see my child's name and messages. My child sees the messages sent to the whole group.",
  "I can read the groups my child is in from this private link. I cannot post there.",
  "Messages are kept for up to one year. Conference staff read a message when someone reports it.",
  "I can withdraw this permission here at any time. My child is then out of the groups at once. Messages already sent stay in the groups for up to one year.",
].join("\n");

/** While a group has a member under 18, posting needs at least this many members who can use it. */
export const TEEN_GROUP_MIN_MEMBERS = 3;

export const DEFAULT_APPEAL_TEXT = "To appeal, write to the conference coordinator for your club ministry, the Conference Youth Director, or both.";

export const AGREEMENT_MAX = 4_000;
export const APPEAL_MAX = 500;

const agreementVersion = z.number().int().min(1);

export const chatReportReasons = ["CONDUCT", "HARASSMENT", "PRIVACY", "SPAM", "OTHER"] as const;
export const chatReportReasonLabels: Record<(typeof chatReportReasons)[number], string> = {
  CONDUCT: "Conduct", HARASSMENT: "Harassment", PRIVACY: "Privacy", SPAM: "Spam", OTHER: "Something else",
};

const id = z.string().trim().min(1).max(100);
const text = z.string().trim().min(1, "Write a message first.").max(MESSAGE_MAX, `Keep a message under ${MESSAGE_MAX} characters.`);

/** Which new messages in a group alert a member's devices. ANNOUNCEMENTS means messages from group admins. */
export const chatNotifyLevels = ["ALL", "ANNOUNCEMENTS", "OFF"] as const;
export type ChatNotifyLevel = (typeof chatNotifyLevels)[number];
export const chatNotifyLabels: Record<ChatNotifyLevel, string> = {
  ALL: "All messages",
  ANNOUNCEMENTS: "Only messages from group admins",
  OFF: "Off",
};

export const memberChatActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SEND"), body: text, replyToId: id.nullable().optional() }).strict(),
  z.object({ action: z.literal("REACT"), messageId: id, reaction: z.enum(chatReactionKeys), on: z.boolean() }).strict(),
  z.object({ action: z.literal("DELETE"), messageId: id }).strict(),
  z.object({ action: z.literal("PIN"), messageId: id, pinned: z.boolean() }).strict(),
  z.object({ action: z.literal("REPORT"), messageId: id, reason: z.enum(chatReportReasons), detail: z.string().trim().max(500).optional().default("") }).strict(),
  z.object({ action: z.literal("ANNOUNCEMENTS_ONLY"), on: z.boolean() }).strict(),
  z.object({ action: z.literal("MUTE"), muted: z.boolean() }).strict(),
  z.object({ action: z.literal("NOTIFY"), level: z.enum(chatNotifyLevels) }).strict(),
  z.object({ action: z.literal("READ") }).strict(),
  z.object({ action: z.literal("LEAVE") }).strict(),
]);
export type MemberChatAction = z.infer<typeof memberChatActionSchema>;

const groupName = z.string().trim().min(2, "Give the group a name.").max(80);
const description = z.string().trim().max(300);
export const createGroupSchema = z.object({ name: groupName, description: description.optional().default(""), ministry: z.enum(chatMinistries).optional().default("PATHFINDER"), announcementsOnly: z.boolean().optional().default(false), teensAllowed: z.boolean().optional().default(false) }).strict();

const accountEmail = z.string().trim().toLowerCase().email("Enter the account's email address.").max(200);

export const staffChatActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("UPDATE"), name: groupName, description, ministry: z.enum(chatMinistries), announcementsOnly: z.boolean(), teensAllowed: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("DECLINE_REQUEST"), requestId: id }).strict(),
  z.object({ action: z.literal("SET_CLOSED"), closed: z.boolean() }).strict(),
  z.object({ action: z.literal("FIND_RECORDS"), email: accountEmail }).strict(),
  z.object({ action: z.literal("ADD_MEMBER"), email: accountEmail, personId: id, role: z.enum(["MEMBER", "ADMIN"]) }).strict(),
  z.object({ action: z.literal("SET_ROLE"), membershipId: id, role: z.enum(["MEMBER", "ADMIN"]) }).strict(),
  z.object({ action: z.literal("REMOVE_MEMBER"), membershipId: id }).strict(),
  z.object({ action: z.literal("SET_HIDDEN"), messageId: id, hidden: z.boolean() }).strict(),
  z.object({ action: z.literal("RESOLVE_REPORT"), reportId: id, status: z.enum(["RESOLVED", "DISMISSED"]) }).strict(),
]);
export type StaffChatAction = z.infer<typeof staffChatActionSchema>;

const pushEndpoint = z.string().max(1000);
export const pushActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SUBSCRIBE"), endpoint: pushEndpoint, p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}=?$/), auth: z.string().regex(/^[A-Za-z0-9_-]{22}(==)?$/) }).strict(),
  z.object({ action: z.literal("CHECK"), endpoint: pushEndpoint }).strict(),
  z.object({ action: z.literal("UNSUBSCRIBE"), endpoint: pushEndpoint }).strict(),
]);
export type PushAction = z.infer<typeof pushActionSchema>;

/** What someone does on the Groups page before they are in a group. */
export const joinChatActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ACCEPT_AGREEMENT"), version: agreementVersion }).strict(),
  z.object({ action: z.literal("REQUEST"), groupId: id, version: agreementVersion }).strict(),
  z.object({ action: z.literal("ASK_PARENT") }).strict(),
]);
export type JoinChatAction = z.infer<typeof joinChatActionSchema>;

/** `version` and `baseAppealText` are what the editor was showing, so two people cannot overwrite each other. */
export const saveAgreementSchema = z.object({
  version: agreementVersion,
  baseAppealText: z.string().max(APPEAL_MAX),
  body: z.string().trim().min(20, "Write the agreement first.").max(AGREEMENT_MAX),
  appealText: z.string().trim().min(10, "Say who to write to.").max(APPEAL_MAX),
}).strict();
export type SaveAgreement = z.infer<typeof saveAgreementSchema>;

/** Why an account may not use club groups. Screening is a pass or a fail and nothing more. */
export type ChatIneligibility = "UNVERIFIED" | "YOUTH_ACCOUNT" | "UNDER_18" | "NO_CLUB_ROLE" | "SCREENING" | "RECORD" | "NAME" | "EMAIL" | "TEEN_AGE" | "PARENT_PERMISSION" | "TEENS_NOT_ALLOWED";

export const ineligibilityText: Record<ChatIneligibility, string> = {
  UNVERIFIED: "The account is not active with a verified email address.",
  YOUTH_ACCOUNT: "Adults only: this is a youth account.",
  UNDER_18: "Adults only: a birth date or age on file shows under 18, or could not be read.",
  NO_CLUB_ROLE: "Not an active club leader, staff member or coordinator in this group's ministry.",
  SCREENING: "Screening (including child-protection training) has not passed.",
  RECORD: "The chosen person record is not tied to this account. Find the records again.",
  NAME: "The name on the account does not match the person record. Correct one so they match.",
  EMAIL: "The account's email has changed since approval. Find their record and add them again.",
  TEEN_AGE: "Under 18: the age is not on file, is not 13 to 17, or the records disagree.",
  PARENT_PERMISSION: "Under 18: a parent or guardian has not given permission for club chat, or has withdrawn it.",
  TEENS_NOT_ALLOWED: "This group does not take members under 18.",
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

/** The ids of open search results, split into the requests that check them. */
export function searchCheckChunks(ids: string[]) {
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += CHAT_SEARCH_CHECK_MAX) chunks.push(ids.slice(start, start + CHAT_SEARCH_CHECK_MAX));
  return chunks;
}
