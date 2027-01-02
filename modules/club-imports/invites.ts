import "server-only";

import { VISITING_CLUB_PAST_WINDOW_MESSAGE, visitingClubPastWindow } from "@/modules/visiting-clubs/domain";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { loadInviteContacts } from "@/modules/communications/invite-contacts";
import { resolveClubsActor } from "@/modules/access/admin-roles";
import { AccessDeniedError } from "@/modules/access/authorization";
import { requireMayHandOutClubRoles, UNION_LIMITED_CLUB_ROLES } from "@/modules/access/union-role-limits";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { ACT_AS_OWN_ACCOUNT_MESSAGE, isActingAdminsOwnEmail } from "@/modules/organizations/act-as-own-account";
import { runSerializableTransaction } from "@/modules/payments/serializable";
import { neutralizePlaceholders } from "@/modules/club-applications/email";
import { isAccountEmailConfigured } from "@/modules/communications/account-email";
import { queueAccountInviteMessage } from "@/modules/communications/account-invite-message";
import { conferenceRef } from "@/modules/communications/branding-copy";
import { buildClubInviteEmail, type ClubInviteContacts } from "@/modules/club-imports/invite-email";
import { loadBranding } from "@/modules/system-admin/branding";
import { DEFAULT_BRANDING, type Branding } from "@/modules/system-admin/branding-domain";
import {
  clubAssignableRoles,
  clubCapabilities,
  clubDirectorRoleLabels,
  clubRoleIsAssignableByClub,
  type ClubRole,
} from "@/modules/organizations/director-grants-domain";
import { isYouthLimitedAccountId } from "@/modules/youth-accounts/roster-match";

/** How long a SENT invite may still be accepted (#425). */
export const CLUB_INVITE_LIFETIME_DAYS = 14;
/** How soon after a send the same invite may be resent (#425): keeps a director from spamming one inbox. */
export const CLUB_INVITE_RESEND_COOLDOWN_MINUTES = 5;

