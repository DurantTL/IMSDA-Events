import "server-only";

import { getPrisma } from "@/lib/prisma";
import { shareWithinRender } from "@/lib/share-within-render";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import type { ClubRole } from "@/modules/organizations/director-grants-domain";
import { isMinorYouth } from "@/modules/youth-accounts/gate";

/**
 * The one question every club screen asks (#354): which clubs does this
 * signed-in person hold a role in right now, and which role? Only unrevoked
 * grants inside their date window, on active clubs, count. What the role
 * allows is `clubCapabilities` (#375).
 */

export type DirectedClub = {
  organizationId: string;
  name: string;
  role: ClubRole;
  sponsoringChurch: string | null;
  /** Pathfinder or Adventurer, for the portal's member wording (#1517). */
  clubKind: ClubKindValue;
  /** Set when this is a visiting club that belongs to one event (#835); null or missing for a conference club. */
  guestEventId?: string | null;
};

export function listDirectedClubs(attendeeAccountId: string, now = new Date()): Promise<DirectedClub[]> {
  // Several parts of one page render ask for the same list.
  return shareWithinRender(`directed-clubs:${attendeeAccountId}`, now, () => readDirectedClubs(attendeeAccountId, now));
}

async function readDirectedClubs(attendeeAccountId: string, now: Date): Promise<DirectedClub[]> {
  const grants = await getPrisma().clubDirectorGrant.findMany({
    where: {
      attendeeAccountId,
      revokedAt: null,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      organization: { type: "CLUB", isActive: true },
    },
    orderBy: [{ organization: { name: "asc" } }, { role: "asc" }],
    select: {
      role: true,
      attendeeAccount: { select: { youthAccount: { select: { sealedBirthDate: true } } } },
      organization: {
        select: {
          id: true,
          name: true,
          clubKind: true,
          guestEventId: true,
          parentOrganization: { select: { name: true } },
        },
      },
    },
  });

  // Roles sort in enum order (director, deputy, registrar, reporter), so the
  // first row per club is the broadest role.
  const clubs = new Map<string, DirectedClub>();
  for (const grant of grants) {
    // A youth account under 18 holds no club role, whatever has been granted to it.
    if (isMinorYouth(grant.attendeeAccount?.youthAccount, now)) continue;
    if (clubs.has(grant.organization.id)) continue;
    clubs.set(grant.organization.id, {
      organizationId: grant.organization.id,
      name: grant.organization.name,
      role: grant.role,
      sponsoringChurch: grant.organization.parentOrganization?.name ?? null,
      clubKind: grant.organization.clubKind,
      guestEventId: grant.organization.guestEventId,
    });
  }
  return [...clubs.values()];
}

export async function getDirectedClubsForCurrentAttendee(now = new Date()) {
  const { account } = await getCurrentAttendee();
  if (!account) return [];
  return listDirectedClubs(account.id, now);
}

/**
 * The club if the signed-in person directs it now, otherwise null. Callers
 * answer null with a 404 so a club's existence is never revealed to people
 * who do not direct it.
 */
export async function findDirectedClub(organizationId: string, now = new Date()) {
  const clubs = await getDirectedClubsForCurrentAttendee(now);
  return clubs.find((club) => club.organizationId === organizationId) ?? null;
}
