import "server-only";
import { logError } from "@/lib/logger";
import { conferenceModifier, conferenceRef, withArticle } from "@/modules/communications/branding-copy";
import { loadBranding } from "@/modules/system-admin/branding";
import { DEFAULT_BRANDING, type Branding } from "@/modules/system-admin/branding-domain";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { resolveClubsActor } from "@/modules/access/admin-roles";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isAccountEmailConfigured } from "@/modules/communications/account-email";
import { queueAccountInviteMessage } from "@/modules/communications/account-invite-message";
import {
  CLUB_INVITE_LIFETIME_DAYS,
  CLUB_INVITE_RESEND_COOLDOWN_MINUTES,
  clubInviteExpiry,
  clubInviteSignUpUrl,
} from "@/modules/club-imports/invites";
import { neutralizePlaceholders } from "@/modules/club-applications/email";
import { applyAreaCoordinatorChange, requireAreaCoordinatorActor } from "@/modules/organizations/area-coordinators";
import { DEFAULT_COORDINATOR_MINISTRIES, grantMinistries, parseMinistriesInput } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";

/**
 * Area Coordinator invites (#1276): for an email with no website account yet. The same pattern as a club invite
 * (`modules/club-imports/invites.ts`): the invite is SENT, the email carries no secret, and the grant is created only
 * when the account whose verified email matches accepts from its account page. A grant made by an invite is only as good
 * as the person who sent it, so accepting re-checks that they are still a system administrator or an active Clubs
 * Administrator.
 */

export type AreaCoordinatorInviteErrorCode =
  | "INVITE_NOT_FOUND"
  | "INVITE_NOT_OPEN"
  | "INVITE_EXPIRED"
  | "INVITE_ALREADY_OPEN"
  | "INVITE_RESEND_TOO_SOON"
  | "EMAIL_NOT_CONFIGURED"
  | "INVALID_MINISTRIES"
  | "NOTHING_TO_SEND"
  | "LIST_CHANGED";

export class AreaCoordinatorInviteError extends Error {
  constructor(public readonly code: AreaCoordinatorInviteErrorCode, message: string) {
    super(message);
    this.name = "AreaCoordinatorInviteError";
  }
}

const OPEN_STATUSES = ["PENDING", "SENT"] as const;

/** The ministries an invite is made with (#843): at least one, known, no repeats; Pathfinder when none are given. */
export function inviteMinistries(values: readonly string[] | undefined): ClubKindValue[] {
  if (values === undefined) return [...DEFAULT_COORDINATOR_MINISTRIES];
  const parsed = parseMinistriesInput(values);
  if (!parsed) throw new AreaCoordinatorInviteError("INVALID_MINISTRIES", "Choose at least one ministry: Pathfinder, Adventurer or both.");
  return parsed;
}

export function areaCoordinatorInviteEmailContent(rawInput: { name: string; email: string; branding?: Branding }) {
  const branding = rawInput.branding ?? DEFAULT_BRANDING;
  const product = branding.productName;
  const name = neutralizePlaceholders(rawInput.name.trim());
  const signUpUrl = clubInviteSignUpUrl(rawInput.email, "area");
  const signInUrl = new URL("/sign-in", getServerEnv().APP_BASE_URL).toString();
  return {
    subject: `You're invited to be an Area Coordinator on ${product}`,
    bodyText: [
      `Hello ${name || "there"},`,
      "",
      `${conferenceRef(branding, { capital: true })} has invited you as an Area Coordinator on ${product}, where clubs keep their rosters and register for conference events.`,
      "",
      "Setting up takes about 10 minutes. Keep this email open and your phone nearby.",
      "",
      "To accept:",
      `1. Create your account: ${signUpUrl}`,
      `   Use this email address: ${rawInput.email}. Your invite is tied to it.`,
      "   Your password needs at least 14 characters. A short sentence works well.",
      "2. Type in the six-digit code we email you. It works for 20 minutes, in the same browser where you signed up.",
      "3. On your account page, find \"You're invited to be an Area Coordinator\" and choose Accept.",
      "4. Turn on two-step sign-in when asked. Club pages hold young people's records, so it's required.",
      "   We recommend \"This phone or computer\": you confirm it's you with your fingerprint, face or PIN instead of typing a code.",
      "",
      `Already have ${withArticle(product)} account? Sign in at ${signInUrl} with this email address, then do steps 3 and 4.`,
      "If you're asked for an emailed code, choose Send a new code.",
      "",
      "What you'll see:",
      "- Club coordination: the clubs of your ministry, view only, with ages but not birth dates.",
      "- Each club's Monthly Records, points and club event registrations, all in one place.",
      "- Help guides with pictures are under Help on your account page.",
      "",
      `This invite expires in ${CLUB_INVITE_LIFETIME_DAYS} days.`,
      "",
      `Questions? Contact ${conferenceModifier(branding)} youth department.`,
      "",
      "If you weren't expecting this, you can ignore it. Nothing happens unless you accept.",
      "",
      product,
    ].join("\n"),
  };
}