export function clubInviteExpiry(now: Date) {
  return new Date(now.getTime() + CLUB_INVITE_LIFETIME_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * Conference invites for club directors and deputies (#376). An invite is
 * created PENDING by the import and emailed only when an administrator
 * presses Send (bulk email is a human step). The email carries no secret:
 * a SENT invite is accepted from the account page, and only by a signed-in
 * account whose verified email is the invite's address. Accepting creates
 * the ordinary director grant (#354), so every club screen works unchanged.
 */

export type ClubInviteErrorCode =
  | "INVITE_NOT_FOUND"
  | "INVITE_NOT_OPEN"
  | "INVITE_EMAIL_MISMATCH"
  | "INVITE_EXPIRED"
  | "INVITE_ALREADY_OPEN"
  | "INVITE_ROLE_NOT_ALLOWED"
  | "INVITE_RESEND_TOO_SOON"
  | "EMAIL_NOT_CONFIGURED"
  | "NOTHING_TO_SEND"
  | "INVITE_OWN_ACCOUNT";

export class ClubInviteError extends Error {
  constructor(public readonly code: ClubInviteErrorCode, message: string) {
    super(message);
    this.name = "ClubInviteError";
  }
}

/** The fields an invite row needs, shared by the full list and the paged Club leaders views. */
export const clubInviteSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  status: true,
  sentAt: true,
  sentCount: true,
  acceptedAt: true,
  expiresAt: true,
  organization: { select: { id: true, name: true, isActive: true } },
} as const;

export function toClubInviteRecord(invite: {
  id: string;
  email: string;
  name: string;
  role: ClubRole;
  status: "PENDING" | "SENT" | "ACCEPTED" | "CANCELLED";
  sentAt: Date | null;
  sentCount: number;
  acceptedAt: Date | null;
  expiresAt: Date | null;
  organization: { id: string; name: string; isActive: boolean };
}, now = new Date()) {
  return {
    id: invite.id,
    email: invite.email,
    name: invite.name,
    role: invite.role,
    status: invite.status,
    sentAt: invite.sentAt?.toISOString() ?? null,
    sentCount: invite.sentCount,
    acceptedAt: invite.acceptedAt?.toISOString() ?? null,
    expiresAt: invite.expiresAt?.toISOString() ?? null,
    /** A sent invite past its date can no longer be accepted; Resend renews it. */
    expired: invite.status === "SENT" && Boolean(invite.expiresAt && invite.expiresAt <= now),
    club: invite.organization,
  };
}

export async function listClubInvites() {
  const invites = await getPrisma().clubInvite.findMany({
    where: { status: { not: "CANCELLED" } },
    orderBy: [{ organization: { name: "asc" } }, { role: "asc" }, { createdAt: "asc" }],
    select: clubInviteSelect,
  });
  const now = new Date();
  return invites.map((invite) => toClubInviteRecord(invite, now));
}

export type ClubInviteRecord = Awaited<ReturnType<typeof listClubInvites>>[number];

/**
 * Where a club invite's email sends someone to act on it: the sign-up page,
 * with the invited address prefilled the same way a Google sign-up return
 * prefills it (`sign-up-prefill.ts`). Someone who already has an account
 * should sign in instead; the email says so and gives that link too.
 * There is no token in this link: acceptance is decided by the signed-in
 * account's own verified email matching the invite, not by anything the link
 * carries, so nothing here is a secret to protect.
 */
/** Which invite a sign-up link came from; the sign-up page words itself for that person. */
export type SignUpInviteKind = "club" | "area";

/** The sign-up page's `invite` parameter, or null for anything else. */
export function signUpInviteKind(value: unknown): SignUpInviteKind | null {
  return value === "club" || value === "area" ? value : null;
}

export function clubInviteSignUpUrl(email: string, invite: SignUpInviteKind | null = null) {
  const url = new URL("/account/sign-up", getServerEnv().APP_BASE_URL);
  // Not a secret: it only switches the sign-up page's wording to the invited person's (`signUpInviteKind`).
  if (invite) url.searchParams.set("invite", invite);
  url.hash = `email=${encodeURIComponent(email.trim().toLowerCase())}`;
  return url.toString();
}

/** The one outbox write for a club invite email (an import send, a club's own invite, an application invite, a resend). */
export function queueClubInviteMessage(
  tx: Prisma.TransactionClient,
  invite: { id: string; email: string; name: string },
  content: { subject: string; bodyText: string; bodyHtml?: string },
  correlationId?: string,
) {
  return queueAccountInviteMessage(tx, {
    recipient: { email: invite.email, name: invite.name },
    content,
    trigger: "CLUB_INVITE_SENT",
    reference: { clubInviteId: invite.id },
    idempotencyPrefix: "club-invite",
    entityId: invite.id,
    correlationId,
  });
}

/** Where an invite came from: the club import, a club's own director, an approved application, or Staff and access (#1276). */
export type ClubInviteSource = "IMPORT" | "CLUB" | "APPLICATION" | "PEOPLE";

/** `ClubInvite.source` is free text in the database; anything unknown behaves as an import invite. */
function inviteSource(value: string): ClubInviteSource {
  return value === "CLUB" || value === "APPLICATION" || value === "PEOPLE" ? value : "IMPORT";
}

export function clubInviteEmailContent(rawInput: {
  name: string;
  email: string;
  clubName: string;
  role: "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
  source: ClubInviteSource;
  /** The organization's names (#2026); the neutral defaults when a caller has none. */
  branding?: Branding;
  /** The questions addresses from Platform settings; none means the email names the youth department instead. */
  contacts?: ClubInviteContacts;
}) {
  const branding = rawInput.branding ?? DEFAULT_BRANDING;
  const product = branding.productName;
  // An application's club and director names are typed by a stranger (a Staff and access invite's name by staff) and the body is scanned for `{{...}}` sentinels at
  // delivery (the account link one would throw): break any braces up (#817).
  const input = rawInput.source === "APPLICATION" || rawInput.source === "PEOPLE"
    ? { ...rawInput, name: neutralizePlaceholders(rawInput.name), clubName: neutralizePlaceholders(rawInput.clubName) }
    : rawInput;
  const role = clubDirectorRoleLabels[input.role].toLocaleLowerCase("en-US");
  const invitedBy = input.source === "CLUB"
    ? `A director or deputy of ${input.clubName} has invited you to be ${role} for the club on ${product}.`
    : input.source === "APPLICATION"
      ? `Good news: ${conferenceRef(branding)} approved your application, and ${input.clubName} is now set up on ${product}. You're invited as the club's ${role}.`
      : input.source === "PEOPLE"
        ? `${conferenceRef(branding, { capital: true })} has invited you to be ${role} for ${input.clubName} on ${product}.`
        : `${conferenceRef(branding, { capital: true })} has set up ${input.clubName} on ${product} and invited you as the club's ${role}.`;
  // What this role does first, in the words of the club pages (Roster, Club events, Monthly Records).
  const firstSteps = input.role === "REPORTER"
    ? ["- Open Monthly Records to fill in and submit the club's report each month."]
    : input.role === "REGISTRAR"
      ? ["- Open Roster to add new members, and Club events to choose who is going to each event."]
      : input.source === "IMPORT"
        ? [
          "- Open Roster and look it over. It came from this year's club registration.",
          "- Add each person's birth date and gender. Anyone still missing details is listed under \"Details needed\".",
        ]
        : ["- Open Roster to check your members, and Club events to register for events."];
  // Club-created (#425) and application (#817) invites expire; a staff import invite (reusing this flow, #376) never did.
  return buildClubInviteEmail({
    product,
    name: input.name,
    clubName: input.clubName,
    email: input.email,
    invitedBy,
    role: input.role,
    signUpUrl: clubInviteSignUpUrl(input.email, "club"),
    signInUrl: new URL("/sign-in", getServerEnv().APP_BASE_URL).toString(),
    firstSteps,
    expiryDays: input.source !== "IMPORT" ? CLUB_INVITE_LIFETIME_DAYS : null,
    contacts: input.contacts ?? { youthEmail: null, helpEmail: null },
    youthDepartmentLabel: `${conferenceRef(branding)} youth department`,
  });
}

export { loadInviteContacts };

/**
 * Emails invites and marks them SENT. `organizationId` sends a club's PENDING
 * invites; `inviteIds` sends (or resends) exactly those; neither sends every
 * PENDING invite. Returns the queued message ids for delivery.
 */
export async function sendClubInvites(
  selection: { organizationId?: string; inviteIds?: string[] },
  actorUserId: string,
  now = new Date(),
) {
  if (!isAccountEmailConfigured()) {
    throw new ClubInviteError("EMAIL_NOT_CONFIGURED", "Account email isn't set up on this server, so invites can't be sent yet.");
  }
  const prisma = getPrisma();
  const where: Prisma.ClubInviteWhereInput = selection.inviteIds
    ? { id: { in: selection.inviteIds }, status: { in: ["PENDING", "SENT"] } }
    : { status: "PENDING", ...(selection.organizationId ? { organizationId: selection.organizationId } : {}) };
  const invites = await prisma.clubInvite.findMany({
    where: { ...where, organization: { isActive: true } },
    select: { id: true, email: true, name: true, role: true, source: true, organizationId: true, organization: { select: { name: true } } },
  });
  if (invites.length === 0) throw new ClubInviteError("NOTHING_TO_SEND", "There are no invites waiting to be sent.");

  const correlationId = randomUUID();
  const messageIds: string[] = [];
  const branding = await loadBranding(prisma);
  const contacts = await loadInviteContacts(prisma);
  for (const invite of invites) {
    const content = clubInviteEmailContent({
      branding,
      contacts,
      name: invite.name,
      email: invite.email,
      clubName: invite.organization.name,
      role: invite.role,
      source: inviteSource(invite.source),
    });
    const messageId = await prisma.$transaction(async (tx) => {
      const queuedId = await queueClubInviteMessage(tx, invite, content, correlationId);
      // Staff import invites (#376) reuse this flow's model and email but keep their prior, unexpiring behavior;
      // club-created (#425), application (#817) and Staff and access (#1276) invites get the 14-day expiry.
      const expiresAt = inviteSource(invite.source) === "IMPORT" ? null : clubInviteExpiry(now);
      await tx.clubInvite.update({
        where: { id: invite.id },
        data: { status: "SENT", sentAt: now, sentCount: { increment: 1 }, lastMessageId: queuedId, expiresAt },
      });
      return queuedId;
    });
    messageIds.push(messageId);
  }
  await writeAuditLog({
    actorUserId,
    action: "CLUB_INVITES_SENT",
    entityType: "ClubInvite",
    summary: `Sent ${invites.length} club invite${invites.length === 1 ? "" : "s"}.`,
    metadata: { count: invites.length, organizationIds: [...new Set(invites.map((invite) => invite.organizationId))] },
  });
  return { sent: invites.length, messageIds };
}

/** An administrator fixes an invite's email (it goes back to waiting) or cancels it. */
export async function updateClubInvite(
  inviteId: string,
  change: { email: string } | { cancel: true },
  actorUserId: string,
  now = new Date(),
) {
  const prisma = getPrisma();
  const invite = await prisma.clubInvite.findUnique({ where: { id: inviteId }, select: { id: true, status: true, organizationId: true } });
  // A new email address is a new person for the role; cancelling stays open.
  if (!("cancel" in change)) await requireMayHandOutClubRoles(actorUserId);
  if (!invite) throw new ClubInviteError("INVITE_NOT_FOUND", "That invite could not be found.");
  if (invite.status !== "PENDING" && invite.status !== "SENT") {
    throw new ClubInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
  }
  if ("cancel" in change) {
    await prisma.clubInvite.update({ where: { id: inviteId }, data: { status: "CANCELLED", cancelledAt: now } });
  } else {
    await prisma.clubInvite.update({ where: { id: inviteId }, data: { email: change.email, status: "PENDING" } });
  }
  await writeAuditLog({
    actorUserId,
    action: "cancel" in change ? "CLUB_INVITE_CANCELLED" : "CLUB_INVITE_EMAIL_CHANGED",
    entityType: "ClubInvite",
    entityId: inviteId,
    summary: "cancel" in change ? "Cancelled a club invite." : "Changed a club invite's email address.",
    metadata: { organizationId: invite.organizationId },
  });
}

const clubTeamInviteSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  status: true,
  sentAt: true,
  sentCount: true,
  expiresAt: true,
} satisfies Prisma.ClubInviteSelect;

function serializeClubTeamInvite(invite: Prisma.ClubInviteGetPayload<{ select: typeof clubTeamInviteSelect }>, now: Date) {
  return {
    id: invite.id,
    email: invite.email,
    name: invite.name,
    role: invite.role as ClubRole,
    sentAt: invite.sentAt?.toISOString() ?? null,
    sentCount: invite.sentCount,
    expiresAt: invite.expiresAt?.toISOString() ?? null,
    expired: Boolean(invite.expiresAt && invite.expiresAt <= now),
  };
}

export type ClubTeamInvite = ReturnType<typeof serializeClubTeamInvite>;

/** A club's own pending invites (#425): only Registrar and Reporter, only what a director or deputy already sent. */
export async function listPendingClubTeamInvites(organizationId: string, now = new Date()) {
  const invites = await getPrisma().clubInvite.findMany({
    where: { organizationId, status: "SENT", role: { in: [...clubAssignableRoles] } },
    orderBy: { sentAt: "desc" },
    select: clubTeamInviteSelect,
  });
  return invites.map((invite) => serializeClubTeamInvite(invite, now));
}

/**
 * A club director or deputy adds someone with no verified account yet
 * (#425): an invite is created and emailed right away, since this is a
 * single, deliberate add rather than a bulk send. Reuses the import
 * invite's model, email, and single-use rules, with its own expiry.
 */
/** Never an attendee account credited for a staff action (#442): `userId` (with `actAsId`) for a staff "act as" director. */
export type ClubTeamInviteActor = { accountId: string } | { userId: string; actAsId: string };

export async function createClubTeamInvite(
  organizationId: string,
  input: { email: string; role: ClubRole; name?: string },
  actor: ClubTeamInviteActor,
  now = new Date(),
) {
  if (!clubRoleIsAssignableByClub(input.role)) {
    throw new ClubInviteError("INVITE_ROLE_NOT_ALLOWED", "Only conference staff can invite directors and deputies.");
  }
  if (await isActingAdminsOwnEmail(actor, input.email)) {
    throw new ClubInviteError("INVITE_OWN_ACCOUNT", ACT_AS_OWN_ACCOUNT_MESSAGE);
  }
  if ("userId" in actor && UNION_LIMITED_CLUB_ROLES.includes(input.role)) await requireMayHandOutClubRoles(actor.userId);
  if (!isAccountEmailConfigured()) {
    throw new ClubInviteError("EMAIL_NOT_CONFIGURED", "Account email isn't set up on this server, so invites can't be sent yet.");
  }
  const prisma = getPrisma();
  const club = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, type: true, isActive: true, guestEventId: true, guestEvent: { select: { endsAt: true } } },
  });
  if (!club || club.type !== "CLUB" || !club.isActive) {
    throw new ClubInviteError("INVITE_NOT_FOUND", "That club could not be found.");
  }
  if (visitingClubPastWindow(club, now)) throw new ClubInviteError("INVITE_NOT_OPEN", VISITING_CLUB_PAST_WINDOW_MESSAGE);
  const email = input.email.trim().toLowerCase();
  // Scoped to club-assignable roles (#425): a pending staff import invite for the same
  // email (always DIRECTOR/DEPUTY) is a different thing and shouldn't invisibly block this.
  const open = await prisma.clubInvite.findFirst({
    where: { organizationId, email, status: { in: ["PENDING", "SENT"] }, role: { in: [...clubAssignableRoles] } },
    select: { id: true },
  });
  if (open) throw new ClubInviteError("INVITE_ALREADY_OPEN", "There's already a pending invite for that email.");

  const name = input.name?.trim() ?? "";
  const content = clubInviteEmailContent({ name, email, clubName: club.name, role: input.role, source: "CLUB", branding: await loadBranding(prisma), contacts: await loadInviteContacts(prisma) });
  const correlationId = randomUUID();

  return prisma.$transaction(async (tx) => {
    const invite = await tx.clubInvite.create({
      data: {
        organizationId,
        email,
        name,
        role: input.role,
        source: "CLUB",
        ...("accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId }),
        status: "SENT",
        sentAt: now,
        sentCount: 1,
        expiresAt: clubInviteExpiry(now),
      },
      select: { id: true },
    });
    const messageId = await queueClubInviteMessage(tx, { id: invite.id, email, name }, content, correlationId);
    await tx.clubInvite.update({ where: { id: invite.id }, data: { lastMessageId: messageId } });
    await writeAuditLog({
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "CLUB_INVITE_CREATED",
      entityType: "ClubInvite",
      entityId: invite.id,
      summary: `Club leader invited someone as ${clubDirectorRoleLabels[input.role].toLocaleLowerCase("en-US")}.`,
      metadata: { organizationId, role: input.role, ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId }) },
    }, tx);
    return { inviteId: invite.id, messageId };
  });
}

