import "server-only";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { getServerEnv } from "@/lib/env";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubLocationSelect, clubPhase, requireClubEventForClub, type ClubRegistrationActor } from "@/modules/club-registrations/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { effectiveLocationDates } from "@/modules/event-locations/domain";
import { calendarDateInEventTimeZone, hasEventEnded } from "@/modules/events/lifecycle";
import { ParentSignupError } from "@/modules/parent-signups/errors";

/**
 * The director's side of completion invitations (#485): a private link for a parent to finish one roster child's part
 * of one event. The link is copied by hand (nothing is emailed) and only its hash is kept, so it is shown once.
 */

export const INVITATION_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;
const OPEN = ["INVITED", "OPENED"] as const;
const CHILD_TYPES = ["YOUTH", "UNDERAGE"] as const;

export function parentInvitationPath(token: string) {
  return `/parent-signup/invite/${encodeURIComponent(token)}`;
}

/** The last instant of a calendar date in a time zone. */
export function endOfDayIn(date: string, timeZone: string) {
  let low = Date.parse(`${date}T00:00:00Z`) - DAY;
  let high = low + 3 * DAY;
  while (high - low > 1000) {
    const middle = Math.floor((low + high) / 2);
    if (calendarDateInEventTimeZone(new Date(middle), timeZone) <= date) low = middle;
    else high = middle;
  }
  return new Date(low);
}

/** Fourteen days, never past the registration deadline. */
export function invitationExpiry(now: Date, closesOn: string | null, timeZone: string) {
  const latest = new Date(now.getTime() + INVITATION_DAYS * DAY);
  if (!closesOn) return latest;
  const deadline = endOfDayIn(closesOn, timeZone);
  return deadline < latest ? deadline : latest;
}

/** The deadline that applies to this club: its registered location's, else the latest of the event's locations. */
async function closingDate(organizationId: string, eventId: string, now: Date) {
  const event = await requireClubEventForClub(organizationId, eventId);
  const [locations, registered] = await Promise.all([
    getPrisma().eventLocation.findMany({ where: { eventId, isActive: true }, select: clubLocationSelect }),
    getPrisma().clubEventRegistration.findFirst({
      where: { eventId, organizationId, registration: { status: { not: "CANCELLED" } } },
      select: { registration: { select: { location: { select: clubLocationSelect } } } },
    }),
  ]);
  const location = registered?.registration.location ?? null;
  const dates = (location ? [location] : locations.length > 0 ? locations : [null]).map((entry) => effectiveLocationDates(event, entry).registrationClosesOn);
  const closesOn = dates.includes(null) ? null : (dates as string[]).sort().at(-1) ?? null;
  return { event, closesOn, closed: hasEventEnded(event, now) || clubPhase(event, locations, location, now) === "CLOSED" };
}

/**
 * Makes a link for one active roster child. A newer link for the same child replaces the older one. Parent sign-up
 * must be on for the club and event.
 */