async function queueMessage(tx: Prisma.TransactionClient, invite: { id: string; email: string; name: string }, correlationId?: string) {
  return queueAccountInviteMessage(tx, {
    recipient: { email: invite.email, name: invite.name },
    content: areaCoordinatorInviteEmailContent({ name: invite.name, email: invite.email, branding: await loadBranding(tx) }),
    trigger: "AREA_COORDINATOR_INVITE_SENT",
    reference: { areaCoordinatorInviteId: invite.id },
    idempotencyPrefix: "area-coordinator-invite",
    entityId: invite.id,
    correlationId,
  });
}

/** An open (pending or sent) Area Coordinator invite for this email, expired or not. */
export function findOpenAreaCoordinatorInvite(client: Prisma.TransactionClient | ReturnType<typeof getPrisma>, email: string) {
  return client.areaCoordinatorInvite.findFirst({ where: { email, status: { in: [...OPEN_STATUSES] } }, select: { id: true } });
}

/**
 * Creates the invite inside the caller's transaction. With account email set up it is emailed (and `sentCount` is 1);
 * without it the invite is still SENT, since acceptance is by verified email, and nothing is queued: staff pass the
 * sign-up link on themselves. One open invite per email.
 */
export async function createAreaCoordinatorInvite(
  tx: Prisma.TransactionClient,
  input: { email: string; name: string; actorUserId: string; ministries?: readonly string[] },
  now = new Date(),
) {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const ministries = inviteMinistries(input.ministries);
  if (await findOpenAreaCoordinatorInvite(tx, email)) {
    throw new AreaCoordinatorInviteError("INVITE_ALREADY_OPEN", `There's already a pending Area Coordinator invite for ${email}. Resend or cancel it from Staff and access.`);
  }
  const canSend = isAccountEmailConfigured();
  const invite = await tx.areaCoordinatorInvite.create({
    data: {
      email,
      name,
      status: "SENT",
      createdByUserId: input.actorUserId,
      ministries,
      sentAt: now,
      sentCount: canSend ? 1 : 0,
      expiresAt: clubInviteExpiry(now),
    },
    select: { id: true },
  });
  let messageId: string | null = null;
  if (canSend) {
    messageId = await queueMessage(tx, { id: invite.id, email, name });
    await tx.areaCoordinatorInvite.update({ where: { id: invite.id }, data: { lastMessageId: messageId } });
  }
  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: "AREA_COORDINATOR_INVITE_CREATED",
    entityType: "AreaCoordinatorInvite",
    entityId: invite.id,
    summary: "Invited someone as an Area Coordinator from Staff and access.",
    metadata: { emailQueued: canSend, ministries },
  }, tx);
  return { inviteId: invite.id, messageId };
}

/**
 * Creates an invite that is not emailed yet (#1608): the CSV import. It stays PENDING, with no send time or expiry, until a
 * system administrator presses Send. One open invite per email: an existing one, or a race lost to the unique index,
 * answers `created: false` and writes nothing.
 */
export async function createPendingAreaCoordinatorInvite(
  client: Prisma.TransactionClient | ReturnType<typeof getPrisma>,
  input: { email: string; name: string; actorUserId: string; ministries?: readonly string[] },
): Promise<{ created: boolean; inviteId?: string }> {
  const email = input.email.trim().toLowerCase();
  const ministries = inviteMinistries(input.ministries);
  if (await findOpenAreaCoordinatorInvite(client, email)) return { created: false };
  try {
    const invite = await client.areaCoordinatorInvite.create({
      data: { email, name: input.name.trim(), status: "PENDING", createdByUserId: input.actorUserId, ministries },
      select: { id: true },
    });
    return { created: true, inviteId: invite.id };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { created: false };
    throw error;
  }
}

/** How many Area Coordinator invites are waiting to be sent. */
export function countPendingAreaCoordinatorInvites() {
  return getPrisma().areaCoordinatorInvite.count({ where: { status: "PENDING" } });
}

/**
 * A system administrator presses Send (#1608): the only way an imported invite is emailed. Every PENDING invite is queued
 * through the usual invite email and marked SENT with its send time, count and 14-day expiry; the status write is guarded so
 * an invite cancelled in the meantime is not emailed. One audit entry carries the count only. Returns the queued message ids
 * for delivery.
 */