/**
 * The director invite that approving a new club application sends (#817), made
 * inside the approval's transaction so the club, the invite and the approval
 * stand or fall together. It is the ordinary invite (accepting creates the
 * ordinary director grant) with source APPLICATION. When account email isn't
 * set up the invite is left PENDING, for an administrator to send from
 * the Draft view of Club leaders (/admin/clubs/leaders?status=draft), rather than failing the approval; nothing is lost.
 * Returns the queued message id (null when none was queued).
 */
export async function createApplicationDirectorInvite(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; clubName: string; email: string; name: string; actorUserId: string },
  now = new Date(),
) {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const canSend = isAccountEmailConfigured();
  const invite = await tx.clubInvite.create({
    data: {
      organizationId: input.organizationId,
      email,
      name,
      role: "DIRECTOR",
      source: "APPLICATION",
      createdByUserId: input.actorUserId,
      ...(canSend ? { status: "SENT" as const, sentAt: now, sentCount: 1, expiresAt: clubInviteExpiry(now) } : {}),
    },
    select: { id: true },
  });
  if (!canSend) return { inviteId: invite.id, messageId: null as string | null };
  const content = clubInviteEmailContent({ name, email, clubName: input.clubName, role: "DIRECTOR", source: "APPLICATION", branding: await loadBranding(tx), contacts: await loadInviteContacts(tx) });
  const messageId = await queueClubInviteMessage(tx, { id: invite.id, email, name }, content);
  await tx.clubInvite.update({ where: { id: invite.id }, data: { lastMessageId: messageId } });
  return { inviteId: invite.id, messageId: messageId as string | null };
}

