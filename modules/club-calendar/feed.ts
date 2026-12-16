import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { addDays } from "@/modules/calendar/domain";
import { siteBaseUrl } from "@/modules/calendar/subscribe";
import { CLUB_CALENDAR_FEATURE_KEY, conferenceToday, type ClubCalendarKind } from "@/modules/club-calendar/domain";
import { buildClubCalendarIcs, clubCalendarFeedPath } from "@/modules/club-calendar/ics";
import { guardWrite, type ClubCalendarActor } from "@/modules/club-calendar/repository";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * A club's private calendar feed (#1999) for families' calendar apps. The address holds a random token; only its SHA-256
 * hash is stored, so the address can be shown once, when it is made, and never again. The token is 32 random bytes
 * (256 bits), so the hash needs no salt. Replacing the address overwrites the hash and turning it off deletes the row;
 * either way the old address stops working at once. The feed answers only while the club is active and still has the
 * calendar switched on, and an unknown, replaced or switched-off address gets the same "not found". Every change is
 * audited with ids only, never the token or its hash.
 */

/** The feed covers the club's items from this many days ago to this many days ahead. */
const FEED_DAYS_BACK = 60;
const FEED_DAYS_AHEAD = 548;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function hashFeedToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function newFeedToken() {
  return randomBytes(32).toString("base64url");
}

export function clubCalendarFeedUrl(token: string) {
  return `${siteBaseUrl()}${clubCalendarFeedPath(token)}`;
}

export type FeedLinkView = { active: boolean };

export async function readFeedLink(organizationId: string): Promise<FeedLinkView> {
  const row = await getPrisma().clubCalendarFeedLink.findUnique({ where: { organizationId }, select: { id: true } });
  return { active: Boolean(row) };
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

/**
 * Makes the club's feed address, or replaces it (the old one stops working). Returns the address once; it cannot be read
 * back. Director and deputy only, and only while the calendar is on.
 */
export async function createClubCalendarFeedLink(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubCalendarActor,
): Promise<{ url: string; replaced: boolean }> {
  const token = newFeedToken();
  const tokenHash = hashFeedToken(token);
  const replaced = await getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const existing = await tx.clubCalendarFeedLink.findUnique({ where: { organizationId }, select: { id: true } });
    const who = actorFields(actor);
    await tx.clubCalendarFeedLink.upsert({
      where: { organizationId },
      update: { tokenHash, createdByAccountId: who.accountId, createdByUserId: who.userId, createdAt: new Date() },
      create: { organizationId, tokenHash, createdByAccountId: who.accountId, createdByUserId: who.userId },
    });
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: existing ? "CLUB_CALENDAR_FEED_LINK_REPLACED" : "CLUB_CALENDAR_FEED_LINK_CREATED",
      entityType: "ClubCalendarFeedLink",
      entityId: organizationId,
      summary: existing ? "Replaced the club calendar feed link; the old link stopped working." : "Created a club calendar feed link.",
      metadata: { organizationId, ...audit.metadata },
    }, tx);
    return Boolean(existing);
  });
  return { url: clubCalendarFeedUrl(token), replaced };
}

/** Turns the feed off: the address stops working at once. Audited only when there was one. */
export async function revokeClubCalendarFeedLink(
  organizationId: string,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubCalendarActor,
): Promise<{ revoked: boolean }> {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const removed = await tx.clubCalendarFeedLink.deleteMany({ where: { organizationId } });
    if (removed.count === 0) return { revoked: false };
    const audit = auditActor(actor);
    await writeAuditLog({
      ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
      action: "CLUB_CALENDAR_FEED_LINK_REVOKED",
      entityType: "ClubCalendarFeedLink",
      entityId: organizationId,
      summary: "Turned off the club calendar feed link.",
      metadata: { organizationId, ...audit.metadata },
    }, tx);
    return { revoked: true };
  });
}

/** The feed text for an address, or null when it is unknown, replaced, turned off, or the club no longer has the calendar on. */
export async function buildClubCalendarFeedBody(token: string, now = new Date()): Promise<string | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const prisma = getPrisma();
  const link = await prisma.clubCalendarFeedLink.findUnique({
    where: { tokenHash: hashFeedToken(token) },
    select: { organizationId: true, organization: { select: { name: true, type: true, isActive: true } } },
  });
  if (!link || link.organization.type !== "CLUB" || !link.organization.isActive) return null;
  const feature = await prisma.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId: link.organizationId, featureKey: CLUB_CALENDAR_FEATURE_KEY } },
    select: { id: true },
  });
  if (!feature) return null;
  const today = conferenceToday(now);
  const [rows, branding] = await Promise.all([
    prisma.clubCalendarItem.findMany({
      where: { organizationId: link.organizationId, date: { gte: addDays(today, -FEED_DAYS_BACK), lte: addDays(today, FEED_DAYS_AHEAD) } },
      // Never the notes, and no who-made-it columns.
      select: { id: true, kind: true, title: true, date: true, startTime: true, endTime: true, location: true },
    }),
    loadBranding(),
  ]);
  return buildClubCalendarIcs(rows.map((row) => ({ ...row, kind: row.kind as ClubCalendarKind })), { clubName: link.organization.name, now, branding });
}