export async function sendPendingAreaCoordinatorInvites(actorUserId: string, expectedCount: number, now = new Date()) {
  if (!isAccountEmailConfigured()) {
    throw new AreaCoordinatorInviteError("EMAIL_NOT_CONFIGURED", "Account email isn't set up on this server, so invites can't be sent yet.");
  }
  const prisma = getPrisma();
  const invites = await prisma.areaCoordinatorInvite.findMany({
    where: { status: "PENDING" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, email: true, name: true },
  });
  if (invites.length === 0) throw new AreaCoordinatorInviteError("NOTHING_TO_SEND", "There are no Area Coordinator invites waiting to be sent.");

  // The administrator confirmed a number; if the list moved since, send nothing.
  if (invites.length !== expectedCount) {
    throw new AreaCoordinatorInviteError("LIST_CHANGED", "The list changed. Reload the page and check the number before sending.");
  }

  const correlationId = randomUUID();
  const messageIds: string[] = [];
  try {
    for (const invite of invites) {
      const messageId = await prisma.$transaction(async (tx) => {
        const guarded = await tx.areaCoordinatorInvite.updateMany({
          where: { id: invite.id, status: "PENDING" },
          data: { status: "SENT", sentAt: now, sentCount: { increment: 1 }, expiresAt: clubInviteExpiry(now) },
        });
        if (guarded.count === 0) return null;
        const queuedId = await queueMessage(tx, invite, correlationId);
        await tx.areaCoordinatorInvite.update({ where: { id: invite.id }, data: { lastMessageId: queuedId } });
        return queuedId;
      });
      if (messageId) messageIds.push(messageId);
    }
  } finally {
    // Written even when a queue write fails part-way, so invites already marked SENT are on the record.
    if (messageIds.length > 0) {
      // Its own try, so a failed audit write never hides the queue error that brought us here.
      try {
        await writeAuditLog({
          actorUserId,
          action: "AREA_COORDINATOR_INVITES_SENT",
          entityType: "AreaCoordinatorInvite",
          summary: `Sent ${messageIds.length} Area Coordinator invite${messageIds.length === 1 ? "" : "s"}.`,
          metadata: { count: messageIds.length },
        });
      } catch (error) {
        logError("Sending Area Coordinator invites: the audit entry could not be written.", error, { count: messageIds.length });
      }
    }
  }
  if (messageIds.length === 0) throw new AreaCoordinatorInviteError("NOTHING_TO_SEND", "There are no Area Coordinator invites waiting to be sent.");
  return { sent: messageIds.length, messageIds };
}