/** An open (pending or sent) invite for this exact email, club and role, expired or not. */
export function findOpenClubInvite(
  client: Prisma.TransactionClient | PrismaClient,
  where: { organizationId: string; email: string; role: ClubRole },
) {
  return client.clubInvite.findFirst({
    where: { ...where, status: { in: ["PENDING", "SENT"] } },
    select: { id: true },
  });
}

/**
 * A club role invite from Staff and access (#1276), made inside the caller's transaction. Acceptance is by verified
 * email and carries no secret, so with account email set up the invite is SENT and emailed (14-day expiry), and
 * without it the invite is still SENT but nothing is queued: staff pass `clubInviteSignUpUrl(email)` on themselves.
 * One open invite per email, club and role.
 */
export async function createPeopleClubInvite(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; clubName: string; email: string; name: string; role: ClubRole; actorUserId: string },
  now = new Date(),
) {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (await findOpenClubInvite(tx, { organizationId: input.organizationId, email, role: input.role })) {
    throw new ClubInviteError("INVITE_ALREADY_OPEN", `There's already a pending invite for ${email} as ${clubDirectorRoleLabels[input.role].toLocaleLowerCase("en-US")} of ${input.clubName}. Resend or cancel it from Staff and access.`);
  }
  const canSend = isAccountEmailConfigured();
  const invite = await tx.clubInvite.create({
    data: {
      organizationId: input.organizationId,
      email,
      name,
      role: input.role,
      source: "PEOPLE",
      createdByUserId: input.actorUserId,
      status: "SENT",
      sentAt: now,
      sentCount: canSend ? 1 : 0,
      expiresAt: clubInviteExpiry(now),
    },
    select: { id: true },
  });
  let messageId: string | null = null;
  if (canSend) {
    const content = clubInviteEmailContent({ name, email, clubName: input.clubName, role: input.role, source: "PEOPLE", branding: await loadBranding(tx), contacts: await loadInviteContacts(tx) });
    messageId = await queueClubInviteMessage(tx, { id: invite.id, email, name }, content);
    await tx.clubInvite.update({ where: { id: invite.id }, data: { lastMessageId: messageId } });
  }
  await writeAuditLog({
    actorUserId: input.actorUserId,
    action: "CLUB_INVITE_CREATED",
    entityType: "ClubInvite",
    entityId: invite.id,
    summary: `Invited someone as ${clubDirectorRoleLabels[input.role].toLocaleLowerCase("en-US")} from Staff and access.`,
    metadata: { organizationId: input.organizationId, role: input.role, source: "PEOPLE", emailQueued: canSend },
  }, tx);
  return { inviteId: invite.id, messageId };
}