export async function createParentInvitation(organizationId: string, eventId: string, actor: ClubRegistrationActor, rosterMemberId: string, now = new Date()) {
  const { event, closesOn, closed } = await closingDate(organizationId, eventId, now);
  if (closed) throw new ParentSignupError("NOT_POSSIBLE", "Registration for this event has closed.");
  const member = await getPrisma().clubRosterMember.findFirst({
    where: { id: rosterMemberId, organizationId, clubYear: clubYearFor(event.startsAt), status: "ACTIVE", attendeeType: { in: [...CHILD_TYPES] } },
    select: { id: true },
  });
  if (!member) throw new ParentSignupError("NOT_FOUND", "That child could not be found on your roster.");
  const token = createOpaqueToken();
  const expiresAt = invitationExpiry(now, closesOn, event.timezone);
  await getPrisma().$transaction(async (tx) => {
    // Locks the switch row, so two links can't be made, and sign-up can't be turned off, at the same moment.
    const [intake] = await tx.$queryRaw<Array<{ id: string; enabled: boolean }>>`
      SELECT "id", "enabled" FROM "ClubParentIntake" WHERE "eventId" = ${eventId} AND "organizationId" = ${organizationId} FOR UPDATE`;
    if (!intake?.enabled) throw new ParentSignupError("NOT_POSSIBLE", "Turn on parent sign-up for this event first.");
    await tx.clubParentInvitation.updateMany({
      where: { eventId, rosterMemberId, status: { in: [...OPEN] } },
      data: { status: "SUPERSEDED", closedAt: now },
    });
    const created = await tx.clubParentInvitation.create({
      data: {
        intakeId: intake.id,
        eventId,
        organizationId,
        rosterMemberId,
        tokenHash: hashOpaqueToken(token),
        expiresAt,
        ...("accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId }),
      },
      select: { id: true },
    });
    await writeAuditLog({
      eventId,
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "PARENT_INVITATION_CREATED",
      entityType: "ClubParentInvitation",
      entityId: created.id,
      summary: "Made a parent completion link for one child.",
      metadata: { organizationId, rosterMemberId, ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : {}) },
    }, tx);
  });
  return { url: new URL(parentInvitationPath(token), getServerEnv().APP_BASE_URL).toString(), expiresAt: expiresAt.toISOString() };
}

export async function revokeParentInvitation(organizationId: string, eventId: string, actor: ClubRegistrationActor, invitationId: string, now = new Date()) {
  await requireClubEventForClub(organizationId, eventId);
  await getPrisma().$transaction(async (tx) => {
    const result = await tx.clubParentInvitation.updateMany({
      where: { id: invitationId, organizationId, eventId, status: { in: [...OPEN] } },
      data: { status: "REVOKED", closedAt: now },
    });
    if (result.count !== 1) throw new ParentSignupError("NOT_FOUND", "That link could not be found or is no longer open.");
    await writeAuditLog({
      eventId,
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "PARENT_INVITATION_REVOKED",
      entityType: "ClubParentInvitation",
      entityId: invitationId,
      summary: "Cancelled a parent completion link.",
      metadata: { organizationId, ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : {}) },
    }, tx);
  });
  return { ok: true };
}

export type InvitationState = "INVITED" | "OPENED" | "COMPLETED" | "EXPIRED" | "REVOKED" | "SUPERSEDED";

/** For the director's page: the children a link can be made for, and the links made so far. */
export async function getInvitationPanel(organizationId: string, eventId: string, now = new Date()) {
  const event = await requireClubEventForClub(organizationId, eventId);
  const person = { select: { firstName: true, lastName: true } } as const;
  const [intake, members, invitations] = await Promise.all([
    getPrisma().clubParentIntake.findUnique({ where: { eventId_organizationId: { eventId, organizationId } }, select: { enabled: true } }),
    getPrisma().clubRosterMember.findMany({
      where: { organizationId, clubYear: clubYearFor(event.startsAt), status: "ACTIVE", attendeeType: { in: [...CHILD_TYPES] } },
      select: { id: true, person },
    }),
    getPrisma().clubParentInvitation.findMany({
      where: { eventId, organizationId },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, status: true, expiresAt: true, rosterMember: { select: { person } } },
    }),
  ]);
  const name = (value: { firstName: string; lastName: string } | null) => (value ? formatPersonName(value) : "");
  return {
    enabled: intake?.enabled === true,
    children: members.map((member) => ({ id: member.id, name: name(member.person) })).sort((a, b) => a.name.localeCompare(b.name)),
    invitations: invitations.map((invitation) => ({
      id: invitation.id,
      childName: name(invitation.rosterMember.person),
      state: (OPEN.includes(invitation.status as (typeof OPEN)[number]) && invitation.expiresAt <= now ? "EXPIRED" : invitation.status) as InvitationState,
      expiresOn: calendarDateInEventTimeZone(invitation.expiresAt, event.timezone),
    })),
  };
}

export type InvitationPanel = Awaited<ReturnType<typeof getInvitationPanel>>;