/** Sent invites waiting for this account, matched on its verified email. Excludes expired ones. */
export async function listAreaCoordinatorInvitesForAccount(verifiedEmail: string, now = new Date()) {
  const invites = await getPrisma().areaCoordinatorInvite.findMany({
    where: {
      email: verifiedEmail.trim().toLowerCase(),
      status: "SENT",
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { sentAt: "desc" },
    select: { id: true },
  });
  return invites.map((invite) => ({ id: invite.id }));
}

/**
 * The invited person accepts. As for club invites, the guarded status write comes before the grant, in the same
 * transaction, so two concurrent accepts create one grant. An invite for another email is answered exactly like a
 * missing one.
 */
export async function acceptAreaCoordinatorInvite(inviteId: string, account: { id: string; verifiedEmail: string }, now = new Date()) {
  return getPrisma().$transaction(async (tx) => {
    const invite = await tx.areaCoordinatorInvite.findUnique({
      where: { id: inviteId },
      select: { id: true, email: true, status: true, expiresAt: true, createdByUserId: true, ministries: true },
    });
    if (!invite || invite.email !== account.verifiedEmail.trim().toLowerCase()) {
      throw new AreaCoordinatorInviteError("INVITE_NOT_FOUND", "That invite could not be found for this account.");
    }
    if (invite.status !== "SENT") throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");
    if (invite.expiresAt && invite.expiresAt <= now) {
      throw new AreaCoordinatorInviteError("INVITE_EXPIRED", "That invite has expired. Ask your conference registrar to send a new one.");
    }
    // Only as good as the person who sent it: they must still be a system administrator or an active Clubs Administrator.
    const inviter = invite.createdByUserId ? await resolveClubsActor(invite.createdByUserId, tx) : null;
    if (!invite.createdByUserId || !inviter) {
      throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");
    }

    const guarded = await tx.areaCoordinatorInvite.updateMany({
      where: { id: invite.id, status: "SENT" },
      data: { status: "ACCEPTED", acceptedAt: now, acceptedAccountId: account.id },
    });
    if (guarded.count === 0) throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");

    // An already active coordinator keeps their own ministries (applyAreaCoordinatorChange); a new grant takes the invite's.
    const ministries = grantMinistries(invite.ministries);
    const applied = await applyAreaCoordinatorChange(tx, account.id, true, invite.createdByUserId, now, {
      viaClubsAdministrator: inviter.viaClubsAdministrator,
      viaInviteId: invite.id,
      ministries,
    });
    await writeAuditLog({
      action: "AREA_COORDINATOR_INVITE_ACCEPTED",
      entityType: "AreaCoordinatorInvite",
      entityId: invite.id,
      summary: "Accepted an Area Coordinator invite.",
      metadata: { actorAttendeeAccountId: account.id, inviteMinistries: ministries, appliedMinistries: applied.ministries },
    }, tx);
  });
}

/**
 * Staff resend an open invite: a fresh expiry and send count, rate-limited like a club invite. The actor is re-checked
 * from the database, and the status write is guarded so a resend racing a cancel or an accept cannot both win.
 */
export async function resendAreaCoordinatorInvite(inviteId: string, actorUserId: string, now = new Date()) {
  await requireAreaCoordinatorActor(actorUserId);
  if (!isAccountEmailConfigured()) {
    throw new AreaCoordinatorInviteError("EMAIL_NOT_CONFIGURED", "Account email isn't set up on this server, so invites can't be sent yet.");
  }
  return getPrisma().$transaction(async (tx) => {
    const invite = await tx.areaCoordinatorInvite.findUnique({
      where: { id: inviteId },
      select: { id: true, email: true, name: true, status: true, sentAt: true },
    });
    if (!invite) throw new AreaCoordinatorInviteError("INVITE_NOT_FOUND", "That invite could not be found.");
    if (invite.status === "PENDING") {
      throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite hasn't been sent yet. A system administrator sends imported invites with the Send button on Staff and access.");
    }
    if (invite.status !== "SENT") {
      throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
    }
    if (invite.sentAt && now.getTime() - invite.sentAt.getTime() < CLUB_INVITE_RESEND_COOLDOWN_MINUTES * 60 * 1000) {
      throw new AreaCoordinatorInviteError("INVITE_RESEND_TOO_SOON", `Wait at least ${CLUB_INVITE_RESEND_COOLDOWN_MINUTES} minutes between resends.`);
    }
    const guarded = await tx.areaCoordinatorInvite.updateMany({
      where: { id: invite.id, status: "SENT" },
      data: { status: "SENT", sentAt: now, sentCount: { increment: 1 }, expiresAt: clubInviteExpiry(now) },
    });
    if (guarded.count === 0) throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
    const messageId = await queueMessage(tx, invite, randomUUID());
    await tx.areaCoordinatorInvite.update({ where: { id: invite.id }, data: { lastMessageId: messageId } });
    await writeAuditLog({
      actorUserId,
      action: "AREA_COORDINATOR_INVITE_RESENT",
      entityType: "AreaCoordinatorInvite",
      entityId: invite.id,
      summary: "Resent an Area Coordinator invite.",
    }, tx);
    return { messageId };
  });
}

/** Staff cancel an open invite. The actor is re-checked from the database; the guarded write and its audit entry share a transaction. */
export async function cancelAreaCoordinatorInvite(inviteId: string, actorUserId: string, now = new Date()) {
  await requireAreaCoordinatorActor(actorUserId);
  await getPrisma().$transaction(async (tx) => {
    const invite = await tx.areaCoordinatorInvite.findUnique({ where: { id: inviteId }, select: { id: true, status: true } });
    if (!invite) throw new AreaCoordinatorInviteError("INVITE_NOT_FOUND", "That invite could not be found.");
    if (invite.status !== "SENT" && invite.status !== "PENDING") {
      throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
    }
    const guarded = await tx.areaCoordinatorInvite.updateMany({
      where: { id: invite.id, status: { in: [...OPEN_STATUSES] } },
      data: { status: "CANCELLED", cancelledAt: now },
    });
    if (guarded.count === 0) throw new AreaCoordinatorInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
    await writeAuditLog({
      actorUserId,
      action: "AREA_COORDINATOR_INVITE_CANCELLED",
      entityType: "AreaCoordinatorInvite",
      entityId: invite.id,
      summary: "Cancelled an Area Coordinator invite.",
    }, tx);
  });
}