/** Statuses from which an invite can still be resent, cancelled, or accepted. */
const OPEN_INVITE_STATUSES = ["PENDING", "SENT"] as const;

/**
 * A club director or deputy resends a pending invite (#425): a fresh expiry
 * and send count, rate-limited so one club can't spam an inbox. The read and
 * the status write happen in one transaction, and the write is guarded on
 * the invite still being open, so two concurrent resends (or a resend racing
 * a cancel or accept) can't both succeed.
 */
export async function resendClubTeamInvite(organizationId: string, inviteId: string, actor: ClubTeamInviteActor, now = new Date()) {
  if (!isAccountEmailConfigured()) {
    throw new ClubInviteError("EMAIL_NOT_CONFIGURED", "Account email isn't set up on this server, so invites can't be sent yet.");
  }
  const prisma = getPrisma();
  const correlationId = randomUUID();

  return prisma.$transaction(async (tx) => {
    const invite = await tx.clubInvite.findFirst({
      where: { id: inviteId, organizationId },
      select: {
        id: true, email: true, name: true, role: true, status: true, sentAt: true,
        organization: { select: { name: true, isActive: true, guestEventId: true, guestEvent: { select: { endsAt: true } } } },
      },
    });
    if (!invite || !invite.organization.isActive) throw new ClubInviteError("INVITE_NOT_FOUND", "That invite could not be found.");
    if (visitingClubPastWindow(invite.organization, now)) throw new ClubInviteError("INVITE_NOT_OPEN", VISITING_CLUB_PAST_WINDOW_MESSAGE);
    if (!clubRoleIsAssignableByClub(invite.role)) {
      throw new ClubInviteError("INVITE_ROLE_NOT_ALLOWED", "Only conference staff can manage that invite.");
    }
    if (invite.status !== "SENT" && invite.status !== "PENDING") {
      throw new ClubInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
    }
    if (invite.sentAt && now.getTime() - invite.sentAt.getTime() < CLUB_INVITE_RESEND_COOLDOWN_MINUTES * 60 * 1000) {
      throw new ClubInviteError("INVITE_RESEND_TOO_SOON", `Wait at least ${CLUB_INVITE_RESEND_COOLDOWN_MINUTES} minutes between resends.`);
    }

    const content = clubInviteEmailContent({ name: invite.name, email: invite.email, clubName: invite.organization.name, role: invite.role, source: "CLUB", branding: await loadBranding(tx), contacts: await loadInviteContacts(tx) });

    const guarded = await tx.clubInvite.updateMany({
      where: { id: invite.id, status: { in: [...OPEN_INVITE_STATUSES] } },
      data: { status: "SENT", sentAt: now, sentCount: { increment: 1 }, expiresAt: clubInviteExpiry(now) },
    });
    if (guarded.count === 0) throw new ClubInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");

    const messageId = await queueClubInviteMessage(tx, invite, content, correlationId);
    await tx.clubInvite.update({ where: { id: invite.id }, data: { lastMessageId: messageId } });
    await writeAuditLog({
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "CLUB_INVITE_RESENT",
      entityType: "ClubInvite",
      entityId: invite.id,
      summary: "Resent a club invite.",
      metadata: { organizationId, role: invite.role, ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId }) },
    }, tx);
    return { messageId };
  });
}

/**
 * A club director or deputy cancels a pending invite (#425). The guarded
 * status write and its audit log share one transaction, so a cancel racing
 * a resend or accept can't leave a CANCELLED invite that was also acted on.
 */
export async function cancelClubTeamInvite(organizationId: string, inviteId: string, actor: ClubTeamInviteActor, now = new Date()) {
  const prisma = getPrisma();
  return prisma.$transaction(async (tx) => {
    const invite = await tx.clubInvite.findFirst({
      where: { id: inviteId, organizationId },
      select: { id: true, status: true, role: true },
    });
    if (!invite) throw new ClubInviteError("INVITE_NOT_FOUND", "That invite could not be found.");
    if (!clubRoleIsAssignableByClub(invite.role)) {
      throw new ClubInviteError("INVITE_ROLE_NOT_ALLOWED", "Only conference staff can manage that invite.");
    }
    if (invite.status !== "PENDING" && invite.status !== "SENT") {
      throw new ClubInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
    }
    const guarded = await tx.clubInvite.updateMany({
      where: { id: invite.id, status: { in: [...OPEN_INVITE_STATUSES] } },
      data: { status: "CANCELLED", cancelledAt: now },
    });
    if (guarded.count === 0) throw new ClubInviteError("INVITE_NOT_OPEN", "That invite was already accepted or cancelled.");
    await writeAuditLog({
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "CLUB_INVITE_CANCELLED",
      entityType: "ClubInvite",
      entityId: invite.id,
      summary: "Cancelled a club invite.",
      metadata: { organizationId, role: invite.role, ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId }) },
    }, tx);
  });
}

/** Sent invites waiting for this account, matched on its verified email. Excludes ones that have expired. */
export async function listInvitesForAccount(verifiedEmail: string, now = new Date(), accountId?: string) {
  const invites = await getPrisma().clubInvite.findMany({
    where: {
      email: verifiedEmail.trim().toLowerCase(),
      status: "SENT",
      organization: { isActive: true, type: "CLUB" },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { sentAt: "desc" },
    select: { id: true, role: true, organization: { select: { id: true, name: true } } },
  });
  // The roles accepting would replace, so the card can say so: the same rule `acceptClubInvite` applies.
  const grants = accountId && invites.length > 0
    ? await getPrisma().clubDirectorGrant.findMany({
      where: { attendeeAccountId: accountId, organizationId: { in: invites.map((invite) => invite.organization.id) }, revokedAt: null, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      select: { organizationId: true, role: true, effectiveFrom: true },
    })
    : [];
  return invites.map((invite) => {
    const current = grants.filter((grant) => grant.organizationId === invite.organization.id);
    const started = current.filter((grant) => grant.effectiveFrom <= now);
    const keeps = (started.length > 0 ? started : current).some((grant) => grant.role === invite.role);
    return {
      id: invite.id,
      role: invite.role,
      clubId: invite.organization.id,
      clubName: invite.organization.name,
      ...(!keeps && current.length > 0 ? { replacesRoles: [...new Set(current.map((grant) => grant.role))] } : {}),
    };
  });
}

/**
 * Accepts every open club invite addressed to this account's verified email, so an invited person lands in their club
 * with their role without having to find a button. The match is the same one the Accept button needs (the account's
 * own verified address is the invite's address), and each invite goes through `acceptClubInvite`, so every rule there
 * still applies. An invite that can't be accepted stays listed for the person to see; nothing here throws.
 */
export async function acceptOpenInvitesForAccount(
  account: { id: string; verifiedEmail: string },
  now = new Date(),
  /** For a page that acts on a new role: also count one accepted moments ago by another load of the same page. */
  options: { includeJustAccepted?: boolean } = {},
) {
  const accepted: string[] = [];
  const open = await listInvitesForAccount(account.verifiedEmail, now);
  for (const invite of open) {
    try {
      await acceptClubInvite(invite.id, account, now, { keepCurrentRole: true });
      accepted.push(invite.id);
    } catch (error) {
      // A refused invite (including one the sender may no longer give a role with) stays listed.
      if (!(error instanceof ClubInviteError) && !(error instanceof AccessDeniedError)) throw error;
      // Two loads of the same page can accept at once. The one that lost still has a new role to act on, so it
      // counts the invite too and doesn't draw the page as if the person had no club.
      if (error instanceof ClubInviteError && error.code === "INVITE_NOT_OPEN" && (await inviteAcceptedBy(invite.id, account.id))) {
        accepted.push(invite.id);
      }
    }
  }
  if (options.includeJustAccepted && accepted.length === 0) {
    const recent = await getPrisma().clubInvite.findMany({
      where: { acceptedAccountId: account.id, status: "ACCEPTED", acceptedAt: { gte: new Date(now.getTime() - JUST_ACCEPTED_MS) } },
      select: { id: true },
    });
    accepted.push(...recent.map((invite) => invite.id));
  }
  return accepted;
}

const JUST_ACCEPTED_MS = 15_000;

async function inviteAcceptedBy(inviteId: string, accountId: string) {
  const found = await getPrisma().clubInvite.findFirst({
    where: { id: inviteId, status: "ACCEPTED", acceptedAccountId: accountId },
    select: { id: true },
  });
  return found !== null;
}

const teamManagerRoles = (["DIRECTOR", "DEPUTY", "REGISTRAR", "REPORTER"] as const satisfies readonly ClubRole[])
  .filter((role) => clubCapabilities(role).manageTeam);

/** A staff sender whose account has since been deactivated no longer vouches for an invite. */
async function staffSenderIsActive(tx: Prisma.TransactionClient, userId: string) {
  const found = await tx.user.findFirst({
    where: { id: userId, accountStatus: "ACTIVE", NOT: { credential: { is: { disabledAt: { not: null } } } } },
    select: { id: true },
  });
  return found !== null;
}

async function clubSenderStillAllowed(
  tx: Prisma.TransactionClient,
  invite: { organizationId: string; createdByUserId: string | null; createdByAccountId: string | null },
  now: Date,
) {
  if (invite.createdByAccountId) {
    const account = await tx.attendeeAccount.findFirst({
      where: { id: invite.createdByAccountId, status: "ACTIVE", disabledAt: null },
      select: { id: true },
    });
    if (!account) return false;
    const grant = await tx.clubDirectorGrant.findFirst({
      where: {
        organizationId: invite.organizationId,
        attendeeAccountId: invite.createdByAccountId,
        revokedAt: null,
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        role: { in: [...teamManagerRoles] },
      },
      select: { id: true },
    });
    return grant !== null;
  }
  if (invite.createdByUserId) {
    return (await staffSenderIsActive(tx, invite.createdByUserId))
      && (await resolveClubsActor(invite.createdByUserId, tx)) !== null;
  }
  return false;
}

/**
 * Whether accepting this invite may replace the role the person already has in the club. An invite never lowers a
 * Director; a club's own invite changes only a Registrar or Reporter (the roles a club may give and take away); staff
 * invites need a sender who may still give the new role; and a role given after the invite was sent stands.
 */
async function requireInviteMayChangeRole(
  tx: Prisma.TransactionClient,
  invite: { role: ClubRole; source: string; sentAt: Date | null; organizationId: string; createdByUserId: string | null; createdByAccountId: string | null },
  held: ReadonlyArray<{ role: ClubRole; createdAt: Date }>,
) {
  const refuse = (message: string) => new ClubInviteError("INVITE_ROLE_NOT_ALLOWED", message);
  if (held.some((grant) => grant.role === "DIRECTOR")) {
    throw refuse("You're already this club's director, so this invite can't change your role. Ask your conference registrar if it should change.");
  }
  if (invite.sentAt && held.some((grant) => grant.createdAt > invite.sentAt!)) {
    throw refuse("Your role in this club changed after this invite was sent. Ask for a new invite if it should change again.");
  }
  if (invite.source === "CLUB") {
    if (held.some((grant) => !clubRoleIsAssignableByClub(grant.role))) {
      throw refuse("Only conference staff can change a director's or deputy's role. Ask your conference registrar.");
    }
    // The sender was already checked for a club's own invite.
    return;
  }
  const sender = invite.createdByUserId;
  if (!sender || !(await staffSenderIsActive(tx, sender)) || !(await resolveClubsActor(sender, tx))) {
    throw new ClubInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");
  }
  if (UNION_LIMITED_CLUB_ROLES.includes(invite.role)) {
    // The sender's limit is theirs, not the invited person's: they only hear that the invite is closed.
    await requireMayHandOutClubRoles(sender, tx).catch((error: unknown) => {
      if (error instanceof AccessDeniedError) throw new ClubInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");
      throw error;
    });
  }
}

/**
 * The invited person accepts (#376, #425). The guarded status write happens
 * before the grant is created, in the same transaction as the overlap check
 * and the grant, so two concurrent accepts serialize on the invite row and
 * only one grant is ever created.
 */
export async function acceptClubInvite(
  inviteId: string,
  account: { id: string; verifiedEmail: string },
  now = new Date(),
  /** Set when nobody pressed Accept: an invite that would replace a role the person has is left for them. */
  options: { keepCurrentRole?: boolean } = {},
) {
  // Serializable like the staff paths, so a role change made at the same moment can't leave two roles.
  const roleChanged = () => new ClubInviteError("INVITE_NOT_OPEN", "Your role in this club just changed. Reload the page and try again.");
  return runSerializableTransaction(async (tx) => {
    const invite = await tx.clubInvite.findUnique({
      where: { id: inviteId },
      select: {
        id: true, email: true, role: true, status: true, source: true, expiresAt: true, sentAt: true,
        organizationId: true, createdByUserId: true, createdByAccountId: true,
        organization: { select: { isActive: true, type: true, guestEventId: true, guestEvent: { select: { endsAt: true } } } },
      },
    });
    // The same answer for an invite that doesn't exist and one addressed to someone else.
    if (!invite || invite.email !== account.verifiedEmail.trim().toLowerCase() || !invite.organization.isActive || invite.organization.type !== "CLUB") {
      throw new ClubInviteError("INVITE_NOT_FOUND", "That invite could not be found for this account.");
    }
    if (invite.status !== "SENT") throw new ClubInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");
    if (visitingClubPastWindow(invite.organization, now)) throw new ClubInviteError("INVITE_NOT_OPEN", VISITING_CLUB_PAST_WINDOW_MESSAGE);
    if (invite.expiresAt && invite.expiresAt <= now) {
      const message = invite.source === "CLUB"
        ? "That invite has expired. Ask your club director to send a new one."
        : "That invite has expired. Ask your conference registrar to send a new one.";
      throw new ClubInviteError("INVITE_EXPIRED", message);
    }
    // Defends the club-assignable rule even if a role or a person's standing changed after the invite was sent.
    if (invite.source === "CLUB" && !clubRoleIsAssignableByClub(invite.role)) {
      throw new ClubInviteError("INVITE_ROLE_NOT_ALLOWED", "That invite's role can no longer be accepted this way.");
    }

    // A Staff and access invite is only as good as the person who sent it (#1276): if they have since lost the role,
    // it is no longer open.
    if (invite.source === "PEOPLE" && !(invite.createdByUserId && await staffSenderIsActive(tx, invite.createdByUserId) && await resolveClubsActor(invite.createdByUserId, tx))) {
      throw new ClubInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");
    }

    // A club-sent invite is only as good as the person who sent it: they must still hold a current role in that club
    // that lets them manage its team (the rule the send path applies). A staff member who sent it while acting as the
    // club's director must still be a system administrator or active Clubs Administrator.
    if (invite.source === "CLUB" && !(await clubSenderStillAllowed(tx, invite, now))) {
      throw new ClubInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");
    }

    if (await isYouthLimitedAccountId(tx, account.id, now)) {
      throw new ClubInviteError("INVITE_ROLE_NOT_ALLOWED", "Club roles are for adults.");
    }

    const current = await tx.clubDirectorGrant.findMany({
      where: { organizationId: invite.organizationId, attendeeAccountId: account.id, revokedAt: null, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
      select: { id: true, role: true, effectiveFrom: true, createdAt: true },
    });
    // The roles held today; with none yet, the ones that start later.
    const startedGrants = current.filter((grant) => grant.effectiveFrom <= now);
    const sameRole = (startedGrants.length > 0 ? startedGrants : current).find((grant) => grant.role === invite.role);
    const replaced = sameRole ? [] : current;
    if (replaced.length > 0 && options.keepCurrentRole) {
      throw new ClubInviteError("INVITE_ROLE_NOT_ALLOWED", "Press Accept to change your role in this club.");
    }
    if (replaced.length > 0) await requireInviteMayChangeRole(tx, invite, replaced);

    // Guarded before the grant is created: two concurrent accepts of the same invite can't both succeed.
    const guarded = await tx.clubInvite.updateMany({
      where: { id: invite.id, status: "SENT" },
      data: { status: "ACCEPTED", acceptedAt: now, acceptedAccountId: account.id },
    });
    if (guarded.count === 0) throw new ClubInviteError("INVITE_NOT_OPEN", "That invite is no longer open.");

    for (const old of replaced) {
      const ended = await tx.clubDirectorGrant.updateMany({
        where: { id: old.id, revokedAt: null },
        data: {
          revokedAt: now,
          revokeReason: "Replaced by an accepted club invite.",
          revokedByUserId: invite.createdByUserId,
          revokedByAccountId: invite.createdByAccountId,
        },
      });
      if (ended.count === 0) throw roleChanged();
      await writeAuditLog({
        action: invite.source === "CLUB" ? "CLUB_ROLE_REVOKED" : "CLUB_DIRECTOR_REVOKED",
        entityType: "ClubDirectorGrant",
        entityId: old.id,
        summary: `Ended a ${clubDirectorRoleLabels[old.role].toLocaleLowerCase("en-US")} role replaced by an accepted club invite.`,
        metadata: { organizationId: invite.organizationId, inviteId: invite.id, role: old.role, newRole: invite.role, actorAttendeeAccountId: account.id },
      }, tx);
    }

    let grantId = sameRole?.id ?? null;
    if (!sameRole) {
      const grant = await tx.clubDirectorGrant.create({
        data: {
          organizationId: invite.organizationId,
          attendeeAccountId: account.id,
          role: invite.role,
          effectiveFrom: now,
          reason: invite.source === "CLUB" ? "Accepted the club's invite." : "Accepted the conference's club invite.",
          grantedByUserId: invite.createdByUserId,
          grantedByAccountId: invite.createdByAccountId,
        },
        select: { id: true },
      });
      grantId = grant.id;
    }
    await writeAuditLog({
      action: "CLUB_INVITE_ACCEPTED",
      entityType: "ClubInvite",
      entityId: invite.id,
      summary: `Accepted a club invite as ${clubDirectorRoleLabels[invite.role].toLocaleLowerCase("en-US")}.`,
      metadata: {
        organizationId: invite.organizationId, grantId, alreadyHadRole: Boolean(sameRole),
        ...(replaced.length > 0 ? { previousRoles: replaced.map((grant) => grant.role) } : {}),
        actorAttendeeAccountId: account.id,
      },
    }, tx);
    return { organizationId: invite.organizationId };
  }, roleChanged);
}
